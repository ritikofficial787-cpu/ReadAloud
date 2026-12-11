// reader.js — Highlighted PDF.js visual reader synchronized with the Offscreen audio engine.

import { pdfjsLib } from "./shared/pdf-extractor.js";
import { loadSettings, saveSettings } from "./shared/settings.js";
import { formatVoiceOptionLabel } from "./shared/voices-catalog.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL(
  "vendor/pdfjs/pdf.worker.min.mjs"
);

const docTitleEl = document.getElementById("docTitle");
const prevSentenceBtn = document.getElementById("prevSentenceBtn");
const playPauseBtn = document.getElementById("playPauseBtn");
const stopBtn = document.getElementById("stopBtn");
const nextSentenceBtn = document.getElementById("nextSentenceBtn");
const prevPageBtn = document.getElementById("prevPageBtn");
const pageInput = document.getElementById("pageInput");
const totalPagesLabel = document.getElementById("totalPagesLabel");
const rangeStartInput = document.getElementById("rangeStartInput");
const rangeEndInput = document.getElementById("rangeEndInput");
const voiceSelect = document.getElementById("voiceSelect");
const rateRange = document.getElementById("rateRange");
const rateValue = document.getElementById("rateValue");
const progressFill = document.getElementById("progressFill");
const statusBanner = document.getElementById("statusBanner");
const statusBannerText = document.getElementById("statusBannerText");
const bannerChooseFileBtn = document.getElementById("bannerChooseFileBtn");
const chooseFileBtn = document.getElementById("chooseFileBtn");
const emptyChooseFileBtn = document.getElementById("emptyChooseFileBtn");
const fileInput = document.getElementById("fileInput");
const emptyState = document.getElementById("emptyState");
const pageContainer = document.getElementById("pageContainer");
const pdfCanvas = document.getElementById("pdfCanvas");
const textLayerEl = document.getElementById("textLayer");
const nowReadingBar = document.getElementById("nowReadingBar");
const nowReadingPill = document.getElementById("nowReadingPill");
const nowReadingText = document.getElementById("nowReadingText");

let visualPdfDoc = null;
let renderedPageNum = 0;
let currentRenderTask = null;
let spanIndex = []; // [{ el, start, end }]
let lastMatchedOffset = 0;
let lastPdfState = null;

function offscreenCall(payload) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ _toOffscreen: true, ...payload }, (resp) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
      } else {
        resolve(resp || { ok: false });
      }
    });
  });
}

function showBanner(msg, showFilePicker = false) {
  if (!msg) {
    statusBanner.hidden = true;
    return;
  }
  statusBannerText.textContent = msg;
  bannerChooseFileBtn.hidden = !showFilePicker;
  statusBanner.hidden = false;
}

async function openVisualPdfFromUrl(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  return openVisualPdfFromBytes(bytes);
}

async function openVisualPdfFromBytes(bytes) {
  if (visualPdfDoc) {
    const prevDoc = visualPdfDoc;
    visualPdfDoc = null;
    try {
      if (typeof prevDoc.destroy === "function") {
        await prevDoc.destroy();
      } else if (typeof prevDoc.loadingTask?.destroy === "function") {
        await prevDoc.loadingTask.destroy();
      } else {
        prevDoc.cleanup?.();
      }
    } catch {}
  }
  renderedPageNum = 0;
  visualPdfDoc = await pdfjsLib.getDocument({
    data: bytes,
    cMapUrl: chrome.runtime.getURL("vendor/pdfjs/cmaps/"),
    cMapPacked: true,
    standardFontDataUrl: chrome.runtime.getURL("vendor/pdfjs/standard_fonts/"),
    wasmUrl: chrome.runtime.getURL("vendor/pdfjs/wasm/"),
  }).promise;
  emptyState.hidden = true;
  pageContainer.hidden = false;
  return visualPdfDoc.numPages;
}

async function renderPage(pageNum) {
  if (!visualPdfDoc || pageNum < 1 || pageNum > visualPdfDoc.numPages) return;
  if (renderedPageNum === pageNum) return;
  renderedPageNum = pageNum;
  lastMatchedOffset = 0;

  if (currentRenderTask) {
    try {
      currentRenderTask.cancel();
    } catch {}
  }

  const page = await visualPdfDoc.getPage(pageNum);
  const scale = 1.35;
  const viewport = page.getViewport({ scale });
  const outputScale = window.devicePixelRatio || 1;

  pdfCanvas.width = Math.floor(viewport.width * outputScale);
  pdfCanvas.height = Math.floor(viewport.height * outputScale);
  pdfCanvas.style.width = `${Math.floor(viewport.width)}px`;
  pdfCanvas.style.height = `${Math.floor(viewport.height)}px`;

  pageContainer.style.width = `${Math.floor(viewport.width)}px`;
  pageContainer.style.height = `${Math.floor(viewport.height)}px`;
  pageContainer.style.setProperty("--scale-factor", String(scale));

  const ctx = pdfCanvas.getContext("2d");
  const transform = outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : null;
  currentRenderTask = page.render({ canvasContext: ctx, transform, viewport });
  await currentRenderTask.promise.catch(() => {});

  textLayerEl.innerHTML = "";
  const textContent = await page.getTextContent();
  const textLayer = new pdfjsLib.TextLayer({
    textContentSource: textContent,
    container: textLayerEl,
    viewport,
  });
  await textLayer.render();
  buildSpanIndex(textLayer.textDivs || []);
  applySentenceHighlight(lastPdfState?.currentSentenceText || "");
}

function normalizeForMatch(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function buildSpanIndex(divs) {
  spanIndex = [];
  let cursor = 0;
  let fullStr = "";

  for (const div of divs) {
    const raw = (div.textContent || "").replace(/\s+/g, " ").trim();
    if (!raw) continue;
    const norm = raw.toLowerCase();
    if (fullStr && !fullStr.endsWith(" ")) {
      fullStr += " ";
      cursor++;
    }
    const start = cursor;
    fullStr += norm;
    cursor += norm.length;
    spanIndex.push({ el: div, start, end: cursor });
  }
  textLayerEl.dataset.normText = fullStr;
}

function clearHighlight() {
  textLayerEl
    .querySelectorAll(".readaloud-pdf-highlight")
    .forEach((el) => el.classList.remove("readaloud-pdf-highlight"));
}

function applySentenceHighlight(sentenceText) {
  clearHighlight();
  if (!sentenceText || !spanIndex.length) return;

  const fullText = textLayerEl.dataset.normText || "";
  const needle = normalizeForMatch(sentenceText);
  if (needle.length < 3) return;

  let matchStart = fullText.indexOf(needle, Math.max(0, lastMatchedOffset - 20));
  if (matchStart === -1) {
    matchStart = fullText.indexOf(needle);
  }

  let matchLen = needle.length;
  // Fallback: match the first 40 chars if PDF text layer dropped a hyphen/space
  if (matchStart === -1 && needle.length > 24) {
    const prefix = needle.slice(0, Math.min(40, needle.length));
    matchStart = fullText.indexOf(prefix, Math.max(0, lastMatchedOffset - 20));
    if (matchStart === -1) matchStart = fullText.indexOf(prefix);
    matchLen = Math.min(needle.length, prefix.length + 25);
  }

  if (matchStart === -1) return;
  const matchEnd = matchStart + matchLen;
  lastMatchedOffset = matchStart;

  let firstMatched = null;
  for (const item of spanIndex) {
    if (item.end >= matchStart && item.start <= matchEnd) {
      item.el.classList.add("readaloud-pdf-highlight");
      if (!firstMatched) firstMatched = item.el;
    }
  }
  if (firstMatched) {
    firstMatched.scrollIntoView({ block: "center", behavior: "smooth" });
  }
}

function syncUIWithPdfState(state) {
  if (!state) return;
  lastPdfState = state;

  docTitleEl.textContent = state.title || "PDF Document";
  document.title = state.title ? `${state.title} — ReadAloud PDF` : "ReadAloud PDF Reader";

  const numPages = state.numPages || visualPdfDoc?.numPages || 0;
  totalPagesLabel.textContent = `/ ${numPages}`;
  pageInput.max = String(Math.max(1, numPages));
  pageInput.value = String(state.currentPage || 1);
  rangeStartInput.max = String(Math.max(1, numPages));
  rangeEndInput.max = String(Math.max(1, numPages));
  rangeStartInput.value = String(state.rangeStart || 1);
  rangeEndInput.value = String(state.rangeEnd || numPages || 1);

  prevPageBtn.disabled = (state.currentPage || 1) <= 1;
  nextPageBtn.disabled = (state.currentPage || 1) >= numPages;

  if (state.status === "playing") {
    playPauseBtn.textContent = state.isSynthesizing ? "⏳ Preparing…" : "⏸ Pause";
  } else if (state.status === "paused") {
    playPauseBtn.textContent = "▶ Resume";
  } else {
    playPauseBtn.textContent = state.hasResume ? "▶ Resume PDF" : "▶ Read PDF";
  }

  stopBtn.disabled = state.status === "idle";
  progressFill.style.width = `${state.pagePct || 0}%`;

  if (state.scannedWarning) {
    showBanner(state.scannedWarning, false);
  } else if (state.error) {
    showBanner(state.error, state.error.includes("Choose Local PDF"));
  } else {
    showBanner(null);
  }

  if ((state.status === "playing" || state.status === "paused") && state.currentSentenceText) {
    nowReadingBar.hidden = false;
    nowReadingPill.textContent = `Page ${state.currentPage}/${numPages} · ${state.sentenceIndex + 1}/${state.totalSentences}`;
    nowReadingText.textContent = state.currentSentenceText;
  } else {
    nowReadingBar.hidden = true;
  }

  if (visualPdfDoc && state.currentPage) {
    if (renderedPageNum !== state.currentPage) {
      renderPage(state.currentPage);
    } else if (state.status === "playing" || state.status === "paused") {
      applySentenceHighlight(state.currentSentenceText);
    } else {
      clearHighlight();
    }
  }
}

async function populateVoices() {
  const settings = await loadSettings();
  rateRange.value = settings.rate;
  rateValue.textContent = `${settings.rate.toFixed(1)}x`;

  const resp = await offscreenCall({ action: "getVoiceInventory" });
  const voices = resp?.data?.available || [];
  voiceSelect.innerHTML = "";
  voices.forEach((v) => {
    const opt = document.createElement("option");
    opt.value = v.voiceURI;
    opt.textContent = formatVoiceOptionLabel(v);
    if (v.voiceURI === settings.voiceURI) opt.selected = true;
    voiceSelect.appendChild(opt);
  });
}

async function handleLocalFile(file) {
  if (!file) return;
  showBanner("Loading PDF…", false);
  const bytes = new Uint8Array(await file.arrayBuffer());
  await openVisualPdfFromBytes(bytes);

  // Store in OPFS so offscreen shares exact bytes regardless of size
  const root = await navigator.storage.getDirectory();
  const handle = await root.getFileHandle("temp-local-pdf.pdf", { create: true });
  const writer = await handle.createWritable();
  await writer.write(bytes);
  await writer.close();

  const resp = await offscreenCall({
    action: "pdfLoadOpfsTemp",
    opfsFileName: "temp-local-pdf.pdf",
    name: file.name,
  });
  if (resp?.data) {
    syncUIWithPdfState(resp.data);
    await renderPage(resp.data.currentPage || 1);
  }
}

// ---------- Events ----------
playPauseBtn.addEventListener("click", async () => {
  const resp = await offscreenCall({
    action: "pdfToggleRead",
    page: parseInt(pageInput.value, 10) || 1,
    rangeStart: parseInt(rangeStartInput.value, 10) || 1,
    rangeEnd: parseInt(rangeEndInput.value, 10) || 1,
  });
  if (resp?.data) syncUIWithPdfState(resp.data);
});

stopBtn.addEventListener("click", async () => {
  const resp = await offscreenCall({ action: "pdfStop" });
  if (resp?.data) syncUIWithPdfState(resp.data);
});

prevSentenceBtn.addEventListener("click", async () => {
  const resp = await offscreenCall({ action: "pdfPrevSentence" });
  if (resp?.data) syncUIWithPdfState(resp.data);
});

nextSentenceBtn.addEventListener("click", async () => {
  const resp = await offscreenCall({ action: "pdfNextSentence" });
  if (resp?.data) syncUIWithPdfState(resp.data);
});

prevPageBtn.addEventListener("click", async () => {
  const resp = await offscreenCall({ action: "pdfPrevPage" });
  if (resp?.data) syncUIWithPdfState(resp.data);
});

nextPageBtn.addEventListener("click", async () => {
  const resp = await offscreenCall({ action: "pdfNextPage" });
  if (resp?.data) syncUIWithPdfState(resp.data);
});

pageInput.addEventListener("change", async () => {
  const page = parseInt(pageInput.value, 10) || 1;
  const resp = await offscreenCall({ action: "pdfGoToPage", page });
  if (resp?.data) syncUIWithPdfState(resp.data);
});

const syncRange = async () => {
  const s = parseInt(rangeStartInput.value, 10) || 1;
  const e = parseInt(rangeEndInput.value, 10) || s;
  const resp = await offscreenCall({ action: "pdfSetRange", rangeStart: s, rangeEnd: e });
  if (resp?.data) syncUIWithPdfState(resp.data);
};
rangeStartInput.addEventListener("change", syncRange);
rangeEndInput.addEventListener("change", syncRange);

voiceSelect.addEventListener("change", async () => {
  const voiceURI = voiceSelect.value;
  await saveSettings({ voiceURI });
  await offscreenCall({ action: "pdfUpdateVoiceParams", voiceURI });
});

rateRange.addEventListener("input", async () => {
  const rate = parseFloat(rateRange.value);
  rateValue.textContent = `${rate.toFixed(1)}x`;
  await saveSettings({ rate });
  await offscreenCall({ action: "pdfUpdateVoiceParams", rate });
});

[chooseFileBtn, emptyChooseFileBtn, bannerChooseFileBtn].forEach((btn) => {
  btn.addEventListener("click", () => fileInput.click());
});

fileInput.addEventListener("change", () => {
  if (fileInput.files?.[0]) handleLocalFile(fileInput.files[0]);
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.action === "pdfStateUpdated" && msg.state) {
    syncUIWithPdfState(msg.state);
  } else if (msg?.action === "voiceDownloadComplete") {
    populateVoices();
  }
});

// ---------- Init ----------
async function init() {
  await populateVoices();

  const params = new URLSearchParams(location.search);
  const urlParam = params.get("url");
  const initialPage = parseInt(params.get("page") || "1", 10) || 1;

  if (urlParam) {
    try {
      await openVisualPdfFromUrl(urlParam);
      const stateResp = await offscreenCall({ action: "pdfLoadUrl", url: urlParam });
      let activeData = stateResp?.data;
      if (initialPage > 1 && activeData?.numPages >= initialPage && activeData.currentPage !== initialPage) {
        const jumpResp = await offscreenCall({ action: "pdfGoToPage", page: initialPage });
        activeData = jumpResp?.data || activeData;
      }
      if (activeData) {
        syncUIWithPdfState(activeData);
      }
      await renderPage(activeData?.currentPage || initialPage);
    } catch (err) {
      if (urlParam.startsWith("file://")) {
        showBanner(
          "Chrome blocks extension access to file:// URLs by default. Enable 'Allow access to file URLs' in chrome://extensions or click 'Choose Local PDF' below.",
          true
        );
      } else {
        showBanner(`Could not load PDF: ${err.message}`, true);
      }
    }
  } else {
    // If an OPFS temp or active offscreen PDF exists, check state
    const existing = await offscreenCall({ action: "pdfGetState" });
    if (existing?.data?.url && !existing.data.error) {
      try {
        if (existing.data.url.startsWith("http") || existing.data.url.startsWith("file")) {
          await openVisualPdfFromUrl(existing.data.url);
        }
        syncUIWithPdfState(existing.data);
      } catch {}
    }
  }
}

init();
