// content.js — runs on webpages.
// Injects a floating speaker widget, extracts readable text from the page,
// highlights each spoken sentence and word, and reads aloud using either
// local neural AI voices (via Offscreen Piper TTS) or browser SpeechSynthesis.

(() => {
  if (window.__readAloudInjected) return; // avoid double-injection
  if (document.contentType === "application/pdf") return; // PDFs handled by PDF engine
  window.__readAloudInjected = true;

  const synth = window.speechSynthesis;
  const BUNDLED_LOCAL_AI_URI = "piper:en_US-hfc_female-medium";
  const BUNDLED_HINDI_AI_URI = "piper:hi_IN-priyamvada-medium";
  const SENTENCE_CHUNK_RE = /[^.!?।\n]+[.!?।]*(\n|$|(?=\s))/g;
  const HAS_DEVANAGARI_RE = /[\u0900-\u097F]/;

  const state = {
    status: "idle", // idle | playing | paused
    sentences: [], // array of { text, el, words }
    index: 0,
    rate: 1.0,
    pitch: 1.0,
    volume: 1.0,
    voiceURI: BUNDLED_LOCAL_AI_URI,
    highlightEl: null,
    highlightEls: [],
    highlightWordEl: null,
    sessionId: 0,
    startEpoch: 0,
    utterToken: 0,
    inIntro: false,
    cachedVoices: [], // [{ voiceURI, name, lang, isLocalAI, label }]
    activeMode: "browser", // 'piper' | 'browser'
    resumePoint: null, // { index, text, isSelection, selectionText, total }
    isSelection: false,
    lastSelectionText: "",
  };

  const EXCLUDED_SELECTOR = [
    "script",
    "style",
    "noscript",
    "template",
    "nav",
    "footer",
    "aside",
    "iframe",
    "object",
    "embed",
    "svg",
    "canvas",
    "button",
    "input",
    "select",
    "textarea",
    "label",
    "form",
    "dialog",
    "[hidden]",
    "[aria-hidden='true']",
    "[role='navigation']",
    "[role='banner']",
    "[role='complementary']",
    "[role='contentinfo']",
    "[role='search']",
    "[role='menu']",
    "[role='menubar']",
    "[role='toolbar']",
    "[role='dialog']",
    "[role='alertdialog']",
    "[role='tablist']",
    "[role='tab']",
    // Wikipedia & MediaWiki UI / non-article widgets
    "#mw-panel",
    "#mw-navigation",
    "#mw-head",
    "#mw-page-base",
    "#mw-head-base",
    "#vector-toc",
    "#vector-appearance",
    "#vector-page-tools",
    "#vector-main-menu",
    "#p-lang-btn",
    "#right-navigation",
    "#left-navigation",
    ".vector-page-toolbar",
    ".vector-header-container",
    ".vector-column-start",
    ".vector-column-end",
    ".vector-sticky-pinned-container",
    ".vector-pinnable-element",
    ".mw-jump-link",
    "#siteSub",
    "#contentSub",
    "#contentSub2",
    "#jump-to-nav",
    ".infobox",
    ".infobox_v2",
    ".navbox",
    ".navbox-inner",
    ".vertical-navbox",
    ".mw-references-wrap",
    ".reflist",
    ".references",
    ".refbegin",
    "#footer",
    ".mw-footer-container",
    ".mw-editsection",
    "#catlinks",
    ".catlinks",
    ".mw-indicators",
    ".toc",
    "#toc",
    ".sidebar",
    "#sidebar",
    ".sistersitebox",
    ".ambox",
    ".mbox-small",
    ".ombox",
    ".tmbox",
    ".cmbox",
    ".fmbox",
    ".hatnote",
    ".shortdescription",
    ".metadata",
    ".noprint",
    ".mw-authority-control",
    ".printfooter",
    ".timeline-wrapper",
    ".mw-timeline",
    ".easy-timeline",
    "sup.reference",
    "sup.noprint",
    // Image captions, ads, social share, breadcrumbs, comments, hidden text
    "figcaption",
    ".figcaption",
    ".thumb",
    ".thumbcaption",
    ".gallery",
    ".gallerytext",
    ".mw-gallery-caption",
    ".wp-caption-text",
    ".image-caption",
    ".site-header",
    "#site-header",
    ".portalbox",
    ".portal-bar",
    ".advertisement",
    ".ad-container",
    ".ad-wrapper",
    ".ad-slot",
    ".adsbox",
    "ins.adsbygoogle",
    "[data-ad]",
    "[data-ad-slot]",
    ".social-share",
    ".share-buttons",
    ".share-bar",
    ".social-links",
    ".related-articles",
    ".related-posts",
    ".recommended-posts",
    ".more-stories",
    ".breadcrumb",
    ".breadcrumbs",
    "[aria-label*='breadcrumb' i]",
    ".table-of-contents",
    ".toc-container",
    "#comments",
    ".comments-section",
    ".comment-list",
    ".cookie-banner",
    ".cookie-consent",
    ".newsletter-signup",
    ".sr-only",
    ".visually-hidden",
    ".readaloud-widget",
  ].join(", ");

  const IGNORED_SECTION_RE =
    /^(references|external links|further reading|see also|notes|citations|sources|bibliography|works cited|gallery)$/i;
  const ABBREV_RE = /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|Fig|No|Vol|Ch|e\.g|i\.e)$/i;
  const BLOCK_TAGS_SELECTOR = "h1, h2, h3, h4, p, li, blockquote";

  function isPiperURI(uri) {
    return typeof uri === "string" && uri.startsWith("piper:");
  }

  // ---------- Settings ----------
  function loadSettings(cb) {
    chrome.storage.sync.get(["rate", "pitch", "volume", "voiceURI"], (res) => {
      state.rate = typeof res.rate === "number" ? res.rate : 1.0;
      state.pitch = typeof res.pitch === "number" ? res.pitch : 1.0;
      state.volume = typeof res.volume === "number" ? res.volume : 1.0;
      state.voiceURI = res.voiceURI || BUNDLED_LOCAL_AI_URI;
      cb && cb();
    });
  }

  // ---------- Available Voices ----------
  function fetchAvailableVoices() {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(
        { _toOffscreen: true, action: "getVoiceInventory" },
        (resp) => {
          if (!chrome.runtime.lastError && resp?.ok && resp.data?.available?.length) {
            state.cachedVoices = resp.data.available;
            resolve(state.cachedVoices);
            return;
          }
          // Fallback directly to local browser voices if offscreen hasn't responded
          const browser = synth.getVoices().map((v) => ({
            voiceURI: v.voiceURI,
            name: v.name,
            lang: v.lang,
            isLocalAI: false,
            localService: v.localService,
          }));
          state.cachedVoices = browser;
          resolve(browser);
        }
      );
    });
  }

  function resolveEffectiveVoiceURI(text = "") {
    let chosenURI = null;
    if (state.voiceURI) {
      if (isPiperURI(state.voiceURI)) {
        if (!state.cachedVoices.length || state.cachedVoices.some((v) => v.voiceURI === state.voiceURI)) {
          chosenURI = state.voiceURI;
        }
      } else if (synth.getVoices().some((v) => v.voiceURI === state.voiceURI)) {
        chosenURI = state.voiceURI;
      }
    }

    if (!chosenURI) {
      const localAI = state.cachedVoices.find((v) => v.isLocalAI);
      if (localAI) {
        chosenURI = localAI.voiceURI;
      } else {
        const voices = synth.getVoices();
        if (!voices.length) {
          chosenURI = BUNDLED_LOCAL_AI_URI;
        } else {
          const eng = voices.find((v) => v.lang && v.lang.startsWith("en"));
          chosenURI = (eng || voices[0]).voiceURI;
        }
      }
    }

    // Automatically use realistic Hindi neural voice for Devanagari text if current voice isn't Hindi
    if (text && HAS_DEVANAGARI_RE.test(text)) {
      const meta = state.cachedVoices.find((v) => v.voiceURI === chosenURI);
      const isAlreadyHindi =
        (meta && meta.langFamily === "hi") ||
        chosenURI.includes("hi_IN") ||
        chosenURI.includes("हिन्दी");
      if (!isAlreadyHindi) {
        const hindiAI = state.cachedVoices.find((v) => v.langFamily === "hi" && v.isLocalAI);
        return hindiAI ? hindiAI.voiceURI : BUNDLED_HINDI_AI_URI;
      }
    }

    return chosenURI;
  }

  // ---------- Text extraction + live highlighting ----------
  function unwrapPreviousRead() {
    const parents = new Set();
    document.querySelectorAll(".readaloud-sentence").forEach((span) => {
      if (span.parentNode) parents.add(span.parentNode);
      span.replaceWith(document.createTextNode(span.textContent));
    });
    parents.forEach((p) => {
      try {
        p.normalize();
      } catch {}
    });
  }

  function isElementHidden(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (typeof el.checkVisibility === "function") {
      try {
        if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
          return true;
        }
      } catch {}
    }
    const style = window.getComputedStyle(el);
    return (
      style.display === "none" ||
      style.visibility === "hidden" ||
      parseFloat(style.opacity) === 0
    );
  }

  function isExcludedElement(el, mainEl = null) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return true;
    if (el.closest(EXCLUDED_SELECTOR)) return true;
    const headerAncestor = el.closest("header");
    if (headerAncestor) {
      // Allow article's own <h1> inside <article><header>, but ignore site/nav headers
      const inMain = mainEl && mainEl.contains(headerAncestor);
      const hasNav = Boolean(headerAncestor.querySelector("nav, [role='navigation']"));
      const isMainHeading = Boolean(el.closest("h1")) && inMain && !hasNav;
      if (!isMainHeading) return true;
    }
    return isElementHidden(el);
  }

  function getLinkDensity(el) {
    const total = (el.innerText || "").trim().length;
    if (!total) return 1;
    const linkLen = Array.from(el.querySelectorAll("a")).reduce(
      (sum, a) => sum + (a.innerText || "").trim().length,
      0
    );
    return linkLen / total;
  }

  function isNavigationList(listEl) {
    if (!listEl) return false;
    if (
      listEl.closest(
        ".toc, #toc, .table-of-contents, .breadcrumb, .breadcrumbs, .tags, .tag-list, .share-buttons, .social-share, nav, [role='navigation']"
      )
    ) {
      return true;
    }
    const items = Array.from(listEl.children).filter((c) => c.tagName === "LI");
    if (!items.length) return true;
    const totalChars = (listEl.innerText || "").trim().length;
    if (!totalChars) return true;
    const avgItemLen = totalChars / items.length;
    return getLinkDensity(listEl) > 0.72 && avgItemLen < 65;
  }

  function getMainContentElement() {
    // 1. Prioritize Wikipedia's exact article body before generic <main>
    const wikiBody =
      document.querySelector("#mw-content-text .mw-parser-output") ||
      document.querySelector("#mw-content-text") ||
      document.querySelector(".mw-parser-output");
    if (wikiBody && !isElementHidden(wikiBody) && (wikiBody.innerText || "").trim().length > 120) {
      return wikiBody;
    }

    // 2. Semantic <article> (pick the richest one if multiple cards/articles exist)
    const articles = Array.from(document.querySelectorAll("article")).filter(
      (el) => !el.closest(EXCLUDED_SELECTOR) && !isElementHidden(el)
    );
    if (articles.length) {
      let bestArticle = null;
      let bestLen = 0;
      for (const art of articles) {
        const len = (art.innerText || "").trim().length;
        if (len > bestLen) {
          bestLen = len;
          bestArticle = art;
        }
      }
      if (bestArticle && bestLen > 120) return bestArticle;
    }

    // 3. Explicit article content selectors, then generic main/role=main
    const KNOWN_SELECTORS = [
      '[itemprop="articleBody"]',
      ".post-content",
      ".entry-content",
      ".article-content",
      ".article-body",
      ".story-body",
      ".markdown-body",
      "main",
      '[role="main"]',
      "#content",
      "#main-content",
    ];
    for (const sel of KNOWN_SELECTORS) {
      const el = document.querySelector(sel);
      if (
        el &&
        !el.closest(EXCLUDED_SELECTOR) &&
        !isElementHidden(el) &&
        (el.innerText || "").trim().length > 200
      ) {
        return el;
      }
    }

    // 4. Readability-style paragraph scoring fallback
    const scores = new Map();
    const addScore = (el, amount) => {
      if (!el || el.closest(EXCLUDED_SELECTOR) || isElementHidden(el)) return;
      scores.set(el, (scores.get(el) || 0) + amount);
    };

    document.body.querySelectorAll("p, h2, h3, li").forEach((node) => {
      if (isExcludedElement(node, document.body)) return;
      if (node.tagName === "LI" && isNavigationList(node.parentElement)) return;
      const text = (node.innerText || "").trim();
      if (text.length < 25) return;
      const score =
        1 + (text.match(/,/g) || []).length + Math.min(Math.floor(text.length / 100), 3);
      addScore(node.parentElement, score);
      addScore(node.parentElement && node.parentElement.parentElement, score / 2);
    });

    let best = null;
    let bestScore = 0;
    scores.forEach((score, el) => {
      const text = (el.innerText || "").trim();
      if (!text) return;
      const adjusted = score * (1 - Math.min(getLinkDensity(el), 0.9));
      if (adjusted > bestScore) {
        bestScore = adjusted;
        best = el;
      }
    });

    return best || document.body;
  }

  function getArticleTitleElement(mainEl) {
    const wikiHeading = document.querySelector("#firstHeading");
    if (
      wikiHeading &&
      !wikiHeading.closest(EXCLUDED_SELECTOR) &&
      !isElementHidden(wikiHeading) &&
      (wikiHeading.innerText || "").trim().length > 0
    ) {
      return wikiHeading;
    }

    const insideH1 = mainEl.querySelector("h1");
    if (
      insideH1 &&
      !insideH1.closest(EXCLUDED_SELECTOR) &&
      !isElementHidden(insideH1) &&
      (insideH1.innerText || "").trim().length > 0
    ) {
      return insideH1;
    }

    const candidates = Array.from(document.querySelectorAll("h1"));
    for (const h1 of candidates) {
      if (h1.closest(EXCLUDED_SELECTOR) || h1.closest("nav, footer, aside") || isElementHidden(h1)) {
        continue;
      }
      const headerParent = h1.closest("header");
      if (headerParent && headerParent.querySelector("nav, [role='navigation']")) {
        continue;
      }
      if ((h1.innerText || "").trim().length > 0) return h1;
    }
    return null;
  }

  function splitSentencesWithRanges(text, maxChunkChars = 240) {
    const ranges = [];
    let start = 0;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const isEndPunct = ch === "." || ch === "!" || ch === "?" || ch === "।" || ch === "॥";
      if (!isEndPunct) continue;

      let end = i + 1;
      while (end < text.length && /[.!?।"”’')\]\u201d]/.test(text[end])) {
        end++;
      }

      const prev = text[i - 1] || "";
      const next = text[end] || "";
      if (ch === "." && /\d/.test(prev) && /\d/.test(text[i + 1] || "")) continue;
      if (ch === "." && ABBREV_RE.test(text.slice(start, i))) continue;
      if (next && !/\s/.test(next) && end < text.length) continue;

      while (start < end && /\s/.test(text[start])) start++;
      if (end > start) {
        pushSubChunks(text, start, end, maxChunkChars, ranges);
      }
      while (end < text.length && /\s/.test(text[end])) end++;
      start = end;
      i = end - 1;
    }

    while (start < text.length && /\s/.test(text[start])) start++;
    if (start < text.length) {
      let tailEnd = text.length;
      while (tailEnd > start && /\s/.test(text[tailEnd - 1])) tailEnd--;
      if (tailEnd > start) {
        pushSubChunks(text, start, tailEnd, maxChunkChars, ranges);
      }
    }

    return ranges;
  }

  function pushSubChunks(text, start, end, maxLen, out) {
    if (end - start <= maxLen) {
      const slice = text.slice(start, end).trim();
      if (slice.length > 0) out.push({ text: slice, start, end });
      return;
    }
    let pos = start;
    while (pos < end) {
      while (pos < end && /\s/.test(text[pos])) pos++;
      if (pos >= end) break;
      let limit = Math.min(end, pos + maxLen);
      if (limit < end) {
        // Prefer breaking at clause punctuation, then whitespace
        let breakAt = -1;
        for (let k = limit; k > pos + 40; k--) {
          if (/[,;:\u2014]/.test(text[k - 1]) && /\s/.test(text[k] || " ")) {
            breakAt = k;
            break;
          }
        }
        if (breakAt === -1) {
          for (let k = limit; k > pos + 20; k--) {
            if (/\s/.test(text[k])) {
              breakAt = k;
              break;
            }
          }
        }
        if (breakAt > pos) limit = breakAt;
      }
      let trimEnd = limit;
      while (trimEnd > pos && /\s/.test(text[trimEnd - 1])) trimEnd--;
      if (trimEnd > pos) {
        out.push({ text: text.slice(pos, trimEnd), start: pos, end: trimEnd });
      }
      pos = limit;
    }
  }

  function collectBlockTextNodes(blockEl, mainEl) {
    const nodes = [];
    const walker = document.createTreeWalker(blockEl, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (parent !== blockEl && isExcludedElement(parent, mainEl)) {
          return NodeFilter.FILTER_REJECT;
        }
        // Avoid double-reading nested block descendants (e.g. nested <ul>/<p> inside <li>)
        const closestBlock = parent.closest(BLOCK_TAGS_SELECTOR + ", ul, ol");
        if (closestBlock && closestBlock !== blockEl && blockEl.contains(closestBlock)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let n;
    while ((n = walker.nextNode())) nodes.push(n);
    return nodes;
  }

  function buildNormalizedBlockMap(textNodes) {
    let normText = "";
    const charToNodePos = []; // for each char index in normText -> { node, rawIndex }
    let prevWasSpace = true; // trim leading whitespace

    for (const node of textNodes) {
      const raw = node.nodeValue;
      for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (/\s/.test(ch)) {
          if (!prevWasSpace) {
            normText += " ";
            charToNodePos.push({ node, rawIndex: i });
            prevWasSpace = true;
          }
        } else {
          normText += ch;
          charToNodePos.push({ node, rawIndex: i });
          prevWasSpace = false;
        }
      }
    }

    while (normText.endsWith(" ")) {
      normText = normText.slice(0, -1);
      charToNodePos.pop();
    }

    return { normText, charToNodePos };
  }

  function extractArticleBlocks(mainEl) {
    const blocks = [];
    const seenElements = new Set();
    const seenTexts = new Set();
    const titleEl = getArticleTitleElement(mainEl);

    if (titleEl && !mainEl.contains(titleEl)) {
      const titleNodes = collectBlockTextNodes(titleEl, titleEl);
      const { normText } = buildNormalizedBlockMap(titleNodes);
      if (normText) {
        seenElements.add(titleEl);
        seenTexts.add(normText.toLowerCase());
        blocks.push({ el: titleEl, nodes: titleNodes, normText, isHeading: true });
      }
    }

    let skipSectionLevel = null;
    const candidates = mainEl.querySelectorAll(BLOCK_TAGS_SELECTOR);

    for (const el of candidates) {
      if (seenElements.has(el)) continue;
      if (isExcludedElement(el, mainEl)) continue;

      const isHeading = /^H[1-4]$/.test(el.tagName);
      if (isHeading) {
        const level = Number(el.tagName[1]);
        if (skipSectionLevel !== null && level <= skipSectionLevel) {
          skipSectionLevel = null;
        }
        const nodes = collectBlockTextNodes(el, mainEl);
        const { normText } = buildNormalizedBlockMap(nodes);
        if (!normText) continue;

        if (IGNORED_SECTION_RE.test(normText)) {
          skipSectionLevel = level;
          continue;
        }
        if (skipSectionLevel !== null) continue;

        const key = normText.toLowerCase();
        if (seenTexts.has(key)) continue;
        seenElements.add(el);
        seenTexts.add(key);
        blocks.push({ el, nodes, normText, isHeading: true });
        continue;
      }

      if (skipSectionLevel !== null) continue;

      if (el.tagName === "LI") {
        const listParent = el.closest("ul, ol");
        if (listParent && isNavigationList(listParent)) continue;
      }

      if (el.tagName === "BLOCKQUOTE" && el.querySelector("p")) continue;

      // Skip paragraphs that are pure link-navigation lines (e.g., "Read more | Share")
      if (getLinkDensity(el) > 0.85 && (el.innerText || "").trim().length < 55) continue;

      const nodes = collectBlockTextNodes(el, mainEl);
      const { normText } = buildNormalizedBlockMap(nodes);
      if (!normText || normText.length < 2) continue;

      const key = normText.toLowerCase();
      if (seenTexts.has(key)) continue;
      seenElements.add(el);
      seenTexts.add(key);
      blocks.push({ el, nodes, normText, isHeading: false });
    }

    // Fallback for pages without <p>/<li>/<h2> structure inside mainEl
    const bodyBlockCount = blocks.filter((b) => !b.isHeading).length;
    if (bodyBlockCount === 0) {
      const walker = document.createTreeWalker(mainEl, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
          const parent = node.parentElement;
          if (!parent || isExcludedElement(parent, mainEl)) return NodeFilter.FILTER_REJECT;
          if (seenElements.has(parent) || (titleEl && titleEl.contains(node))) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_ACCEPT;
        },
      });
      const fallbackNodes = [];
      let n;
      while ((n = walker.nextNode())) fallbackNodes.push(n);
      if (fallbackNodes.length) {
        const { normText } = buildNormalizedBlockMap(fallbackNodes);
        if (normText && !seenTexts.has(normText.toLowerCase())) {
          blocks.push({ el: mainEl, nodes: fallbackNodes, normText, isHeading: false });
        }
      }
    }

    return blocks;
  }

  function wrapPageForHighlighting() {
    unwrapPreviousRead();

    const mainEl = getMainContentElement();
    const blocks = extractArticleBlocks(mainEl);
    const entries = [];
    const nodeSlicesMap = new Map(); // TextNode -> [{ rawStart, rawEnd, entryIndex, sentBaseOffset }]

    for (const block of blocks) {
      const { normText, charToNodePos } = buildNormalizedBlockMap(block.nodes);
      if (!normText || !charToNodePos.length) continue;

      const sentRanges = splitSentencesWithRanges(normText);
      for (const range of sentRanges) {
        const entryIndex = entries.length;
        const entry = {
          text: range.text,
          el: null,
          els: [],
          words: [],
        };
        entries.push(entry);

        // Group contiguous characters within the same TextNode for this sentence
        let runNode = null;
        let runRawStart = 0;
        let runRawEnd = 0;
        let runNormStart = range.start;

        const flushRun = () => {
          if (!runNode) return;
          if (!nodeSlicesMap.has(runNode)) nodeSlicesMap.set(runNode, []);
          nodeSlicesMap.get(runNode).push({
            rawStart: runRawStart,
            rawEnd: runRawEnd + 1,
            entryIndex,
            sentOffset: runNormStart - range.start,
          });
          runNode = null;
        };

        for (let pos = range.start; pos < range.end; pos++) {
          const mapped = charToNodePos[pos];
          if (!mapped) continue;
          if (
            runNode === mapped.node &&
            mapped.rawIndex >= runRawEnd
          ) {
            runRawEnd = mapped.rawIndex;
          } else {
            flushRun();
            runNode = mapped.node;
            runRawStart = mapped.rawIndex;
            runRawEnd = mapped.rawIndex;
            runNormStart = pos;
          }
        }
        flushRun();
      }
    }

    // Mutate each TextNode once in clean non-overlapping slices
    nodeSlicesMap.forEach((slices, textNode) => {
      if (!textNode.parentNode) return;
      slices.sort((a, b) => a.rawStart - b.rawStart);
      const raw = textNode.nodeValue;
      const frag = document.createDocumentFragment();
      let cursor = 0;

      for (const slice of slices) {
        if (slice.rawStart > cursor) {
          frag.appendChild(document.createTextNode(raw.slice(cursor, slice.rawStart)));
        }
        const start = Math.max(cursor, slice.rawStart);
        const end = Math.min(raw.length, slice.rawEnd);
        if (end <= start) continue;

        const chunk = raw.slice(start, end);
        const sentenceSpan = document.createElement("span");
        sentenceSpan.className = "readaloud-sentence";

        const entry = entries[slice.entryIndex];
        let normCursor = slice.sentOffset;
        (chunk.match(/\S+|\s+/g) || [chunk]).forEach((tok) => {
          if (/^\s+$/.test(tok)) {
            sentenceSpan.appendChild(document.createTextNode(tok));
            normCursor += 1;
          } else {
            const wordSpan = document.createElement("span");
            wordSpan.className = "readaloud-word";
            wordSpan.textContent = tok;
            sentenceSpan.appendChild(wordSpan);
            entry.words.push({
              el: wordSpan,
              start: normCursor,
              end: normCursor + tok.length,
            });
            normCursor += tok.length;
          }
        });

        frag.appendChild(sentenceSpan);
        entry.els.push(sentenceSpan);
        if (!entry.el) entry.el = sentenceSpan;
        cursor = end;
      }

      if (cursor < raw.length) {
        frag.appendChild(document.createTextNode(raw.slice(cursor)));
      }
      textNode.parentNode.replaceChild(frag, textNode);
    });

    return entries.filter((e) => e.text && e.text.length > 0);
  }

  function sentencesFromPlainText(text) {
    return (text.match(SENTENCE_CHUNK_RE) || [text])
      .map((s) => s.trim())
      .filter((s) => s.length > 1)
      .map((s) => ({ text: s, el: null, words: [] }));
  }

  function getSelectionText() {
    const sel = window.getSelection();
    const text = sel && sel.toString().trim();
    return text && text.length > 0 ? text : null;
  }

  // ---------- Floating widget ----------
  let widget, playBtn, stopBtn, prevBtn, nextBtn, settingsBtn, statusDot;
  let settingsPanel, voiceSelectEl, rateRangeEl, rateValueEl, pitchRangeEl, pitchValueEl, volumeRangeEl, volumeValueEl;

  function buildWidget() {
    widget = document.createElement("div");
    widget.className = "readaloud-widget";
    widget.setAttribute("role", "group");
    widget.setAttribute("aria-label", "Read this page aloud");

    prevBtn = document.createElement("button");
    prevBtn.className = "readaloud-btn readaloud-nav-btn";
    prevBtn.setAttribute("aria-label", "Previous sentence");
    prevBtn.title = "Previous sentence";
    prevBtn.innerHTML = iconPrev();
    prevBtn.style.display = "none";

    playBtn = document.createElement("button");
    playBtn.className = "readaloud-btn readaloud-play";
    playBtn.setAttribute("aria-label", "Play");
    playBtn.title = "Read this page aloud";
    playBtn.innerHTML = iconPlay();

    nextBtn = document.createElement("button");
    nextBtn.className = "readaloud-btn readaloud-nav-btn";
    nextBtn.setAttribute("aria-label", "Next sentence");
    nextBtn.title = "Next sentence";
    nextBtn.innerHTML = iconNext();
    nextBtn.style.display = "none";

    stopBtn = document.createElement("button");
    stopBtn.className = "readaloud-btn readaloud-stop";
    stopBtn.setAttribute("aria-label", "Stop");
    stopBtn.title = "Stop reading";
    stopBtn.innerHTML = iconStop();
    stopBtn.style.display = "none";

    settingsBtn = document.createElement("button");
    settingsBtn.className = "readaloud-btn readaloud-settings-btn";
    settingsBtn.setAttribute("aria-label", "Voice settings");
    settingsBtn.title = "Choose voice and speed";
    settingsBtn.innerHTML = iconSettings();

    statusDot = document.createElement("span");
    statusDot.className = "readaloud-dot";

    prevBtn.addEventListener("click", () => prevSentence());
    playBtn.addEventListener("click", () => toggleRead());
    nextBtn.addEventListener("click", () => nextSentence());
    stopBtn.addEventListener("click", () => stop());
    settingsBtn.addEventListener("click", () => toggleSettingsPanel());

    widget.appendChild(settingsBtn);
    widget.appendChild(prevBtn);
    widget.appendChild(playBtn);
    widget.appendChild(nextBtn);
    widget.appendChild(stopBtn);
    widget.appendChild(statusDot);

    buildSettingsPanel();
    widget.appendChild(settingsPanel);

    document.documentElement.appendChild(widget);
  }

  function buildSettingsPanel() {
    settingsPanel = document.createElement("div");
    settingsPanel.className = "readaloud-settings-panel";
    settingsPanel.hidden = true;

    const voiceLabel = document.createElement("label");
    voiceLabel.textContent = "Voice";
    voiceSelectEl = document.createElement("select");
    voiceSelectEl.className = "readaloud-voice-select";

    const rateLabel = document.createElement("label");
    rateValueEl = document.createElement("span");
    rateValueEl.className = "readaloud-rate-value";
    rateValueEl.textContent = "1.0x";
    rateLabel.appendChild(document.createTextNode("Speed "));
    rateLabel.appendChild(rateValueEl);

    rateRangeEl = document.createElement("input");
    rateRangeEl.type = "range";
    rateRangeEl.min = "0.5";
    rateRangeEl.max = "2";
    rateRangeEl.step = "0.1";
    rateRangeEl.value = "1";

    const pitchLabel = document.createElement("label");
    pitchValueEl = document.createElement("span");
    pitchValueEl.className = "readaloud-param-value";
    pitchValueEl.textContent = "1.0";
    pitchLabel.appendChild(document.createTextNode("Pitch "));
    pitchLabel.appendChild(pitchValueEl);

    pitchRangeEl = document.createElement("input");
    pitchRangeEl.type = "range";
    pitchRangeEl.min = "0.5";
    pitchRangeEl.max = "1.5";
    pitchRangeEl.step = "0.1";
    pitchRangeEl.value = "1";

    const volumeLabel = document.createElement("label");
    volumeValueEl = document.createElement("span");
    volumeValueEl.className = "readaloud-param-value";
    volumeValueEl.textContent = "100%";
    volumeLabel.appendChild(document.createTextNode("Volume "));
    volumeLabel.appendChild(volumeValueEl);

    volumeRangeEl = document.createElement("input");
    volumeRangeEl.type = "range";
    volumeRangeEl.min = "0";
    volumeRangeEl.max = "1";
    volumeRangeEl.step = "0.05";
    volumeRangeEl.value = "1";

    voiceSelectEl.addEventListener("change", () => {
      applyVoice(voiceSelectEl.value, true);
      settingsPanel.hidden = true;
    });
    rateRangeEl.addEventListener("input", () => {
      const rate = parseFloat(rateRangeEl.value);
      rateValueEl.textContent = `${rate.toFixed(1)}x`;
      applyRate(rate, true);
    });
    pitchRangeEl.addEventListener("input", () => {
      const pitch = parseFloat(pitchRangeEl.value);
      pitchValueEl.textContent = pitch.toFixed(1);
      applyPitch(pitch, true);
    });
    volumeRangeEl.addEventListener("input", () => {
      const volume = parseFloat(volumeRangeEl.value);
      volumeValueEl.textContent = `${Math.round(volume * 100)}%`;
      applyVolume(volume, true);
    });

    settingsPanel.appendChild(voiceLabel);
    settingsPanel.appendChild(voiceSelectEl);
    settingsPanel.appendChild(rateLabel);
    settingsPanel.appendChild(rateRangeEl);
    settingsPanel.appendChild(pitchLabel);
    settingsPanel.appendChild(pitchRangeEl);
    settingsPanel.appendChild(volumeLabel);
    settingsPanel.appendChild(volumeRangeEl);
  }

  async function populateVoiceOptions() {
    if (!voiceSelectEl) return;
    const voices = await fetchAvailableVoices();
    if (!voices.length) return;
    voiceSelectEl.innerHTML = "";
    voices.forEach((v) => {
      const opt = document.createElement("option");
      opt.value = v.voiceURI;
      const tag = v.isLocalAI ? "[Local AI]" : "[Browser]";
      opt.textContent = `${tag} ${v.name}${v.lang ? ` (${v.lang})` : ""}`;
      if (v.voiceURI === state.voiceURI) opt.selected = true;
      voiceSelectEl.appendChild(opt);
    });
  }

  function toggleSettingsPanel() {
    settingsPanel.hidden = !settingsPanel.hidden;
    if (!settingsPanel.hidden) {
      populateVoiceOptions();
      rateRangeEl.value = state.rate;
      rateValueEl.textContent = `${state.rate.toFixed(1)}x`;
      pitchRangeEl.value = state.pitch;
      pitchValueEl.textContent = state.pitch.toFixed(1);
      volumeRangeEl.value = state.volume;
      volumeValueEl.textContent = `${Math.round(state.volume * 100)}%`;
    }
  }

  function iconPlay() {
    return `<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>`;
  }
  function iconPause() {
    return `<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>`;
  }
  function iconStop() {
    return `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M6 6h12v12H6z"/></svg>`;
  }
  function iconPrev() {
    return `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/></svg>`;
  }
  function iconNext() {
    return `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"/></svg>`;
  }
  function iconSettings() {
    return `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M19.4 13a7.7 7.7 0 0 0 .06-1 7.7 7.7 0 0 0-.06-1l1.86-1.45a.5.5 0 0 0 .12-.63l-1.76-3.05a.5.5 0 0 0-.6-.22l-2.2.88a7.3 7.3 0 0 0-1.73-1l-.33-2.34a.5.5 0 0 0-.5-.43h-3.52a.5.5 0 0 0-.5.43l-.33 2.34a7.3 7.3 0 0 0-1.73 1l-2.2-.88a.5.5 0 0 0-.6.22L3.62 8.92a.5.5 0 0 0 .12.63L5.6 11a7.7 7.7 0 0 0 0 2l-1.86 1.45a.5.5 0 0 0-.12.63l1.76 3.05a.5.5 0 0 0 .6.22l2.2-.88a7.3 7.3 0 0 0 1.73 1l.33 2.34a.5.5 0 0 0 .5.43h3.52a.5.5 0 0 0 .5-.43l.33-2.34a7.3 7.3 0 0 0 1.73-1l2.2.88a.5.5 0 0 0 .6-.22l1.76-3.05a.5.5 0 0 0-.12-.63L19.4 13ZM12 15.5A3.5 3.5 0 1 1 15.5 12 3.5 3.5 0 0 1 12 15.5Z"/></svg>`;
  }

  function getPageResumeKey() {
    try {
      return typeof location !== "undefined" && location.href
        ? location.href.split("#")[0]
        : "";
    } catch {
      return "";
    }
  }

  function loadWebResumePoint() {
    const key = getPageResumeKey();
    if (!key || typeof chrome === "undefined" || !chrome.storage?.local) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get(["readaloudWebResume"], (res) => {
          if (chrome.runtime?.lastError) {
            resolve(null);
            return;
          }
          const map = res?.readaloudWebResume || {};
          resolve(map[key] || null);
        });
      } catch {
        resolve(null);
      }
    });
  }

  function saveWebResumePoint(point) {
    const key = getPageResumeKey();
    if (!key || !point || typeof chrome === "undefined" || !chrome.storage?.local) return;
    try {
      chrome.storage.local.get(["readaloudWebResume"], (res) => {
        if (chrome.runtime?.lastError) return;
        const map = { ...(res?.readaloudWebResume || {}) };
        delete map[key];
        map[key] = {
          index: point.index,
          text: point.text,
          total: point.total,
          isSelection: false,
          updatedAt: Date.now(),
        };
        const keys = Object.keys(map);
        while (keys.length > 25) {
          delete map[keys.shift()];
        }
        chrome.storage.local.set({ readaloudWebResume: map });
      });
    } catch {}
  }

  function clearWebResumePoint() {
    const key = getPageResumeKey();
    if (!key || typeof chrome === "undefined" || !chrome.storage?.local) return;
    try {
      chrome.storage.local.get(["readaloudWebResume"], (res) => {
        if (chrome.runtime?.lastError) return;
        const map = { ...(res?.readaloudWebResume || {}) };
        if (!(key in map)) return;
        delete map[key];
        chrome.storage.local.set({ readaloudWebResume: map });
      });
    } catch {}
  }

  function resolveResumeSentenceIndex(sentences, savedPoint) {
    if (!savedPoint || !sentences.length) return 0;
    const clamped = Math.max(0, Math.min(sentences.length - 1, savedPoint.index || 0));
    if (savedPoint.text) {
      if (sentences[clamped]?.text === savedPoint.text) return clamped;
      const exactMatch = sentences.findIndex((s) => s.text === savedPoint.text);
      if (exactMatch >= 0) return exactMatch;
    }
    return clamped;
  }

  function getPublicStatus() {
    const total = state.sentences.length;
    const isActive = total > 0 && state.status !== "idle";
    const resumeIdx = state.resumePoint?.index ?? 0;
    const resumeTot = state.resumePoint?.total ?? 0;
    const hasResume = state.status === "idle" && Boolean(state.resumePoint && resumeTot > 0);
    const progressPct = isActive
      ? Math.min(100, Math.round(((state.index + 1) / total) * 100))
      : hasResume
        ? Math.min(100, Math.round(((resumeIdx + 1) / resumeTot) * 100))
        : 0;
    return {
      status: state.status,
      index: state.index,
      totalSentences: total,
      progressPct,
      currentSentenceText: state.sentences[state.index]?.text || "",
      hasResume,
      resumeIndex: resumeIdx,
      resumeTotal: resumeTot,
    };
  }

  function broadcastStatus() {
    chrome.runtime
      .sendMessage({ action: "webStateUpdated", state: getPublicStatus() })
      .catch(() => {});
  }

  function setWidgetState(status) {
    state.status = status;
    if (widget) {
      widget.classList.toggle("is-playing", status === "playing");
      widget.classList.toggle("is-paused", status === "paused");
      const active = status !== "idle";
      stopBtn.style.display = active ? "flex" : "none";
      prevBtn.style.display = active ? "flex" : "none";
      nextBtn.style.display = active ? "flex" : "none";
      playBtn.innerHTML = status === "playing" ? iconPause() : iconPlay();
      playBtn.setAttribute("aria-label", status === "playing" ? "Pause" : "Play");
      playBtn.title =
        status === "playing"
          ? "Pause reading"
          : state.resumePoint
            ? "Resume reading from where you stopped"
            : "Read this page aloud";
    }
    broadcastStatus();
  }

  // ---------- Highlighting ----------
  function clearHighlight() {
    if (state.highlightEls && state.highlightEls.length) {
      state.highlightEls.forEach((el) => el.classList.remove("readaloud-highlight"));
      state.highlightEls = [];
    }
    if (state.highlightEl) {
      state.highlightEl.classList.remove("readaloud-highlight");
      state.highlightEl = null;
    }
    if (state.highlightWordEl) {
      state.highlightWordEl.classList.remove("readaloud-word-highlight");
      state.highlightWordEl = null;
    }
  }

  function highlightSentence(entry) {
    clearHighlight();
    if (!entry) return;
    const els = entry.els && entry.els.length ? entry.els : entry.el ? [entry.el] : [];
    if (!els.length) return;
    els.forEach((el) => el.classList.add("readaloud-highlight"));
    els[0].scrollIntoView({ block: "center", behavior: "smooth" });
    state.highlightEl = els[0];
    state.highlightEls = els;
  }

  function highlightWordAt(entry, charIndex) {
    if (!entry.words || !entry.words.length) return;
    const word = entry.words.find((w) => charIndex >= w.start && charIndex < w.end);
    if (!word || word.el === state.highlightWordEl) return;
    if (state.highlightWordEl) {
      state.highlightWordEl.classList.remove("readaloud-word-highlight");
    }
    word.el.classList.add("readaloud-word-highlight");
    state.highlightWordEl = word.el;
  }

  function highlightWordByProgress(entry, progress) {
    if (!entry?.words?.length) return;
    const idx = Math.min(
      entry.words.length - 1,
      Math.max(0, Math.floor(progress * entry.words.length))
    );
    const word = entry.words[idx];
    if (!word || word.el === state.highlightWordEl) return;
    if (state.highlightWordEl) {
      state.highlightWordEl.classList.remove("readaloud-word-highlight");
    }
    word.el.classList.add("readaloud-word-highlight");
    state.highlightWordEl = word.el;
  }

  // ---------- Speech control ----------
  function cancelCurrentSpeech() {
    state.utterToken++;
    try {
      synth.cancel();
    } catch {}
    chrome.runtime
      .sendMessage({ _toOffscreen: true, action: "webStop", sessionId: state.sessionId })
      .catch(() => {});
  }

  function speakTextViaEngine(text, nextText, entry, sentenceIndex, onDone) {
    const token = ++state.utterToken;
    const sessionId = state.sessionId;
    const effectiveURI = resolveEffectiveVoiceURI(text);

    if (isPiperURI(effectiveURI)) {
      try {
        synth.cancel();
      } catch {}
      state.activeMode = "piper";
      chrome.runtime.sendMessage(
        {
          _toOffscreen: true,
          action: "webSpeak",
          sessionId,
          sentenceIndex,
          text,
          nextText,
          voiceURI: effectiveURI,
          rate: state.rate,
          pitch: state.pitch,
          volume: state.volume,
        },
        (resp) => {
          if (token !== state.utterToken || state.status !== "playing") return;
          if (!resp || !resp.ok) {
            if (resp?.cancelled) return;
            // Graceful fallback to browser voice if local AI engine errors
            speakWithBrowser(text, entry, token, onDone);
          }
        }
      );
      return;
    }

    if (state.activeMode === "piper") {
      chrome.runtime
        .sendMessage({ _toOffscreen: true, action: "webStop", sessionId })
        .catch(() => {});
    }
    state.activeMode = "browser";
    speakWithBrowser(text, entry, token, onDone);
  }

  function speakWithBrowser(text, entry, token, onDone) {
    try {
      synth.cancel();
    } catch {}
    const utter = new SpeechSynthesisUtterance(text);
    utter.rate = state.rate;
    utter.pitch = state.pitch;
    utter.volume = state.volume;

    const voices = synth.getVoices();
    const match =
      voices.find((v) => v.voiceURI === state.voiceURI) ||
      voices.find((v) => v.lang && v.lang.startsWith("en")) ||
      voices[0];
    if (match) utter.voice = match;

    utter.onboundary = (event) => {
      if (token !== state.utterToken) return;
      if (entry && (event.name === "word" || event.name === undefined)) {
        highlightWordAt(entry, event.charIndex);
      }
    };
    utter.onend = () => {
      if (token !== state.utterToken || state.status !== "playing") return;
      onDone();
    };
    utter.onerror = () => {
      if (token !== state.utterToken || state.status !== "playing") return;
      onDone();
    };

    synth.speak(utter);
  }

  function speakFrom(index) {
    if (index >= state.sentences.length) {
      stop(true);
      return;
    }
    state.inIntro = false;
    state.index = Math.max(0, index);
    const entry = state.sentences[state.index];
    const nextEntry = state.sentences[state.index + 1];
    highlightSentence(entry);
    broadcastStatus();

    speakTextViaEngine(entry.text, nextEntry?.text || "", entry, state.index, () => {
      if (state.status === "playing") speakFrom(state.index + 1);
    });
  }

  function getGreeting() {
    const hour = new Date().getHours();
    if (hour >= 5 && hour < 12) return "Good morning";
    if (hour >= 12 && hour < 17) return "Good afternoon";
    if (hour >= 17 && hour < 21) return "Good evening";
    return "Good night";
  }

  function speakIntro(onDone) {
    state.inIntro = true;
    const sampleText = state.sentences[0]?.text || "";
    const isHindi =
      HAS_DEVANAGARI_RE.test(sampleText) ||
      (document.documentElement.lang || "").toLowerCase().startsWith("hi") ||
      (state.voiceURI || "").includes("hi_IN");
    const greeting = isHindi
      ? "नमस्ते! आइए अब यह पृष्ठ पढ़ना शुरू करते हैं।"
      : `${getGreeting()}! Let's read this page for you.`;
    speakTextViaEngine(greeting, sampleText, null, -1, () => {
      state.inIntro = false;
      onDone();
    });
  }

  async function start() {
    const myStart = ++state.startEpoch;
    const selectionText = getSelectionText();
    state.isSelection = Boolean(selectionText);
    state.lastSelectionText = selectionText;
    state.sentences = selectionText
      ? sentencesFromPlainText(selectionText)
      : wrapPageForHighlighting();

    if (!state.sentences.length) {
      flashMessage("Nothing to read on this page.");
      return;
    }

    setWidgetState("playing");
    await new Promise((r) => loadSettings(r));
    if (myStart !== state.startEpoch || state.status !== "playing") return;

    let savedPoint = state.resumePoint;
    if (!state.isSelection && !savedPoint) {
      savedPoint = await loadWebResumePoint();
      if (myStart !== state.startEpoch || state.status !== "playing") return;
    }

    await fetchAvailableVoices();
    if (myStart !== state.startEpoch || state.status !== "playing") return;

    cancelCurrentSpeech();
    state.sessionId++;

    let startIndex = 0;
    let shouldSkipIntro = false;
    if (savedPoint) {
      if (state.isSelection) {
        if (savedPoint.isSelection && savedPoint.selectionText === selectionText) {
          startIndex = resolveResumeSentenceIndex(state.sentences, savedPoint);
          shouldSkipIntro = true;
        }
      } else if (!savedPoint.isSelection) {
        startIndex = resolveResumeSentenceIndex(state.sentences, savedPoint);
        shouldSkipIntro = true;
      }
    }

    state.index = startIndex;

    // Tell background to stop any PDF or other-tab audio before starting
    chrome.runtime.sendMessage({ action: "webPlaybackStarting" }).catch(() => {});

    if (shouldSkipIntro) {
      if (state.status === "playing") speakFrom(startIndex);
    } else {
      speakIntro(() => {
        if (state.status === "playing") speakFrom(0);
      });
    }
  }

  function pause() {
    if (state.status !== "playing") return;
    if (state.activeMode === "piper") {
      chrome.runtime
        .sendMessage({ _toOffscreen: true, action: "webPause", sessionId: state.sessionId })
        .catch(() => {});
    } else if (synth.speaking && !synth.paused) {
      synth.pause();
    }
    setWidgetState("paused");
  }

  function resume() {
    if (state.status !== "paused") return;
    setWidgetState("playing");
    if (state.activeMode === "piper") {
      chrome.runtime
        .sendMessage({ _toOffscreen: true, action: "webResume", sessionId: state.sessionId })
        .catch(() => {});
      return;
    }
    if (synth.paused && synth.speaking) {
      synth.resume();
    } else {
      speakFrom(state.index);
    }
  }

  function stop(clearResume = false) {
    state.startEpoch++;
    if (clearResume) {
      state.resumePoint = null;
      clearWebResumePoint();
    } else if (state.sentences.length > 0 && !state.inIntro && state.index < state.sentences.length) {
      const point = {
        index: state.index,
        text: state.sentences[state.index]?.text || "",
        isSelection: state.isSelection,
        selectionText: state.lastSelectionText || "",
        total: state.sentences.length,
      };
      state.resumePoint = point;
      if (!point.isSelection) {
        saveWebResumePoint(point);
      }
    }
    cancelCurrentSpeech();
    state.sessionId++;
    state.inIntro = false;
    clearHighlight();
    unwrapPreviousRead();
    state.sentences = [];
    state.index = 0;
    setWidgetState("idle");
    chrome.runtime
      .sendMessage({ action: "webPlaybackStopped", sessionId: state.sessionId })
      .catch(() => {});
  }

  function prevSentence() {
    if (!state.sentences.length) return;
    const target = Math.max(0, state.index - 1);
    cancelCurrentSpeech();
    state.index = target;
    highlightSentence(state.sentences[target]);
    broadcastStatus();
    if (state.status === "playing") {
      speakFrom(target);
    }
  }

  function nextSentence() {
    if (!state.sentences.length) return;
    if (state.index + 1 >= state.sentences.length) {
      if (state.status === "playing") stop(true);
      return;
    }
    const target = state.index + 1;
    cancelCurrentSpeech();
    state.index = target;
    highlightSentence(state.sentences[target]);
    broadcastStatus();
    if (state.status === "playing") {
      speakFrom(target);
    }
  }

  async function toggleRead() {
    if (state.status === "idle") {
      await start();
    } else if (state.status === "playing") {
      pause();
    } else if (state.status === "paused") {
      resume();
    }
  }

  function applyRate(rate, saveToStorage = false) {
    state.rate = rate;
    if (saveToStorage) chrome.storage.sync.set({ rate });
    if (state.status === "playing") {
      if (state.activeMode === "piper") {
        chrome.runtime
          .sendMessage({
            _toOffscreen: true,
            action: "webUpdateParams",
            sessionId: state.sessionId,
            rate,
          })
          .catch(() => {});
      } else {
        speakFrom(state.index);
      }
    }
  }

  function applyPitch(pitch, saveToStorage = false) {
    state.pitch = pitch;
    if (saveToStorage) chrome.storage.sync.set({ pitch });
    if (state.status === "playing" && !state.inIntro) {
      speakFrom(state.index);
    }
  }

  function applyVolume(volume, saveToStorage = false) {
    state.volume = volume;
    if (saveToStorage) chrome.storage.sync.set({ volume });
    if (state.status === "playing") {
      if (state.activeMode === "piper") {
        chrome.runtime
          .sendMessage({
            _toOffscreen: true,
            action: "webUpdateParams",
            sessionId: state.sessionId,
            volume,
          })
          .catch(() => {});
      } else {
        speakFrom(state.index);
      }
    }
  }

  function applyVoice(voiceURI, saveToStorage = false) {
    state.voiceURI = voiceURI;
    if (saveToStorage) chrome.storage.sync.set({ voiceURI });
    if (state.status === "playing") {
      if (state.inIntro) {
        speakFrom(0);
      } else {
        speakFrom(state.index);
      }
    }
  }

  function flashMessage(msg) {
    if (!widget) return;
    const note = document.createElement("div");
    note.className = "readaloud-toast";
    note.textContent = msg;
    widget.appendChild(note);
    setTimeout(() => note.remove(), 2200);
  }

  // ---------- Message handling (popup / background / offscreen) ----------
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    switch (msg.action) {
      case "toggleRead":
        toggleRead().then(() => sendResponse(getPublicStatus()));
        return true;
      case "play":
        if (typeof msg.rate === "number") state.rate = msg.rate;
        if (typeof msg.pitch === "number") state.pitch = msg.pitch;
        if (typeof msg.volume === "number") state.volume = msg.volume;
        if (msg.voiceURI !== undefined) state.voiceURI = msg.voiceURI;
        if (state.status === "paused") {
          resume();
          sendResponse(getPublicStatus());
          return false;
        }
        start().then(() => sendResponse(getPublicStatus()));
        return true;
      case "pause":
        pause();
        sendResponse(getPublicStatus());
        break;
      case "stop":
        stop();
        sendResponse(getPublicStatus());
        break;
      case "prevSentence":
        prevSentence();
        sendResponse(getPublicStatus());
        break;
      case "nextSentence":
        nextSentence();
        sendResponse(getPublicStatus());
        break;
      case "setRate":
        applyRate(msg.rate, false);
        sendResponse({ ok: true });
        break;
      case "setPitch":
        applyPitch(msg.pitch, false);
        sendResponse({ ok: true });
        break;
      case "setVolume":
        applyVolume(msg.volume, false);
        sendResponse({ ok: true });
        break;
      case "setVoice":
        applyVoice(msg.voiceURI, false);
        sendResponse({ ok: true });
        break;
      case "getStatus":
        sendResponse(getPublicStatus());
        break;
      case "getVoices":
        fetchAvailableVoices().then((voices) => sendResponse({ voices }));
        return true;

      case "webWordTick":
        if (msg.sessionId === state.sessionId && state.status === "playing") {
          const entry = state.sentences[msg.sentenceIndex];
          if (entry) highlightWordByProgress(entry, msg.progress);
        }
        sendResponse({ ok: true });
        break;

      case "webSentenceEnded":
        if (msg.sessionId === state.sessionId && state.status === "playing") {
          if (msg.sentenceIndex === -1 && state.inIntro) {
            state.inIntro = false;
            speakFrom(0);
          } else if (msg.sentenceIndex === state.index) {
            speakFrom(state.index + 1);
          }
        }
        sendResponse({ ok: true });
        break;
    }
  });

  window.addEventListener("pagehide", () => {
    if (state.status !== "idle") {
      cancelCurrentSpeech();
      chrome.runtime
        .sendMessage({ action: "webPlaybackStopped", sessionId: state.sessionId })
        .catch(() => {});
    }
  });

  // ---------- Init ----------
  function init() {
    buildWidget();
    loadSettings(() => populateVoiceOptions());
    synth.addEventListener("voiceschanged", populateVoiceOptions);
    loadWebResumePoint().then((pt) => {
      if (pt && state.status === "idle" && !state.resumePoint) {
        state.resumePoint = pt;
        setWidgetState("idle");
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
