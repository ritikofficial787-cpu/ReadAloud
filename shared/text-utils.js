// shared/text-utils.js — Shared sentence segmentation and PDF reading-order reconstruction

const ABBREV_RE = /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|Fig|No|Vol|Ch|e\.g|i\.e)$/i;

/**
 * Splits plain text into natural, speakable sentences without breaking
 * common abbreviations or decimal numbers, while capping overly long run-ons
 * so both Web Speech and Piper TTS stay responsive and never drop audio.
 */
export function splitIntoSentences(text, maxChunkChars = 240) {
  const cleaned = String(text || "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .trim();
  if (!cleaned) return [];

  const paragraphs = cleaned.split(/\n{2,}/);
  const results = [];

  for (const para of paragraphs) {
    const lineNormalized = para.replace(/\n+/g, " ").replace(/\s+/g, " ").trim();
    if (!lineNormalized) continue;

    const rawSentences = [];
    let start = 0;
    for (let i = 0; i < lineNormalized.length; i++) {
      const ch = lineNormalized[i];
      const isEndPunct = ch === "." || ch === "!" || ch === "?" || ch === "।" || ch === "॥";
      if (!isEndPunct) continue;

      // Consume trailing quotes/brackets/repeated punctuation
      let end = i + 1;
      while (end < lineNormalized.length && /[.!?।"”’')\]\u201d]/.test(lineNormalized[end])) {
        end++;
      }

      const prev = lineNormalized[i - 1] || "";
      const next = lineNormalized[end] || "";
      // Do not split decimal numbers like 3.14 or abbreviations like Dr. Smith
      if (ch === "." && /\d/.test(prev) && /\d/.test(lineNormalized[i + 1] || "")) {
        continue;
      }
      const sliceSoFar = lineNormalized.slice(start, i);
      if (ch === "." && ABBREV_RE.test(sliceSoFar)) {
        continue;
      }
      if (next && !/\s/.test(next) && end < lineNormalized.length) {
        continue;
      }

      const piece = lineNormalized.slice(start, end).trim();
      if (piece.length > 1) rawSentences.push(piece);
      while (end < lineNormalized.length && /\s/.test(lineNormalized[end])) end++;
      start = end;
      i = end - 1;
    }

    if (start < lineNormalized.length) {
      const tail = lineNormalized.slice(start).trim();
      if (tail.length > 1) rawSentences.push(tail);
    }

    for (const s of rawSentences) {
      if (s.length <= maxChunkChars) {
        results.push(s);
      } else {
        results.push(...splitLongSentence(s, maxChunkChars));
      }
    }
  }

  return results;
}

function splitLongSentence(sentence, maxLen) {
  const clauses = sentence.match(/[^,;:\u2014]+[,;:\u2014]?\s*/g) || [sentence];
  const out = [];
  let current = "";
  for (const clause of clauses) {
    if ((current + clause).trim().length > maxLen && current.trim()) {
      out.push(current.trim());
      current = clause;
    } else {
      current += clause;
    }
  }
  if (current.trim()) {
    if (current.trim().length <= maxLen) {
      out.push(current.trim());
    } else {
      // Fallback word wrap for very long punctuation-free spans
      let chunk = "";
      for (const word of current.trim().split(/\s+/)) {
        if ((chunk + " " + word).trim().length > maxLen && chunk) {
          out.push(chunk);
          chunk = word;
        } else {
          chunk = chunk ? `${chunk} ${word}` : word;
        }
      }
      if (chunk) out.push(chunk);
    }
  }
  return out;
}

/**
 * Reconstructs natural reading-order text and paragraphs from a PDF.js textContent object.
 * Handles top-to-bottom / left-to-right ordering, basic multi-column separation,
 * word spacing, and soft hyphenation across line breaks.
 */
export function reconstructPdfPageText(textContent, viewportWidth = 612) {
  const rawItems = (textContent?.items || []).filter(
    (it) => it && typeof it.str === "string" && it.str.length > 0
  );
  if (!rawItems.length) {
    return { text: "", paragraphs: [], sentences: [], nonWhitespaceChars: 0 };
  }

  const items = rawItems
    .map((it) => {
      const t = it.transform || [1, 0, 0, 1, 0, 0];
      const fontHeight = Math.hypot(t[2], t[3]) || Math.abs(t[0]) || it.height || 12;
      return {
        str: it.str,
        x: t[4],
        y: t[5],
        width: it.width || 0,
        height: fontHeight,
        hasEOL: Boolean(it.hasEOL),
      };
    })
    .filter((it) => it.str.trim().length > 0 || it.str === " ");

  const blocks = splitColumnsIfDetected(items, viewportWidth);
  const paragraphs = [];

  for (const blockItems of blocks) {
    const lines = groupIntoLines(blockItems);
    let currentPara = "";
    let prevY = null;
    let prevHeight = 12;

    for (const line of lines) {
      const lineStr = joinLineItems(line.items).trim();
      if (!lineStr) continue;

      const gap = prevY !== null ? prevY - line.y : 0;
      const isParagraphBreak = prevY !== null && gap > Math.max(line.height, prevHeight) * 1.55;

      if (isParagraphBreak && currentPara) {
        paragraphs.push(currentPara.trim());
        currentPara = lineStr;
      } else if (currentPara) {
        if (currentPara.endsWith("-") && /^[a-z\u0900-\u097F]/.test(lineStr)) {
          currentPara = currentPara.slice(0, -1) + lineStr;
        } else {
          currentPara += " " + lineStr;
        }
      } else {
        currentPara = lineStr;
      }
      prevY = line.y;
      prevHeight = line.height;
    }

    if (currentPara.trim()) {
      paragraphs.push(currentPara.trim());
    }
  }

  const fullText = paragraphs.join("\n\n");
  const sentences = [];
  paragraphs.forEach((para, pIdx) => {
    for (const s of splitIntoSentences(para)) {
      sentences.push({ text: s, paragraphIndex: pIdx });
    }
  });

  const nonWhitespaceChars = fullText.replace(/\s+/g, "").length;
  return { text: fullText, paragraphs, sentences, nonWhitespaceChars };
}

function splitColumnsIfDetected(items, pageWidth) {
  const nonEmpty = items.filter((i) => i.str.trim().length > 0);
  if (nonEmpty.length < 10 || !pageWidth) return [items];

  const mid = pageWidth * 0.5;
  let crossingMid = 0;
  let leftCount = 0;
  let rightCount = 0;

  for (const it of nonEmpty) {
    const endX = it.x + it.width;
    if (it.x < mid - 12 && endX > mid + 12) {
      crossingMid++;
    } else if (endX <= mid + 6) {
      leftCount++;
    } else if (it.x >= mid - 6) {
      rightCount++;
    }
  }

  // Only split into two columns if almost nothing spans across the center gutter
  if (
    leftCount >= 4 &&
    rightCount >= 4 &&
    crossingMid / nonEmpty.length < 0.08
  ) {
    const left = items.filter((it) => it.x + it.width * 0.5 < mid);
    const right = items.filter((it) => it.x + it.width * 0.5 >= mid);
    if (left.length && right.length) return [left, right];
  }
  return [items];
}

function groupIntoLines(items) {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];

  for (const item of sorted) {
    if (!item.str.trim()) continue;
    const tol = Math.max(3, item.height * 0.45);
    let line = lines.find((l) => Math.abs(l.y - item.y) <= tol);
    if (!line) {
      line = { y: item.y, height: item.height, items: [] };
      lines.push(line);
    }
    line.items.push(item);
    line.height = Math.max(line.height, item.height);
  }

  lines.sort((a, b) => b.y - a.y);
  for (const line of lines) {
    line.items.sort((a, b) => a.x - b.x);
  }
  return lines;
}

function joinLineItems(lineItems) {
  let out = "";
  let prevEndX = null;
  for (const it of lineItems) {
    const text = it.str;
    if (!text) continue;
    if (out && prevEndX !== null) {
      const gap = it.x - prevEndX;
      const spaceThreshold = Math.max(1.8, it.height * 0.18);
      if (gap > spaceThreshold && !out.endsWith(" ") && !text.startsWith(" ")) {
        out += " ";
      }
    }
    out += text;
    prevEndX = it.x + (it.width || text.length * it.height * 0.45);
  }
  return out;
}
