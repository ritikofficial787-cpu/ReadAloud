// offscreen.js — Persistent MV3 Offscreen Document handling:
// 1. Local Piper AI neural TTS (ONNX Runtime Web + eSpeak-ng WASM)
// 2. PDF.js page-by-page text extraction and scanned-PDF detection
// 3. Authoritative single-stream audio playback for PDFs and Local-AI website reading

import {
  PIPER_CATALOG,
  BUNDLED_PIPER_VOICE_ID,
  BUNDLED_HINDI_VOICE_ID,
  isPiperVoiceURI,
  piperIdFromURI,
  piperURIFromId,
  toPiperAvailableVoice,
  toBrowserAvailableVoice,
  getPreviewText,
  normalizeLangFamily,
  hasDevanagariText,
} from "./shared/voices-catalog.js";
import { loadSettings } from "./shared/settings.js";
import {
  getAvailableLocalVoiceIds,
  downloadLocalVoice,
  removeLocalVoice,
  synthesizeSentence,
  clearSynthesisCache,
} from "./shared/piper-engine.js";
import { createPdfSession } from "./shared/pdf-extractor.js";

const synth = window.speechSynthesis;
const pdfSession = createPdfSession();

// Single-stream playback guard
let playbackToken = 0;
let currentAudio = null;
let currentAudioUrl = null;
let wordTickTimer = null;
let previewToken = 0;
let previewAudio = null;
let previewAudioUrl = null;

// Active voice/playback settings cache
let currentSettings = {
  rate: 1.0,
  pitch: 1.0,
  volume: 1.0,
  voiceURI: piperURIFromId(BUNDLED_PIPER_VOICE_ID),
};

// Active web-tab Piper playback state (when content.js delegates Local AI voice to offscreen)
const webPlayback = {
  active: false,
  paused: false,
  sessionId: null,
  tabId: null,
  sentenceIndex: 0,
};

// Active PDF playback state
const pdfState = {
  status: "idle", // idle | loading | playing | paused | error
  url: null,
  title: "",
  numPages: 0,
  currentPage: 1,
  rangeStart: 1,
  rangeEnd: 1,
  sentences: [], // [{ text, paragraphIndex }]
  sentenceIndex: 0,
  currentSentenceText: "",
  scannedWarning: null,
  error: null,
  isSynthesizing: false,
  tabId: null,
  stoppedPosition: null, // { key, currentPage, sentenceIndex, rangeStart, rangeEnd }
};

const activeDownloads = new Map(); // voiceId -> { loaded, total }

// ---------- Helpers ----------
function waitForBrowserVoices(timeoutMs = 600) {
  const initial = synth.getVoices();
  if (initial.length) return Promise.resolve(initial);
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      synth.removeEventListener("voiceschanged", finish);
      resolve(synth.getVoices());
    };
    synth.addEventListener("voiceschanged", finish);
    setTimeout(finish, timeoutMs);
  });
}

async function buildVoiceInventory() {
  const [localIds, rawBrowserVoices] = await Promise.all([
    getAvailableLocalVoiceIds(),
    waitForBrowserVoices(),
  ]);

  const localVoices = localIds
    .map((id) => PIPER_CATALOG.find((entry) => entry.id === id))
    .filter(Boolean)
    .map(toPiperAvailableVoice);

  const browserVoices = rawBrowserVoices.map(toBrowserAvailableVoice);
  const available = [...localVoices, ...browserVoices];

  const catalog = PIPER_CATALOG.map((entry) => ({
    ...entry,
    voiceURI: piperURIFromId(entry.id),
    installed: localIds.includes(entry.id),
    downloading: activeDownloads.has(entry.id),
    downloadProgress: activeDownloads.get(entry.id) || null,
  }));

  return { available, catalog };
}

async function resolveVoiceURI(preferredURI, textForLang = "") {
  const { available } = await buildVoiceInventory();
  if (!available.length) return null;

  let chosen = null;
  if (preferredURI) {
    chosen = available.find((v) => v.voiceURI === preferredURI) || null;
  }
  if (!chosen) {
    const bundledURI = piperURIFromId(BUNDLED_PIPER_VOICE_ID);
    chosen =
      available.find((v) => v.voiceURI === bundledURI) ||
      available.find((v) => normalizeLangFamily(v.lang) === "en") ||
      available[0];
  }

  // If reading Hindi Devanagari text while a non-Hindi voice is selected,
  // automatically route to an available realistic Hindi voice so Devanagari isn't silent/garbled.
  if (textForLang && hasDevanagariText(textForLang) && chosen.langFamily !== "hi") {
    const hindiLocal =
      available.find((v) => v.langFamily === "hi" && v.isLocalAI && v.gender === chosen.gender) ||
      available.find((v) => v.langFamily === "hi" && v.isLocalAI) ||
      available.find((v) => v.langFamily === "hi");
    if (hindiLocal) return hindiLocal.voiceURI;
  }

  return chosen.voiceURI;
}

function stopAudioElements() {
  if (wordTickTimer) {
    clearInterval(wordTickTimer);
    wordTickTimer = null;
  }
  if (currentAudio) {
    currentAudio.onended = null;
    currentAudio.onerror = null;
    try {
      currentAudio.pause();
    } catch {}
    currentAudio = null;
  }
  if (currentAudioUrl) {
    URL.revokeObjectURL(currentAudioUrl);
    currentAudioUrl = null;
  }
}

function stopPreviewAudio() {
  previewToken++;
  if (previewAudio) {
    previewAudio.onended = null;
    previewAudio.onerror = null;
    try {
      previewAudio.pause();
    } catch {}
    previewAudio = null;
  }
  if (previewAudioUrl) {
    URL.revokeObjectURL(previewAudioUrl);
    previewAudioUrl = null;
  }
}

function clearAllSpeech() {
  playbackToken++;
  stopPreviewAudio();
  stopAudioElements();
  try {
    synth.cancel();
  } catch {}
}

function getPdfDocKey() {
  const url = pdfState.url || "";
  if (url && url.includes("://")) return url.split("#")[0];
  if (url || pdfState.title) {
    return `local-pdf:${pdfState.title || url}:${pdfState.numPages || 0}`;
  }
  return "";
}

function loadAllPdfResumePositions() {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ action: "getPdfResumePositions" }, (resp) => {
        if (chrome.runtime?.lastError || !resp || typeof resp !== "object") {
          resolve({});
        } else {
          resolve(resp);
        }
      });
    } catch {
      resolve({});
    }
  });
}

async function savePdfResumePosition(docKey, pos) {
  if (!docKey || !pos) return;
  const map = { ...(await loadAllPdfResumePositions()) };
  delete map[docKey];
  map[docKey] = {
    currentPage: pos.currentPage,
    sentenceIndex: pos.sentenceIndex,
    rangeStart: pos.rangeStart,
    rangeEnd: pos.rangeEnd,
    updatedAt: Date.now(),
  };
  const keys = Object.keys(map);
  while (keys.length > 25) {
    delete map[keys.shift()];
  }
  chrome.runtime.sendMessage({ action: "savePdfResumePositions", positions: map }, () => {
    void chrome.runtime?.lastError;
  });
}

async function clearPdfResumePosition(docKey) {
  if (!docKey) return;
  const map = { ...(await loadAllPdfResumePositions()) };
  if (!(docKey in map)) return;
  delete map[docKey];
  chrome.runtime.sendMessage({ action: "savePdfResumePositions", positions: map }, () => {
    void chrome.runtime?.lastError;
  });
}

function getPublicPdfState() {
  const totalSentences = pdfState.sentences.length;
  const pagePct =
    totalSentences > 0
      ? Math.min(100, Math.round(((pdfState.sentenceIndex + (pdfState.status === "idle" ? 0 : 1)) / totalSentences) * 100))
      : 0;
  const docKey = getPdfDocKey();
  const hasResume =
    pdfState.status === "idle" &&
    Boolean(
      pdfState.stoppedPosition &&
        pdfState.stoppedPosition.key === docKey &&
        (pdfState.stoppedPosition.sentenceIndex > 0 ||
          pdfState.stoppedPosition.currentPage > (pdfState.rangeStart || 1))
    );

  return {
    status: pdfState.status,
    url: pdfState.url,
    title: pdfState.title,
    numPages: pdfState.numPages,
    currentPage: pdfState.currentPage,
    rangeStart: pdfState.rangeStart,
    rangeEnd: pdfState.rangeEnd,
    sentenceIndex: pdfState.sentenceIndex,
    totalSentences,
    pagePct,
    hasResume,
    currentSentenceText: pdfState.currentSentenceText,
    currentParagraphIndex: pdfState.sentences[pdfState.sentenceIndex]?.paragraphIndex ?? 0,
    scannedWarning: pdfState.scannedWarning,
    error: pdfState.error,
    isSynthesizing: pdfState.isSynthesizing,
    tabId: pdfState.tabId,
  };
}

function broadcastPdfState() {
  chrome.runtime
    .sendMessage({ action: "pdfStateUpdated", state: getPublicPdfState() })
    .catch(() => {});
}

// ---------- Voice Preview ----------
async function handlePreviewVoice({ voiceURI, rate, pitch, volume }) {
  // Pause active reading cleanly so preview never overlaps active speech
  if (pdfState.status === "playing") {
    pdfPause();
  }
  if (webPlayback.active && !webPlayback.paused) {
    webPause(webPlayback.sessionId);
    chrome.runtime
      .sendMessage({
        action: "forwardToTab",
        tabId: webPlayback.tabId,
        payload: { action: "pause" },
      })
      .catch(() => {});
  }

  stopPreviewAudio();
  try {
    if (pdfState.status !== "paused") synth.cancel();
  } catch {}

  const token = ++previewToken;
  const resolvedURI = await resolveVoiceURI(voiceURI);
  if (!resolvedURI) throw new Error("No available voices found.");

  const { available } = await buildVoiceInventory();
  const meta = available.find((v) => v.voiceURI === resolvedURI);
  const sampleText = getPreviewText(meta?.lang || "en-US", meta?.id || resolvedURI);
  const r = typeof rate === "number" ? rate : currentSettings.rate;
  const p = typeof pitch === "number" ? pitch : currentSettings.pitch;
  const vol = typeof volume === "number" ? volume : currentSettings.volume;

  if (isPiperVoiceURI(resolvedURI)) {
    try {
      const voiceId = piperIdFromURI(resolvedURI);
      const { wavBlob } = await synthesizeSentence(voiceId, sampleText, p);
      if (token !== previewToken) return;
      const url = URL.createObjectURL(wavBlob);
      const audio = new Audio(url);
      audio.playbackRate = r;
      audio.volume = vol;
      previewAudio = audio;
      previewAudioUrl = url;
      audio.onended = () => {
        if (token === previewToken) stopPreviewAudio();
      };
      audio.onerror = () => {
        if (token === previewToken) stopPreviewAudio();
      };
      await audio.play();
      return { ok: true, voiceURI: resolvedURI };
    } catch {
      // Fall back to an available browser voice if local AI synthesis fails
    }
  }

  const voices = await waitForBrowserVoices();
  const match = voices.find((v) => v.voiceURI === resolvedURI) || voices[0];
  if (!match) throw new Error("Browser voice not available.");
  // Cancel any paused browser synth before previewing
  synth.cancel();
  const utter = new SpeechSynthesisUtterance(sampleText);
  utter.voice = match;
  utter.rate = r;
  utter.pitch = p;
  utter.volume = vol;
  synth.speak(utter);
  return { ok: true, voiceURI: resolvedURI };
}

// ---------- Web Content-Script Local AI Speech Bridge ----------
async function webSpeak({ sessionId, tabId, sentenceIndex, text, nextText, voiceURI, rate, pitch, volume }) {
  // Ensure PDF reading is stopped so website and PDF never overlap
  if (pdfState.status === "playing" || pdfState.status === "paused") {
    pdfStop();
  }

  clearAllSpeech();
  const token = playbackToken;

  webPlayback.active = true;
  webPlayback.paused = false;
  webPlayback.sessionId = sessionId;
  webPlayback.tabId = tabId;
  webPlayback.sentenceIndex = sentenceIndex;

  currentSettings = {
    rate: typeof rate === "number" ? rate : currentSettings.rate,
    pitch: typeof pitch === "number" ? pitch : currentSettings.pitch,
    volume: typeof volume === "number" ? volume : currentSettings.volume,
    voiceURI: voiceURI || currentSettings.voiceURI,
  };

  const resolvedURI = await resolveVoiceURI(currentSettings.voiceURI, text);
  if (token !== playbackToken) return { ok: false, cancelled: true };

  const voiceId = piperIdFromURI(resolvedURI) || BUNDLED_PIPER_VOICE_ID;
  const { wavBlob } = await synthesizeSentence(voiceId, text, currentSettings.pitch);
  if (token !== playbackToken) return { ok: false, cancelled: true };

  // Background prefetch next sentence while playing current one
  if (nextText && nextText.trim()) {
    resolveVoiceURI(currentSettings.voiceURI, nextText)
      .then((nextURI) => {
        const nextId = piperIdFromURI(nextURI);
        if (nextId) return synthesizeSentence(nextId, nextText, currentSettings.pitch);
      })
      .catch(() => {});
  }

  const url = URL.createObjectURL(wavBlob);
  const audio = new Audio(url);
  audio.playbackRate = currentSettings.rate;
  audio.volume = currentSettings.volume;
  currentAudio = audio;
  currentAudioUrl = url;

  wordTickTimer = setInterval(() => {
    if (token !== playbackToken || !currentAudio || currentAudio.paused) return;
    if (currentAudio.duration > 0) {
      const progress = Math.min(1, Math.max(0, currentAudio.currentTime / currentAudio.duration));
      chrome.runtime
        .sendMessage({
          action: "forwardToTab",
          tabId,
          payload: { action: "webWordTick", sessionId, sentenceIndex, progress },
        })
        .catch(() => {});
    }
  }, 85);

  audio.onended = () => {
    if (token !== playbackToken) return;
    stopAudioElements();
    chrome.runtime
      .sendMessage({
        action: "forwardToTab",
        tabId,
        payload: { action: "webSentenceEnded", sessionId, sentenceIndex },
      })
      .catch(() => {});
  };

  audio.onerror = () => {
    if (token !== playbackToken) return;
    stopAudioElements();
    chrome.runtime
      .sendMessage({
        action: "forwardToTab",
        tabId,
        payload: { action: "webSentenceEnded", sessionId, sentenceIndex, hadError: true },
      })
      .catch(() => {});
  };

  await audio.play();
  return { ok: true };
}

function webPause(sessionId) {
  if (!webPlayback.active || (sessionId && webPlayback.sessionId !== sessionId)) return;
  webPlayback.paused = true;
  if (currentAudio && !currentAudio.paused) {
    currentAudio.pause();
  }
}

function webResume(sessionId) {
  if (!webPlayback.active || (sessionId && webPlayback.sessionId !== sessionId)) return;
  webPlayback.paused = false;
  if (currentAudio && currentAudio.paused) {
    currentAudio.play().catch(() => {});
  }
}

function webStop(sessionId) {
  if (sessionId && webPlayback.sessionId && webPlayback.sessionId !== sessionId) return;
  webPlayback.active = false;
  webPlayback.paused = false;
  webPlayback.sessionId = null;
  webPlayback.tabId = null;
  clearAllSpeech();
}

function webUpdateParams({ sessionId, rate, volume }) {
  if (typeof rate === "number") currentSettings.rate = rate;
  if (typeof volume === "number") currentSettings.volume = volume;
  if (!webPlayback.active || (sessionId && webPlayback.sessionId !== sessionId)) return;
  if (currentAudio) {
    if (typeof rate === "number") currentAudio.playbackRate = rate;
    if (typeof volume === "number") currentAudio.volume = volume;
  }
}

// ---------- PDF Session & Playback ----------
async function applyLoadedPdfInfo(info, tabId) {
  pdfState.url = info.url;
  pdfState.title = info.title;
  pdfState.numPages = info.numPages;
  pdfState.currentPage = 1;
  pdfState.rangeStart = 1;
  pdfState.rangeEnd = info.numPages;
  pdfState.sentenceIndex = 0;
  pdfState.sentences = [];
  pdfState.currentSentenceText = "";
  pdfState.scannedWarning = null;
  pdfState.error = null;
  pdfState.status = "idle";
  pdfState.tabId = tabId ?? null;
  pdfState.stoppedPosition = null;

  const docKey = getPdfDocKey();
  const savedAll = await loadAllPdfResumePositions();
  const saved = docKey ? savedAll[docKey] : null;

  if (saved && saved.currentPage >= 1 && saved.currentPage <= info.numPages) {
    const startR = clampPage(saved.rangeStart ?? 1, info.numPages);
    const endR = Math.max(startR, clampPage(saved.rangeEnd ?? info.numPages, info.numPages));
    pdfState.rangeStart = startR;
    pdfState.rangeEnd = endR;
    await loadPdfPageIntoState(saved.currentPage);
    const maxIdx = Math.max(0, pdfState.sentences.length - 1);
    const restoredIdx = Math.max(0, Math.min(maxIdx, saved.sentenceIndex || 0));
    pdfState.sentenceIndex = restoredIdx;
    pdfState.currentSentenceText = pdfState.sentences[restoredIdx]?.text || "";
    pdfState.stoppedPosition = {
      key: docKey,
      currentPage: pdfState.currentPage,
      sentenceIndex: restoredIdx,
      rangeStart: startR,
      rangeEnd: endR,
    };
  } else {
    await loadPdfPageIntoState(1);
  }

  broadcastPdfState();
  return getPublicPdfState();
}

async function pdfLoadUrl({ url, tabId, forceReload }) {
  if (!forceReload && pdfState.url === url && pdfState.numPages > 0) {
    if (tabId) pdfState.tabId = tabId;
    return getPublicPdfState();
  }
  pdfStop();
  pdfState.status = "loading";
  pdfState.url = url;
  pdfState.error = null;
  pdfState.scannedWarning = null;
  broadcastPdfState();

  try {
    const info = await pdfSession.openFromUrl(url);
    return await applyLoadedPdfInfo(info, tabId);
  } catch (err) {
    pdfState.status = "error";
    pdfState.error = err.message || "Failed to load PDF.";
    pdfState.numPages = 0;
    pdfState.sentences = [];
    broadcastPdfState();
    return getPublicPdfState();
  }
}

async function pdfLoadBuffer({ bufferBase64, buffer, name, tabId }) {
  pdfStop();
  pdfState.status = "loading";
  pdfState.error = null;
  pdfState.scannedWarning = null;
  broadcastPdfState();

  try {
    let bytes;
    if (typeof bufferBase64 === "string") {
      const bin = atob(bufferBase64);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } else if (Array.isArray(buffer)) {
      bytes = new Uint8Array(buffer);
    } else {
      bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    }
    const info = await pdfSession.openFromBuffer(bytes, name || "Local PDF");
    return await applyLoadedPdfInfo(info, tabId);
  } catch (err) {
    pdfState.status = "error";
    pdfState.error = err.message || "Failed to read PDF file.";
    pdfState.numPages = 0;
    pdfState.sentences = [];
    broadcastPdfState();
    return getPublicPdfState();
  }
}

async function pdfLoadOpfsTemp({ opfsFileName, name, tabId }) {
  pdfStop();
  pdfState.status = "loading";
  pdfState.error = null;
  pdfState.scannedWarning = null;
  broadcastPdfState();

  try {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle(opfsFileName || "temp-local-pdf.pdf");
    const file = await handle.getFile();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const info = await pdfSession.openFromBuffer(bytes, name || file.name || "Local PDF");
    return await applyLoadedPdfInfo(info, tabId);
  } catch (err) {
    pdfState.status = "error";
    pdfState.error = err.message || "Failed to read local PDF file.";
    pdfState.numPages = 0;
    pdfState.sentences = [];
    broadcastPdfState();
    return getPublicPdfState();
  }
}

async function loadPdfPageIntoState(pageNum) {
  const data = await pdfSession.extractPage(pageNum);
  pdfState.currentPage = data.pageNum;
  pdfState.sentences = data.sentences;
  pdfState.sentenceIndex = 0;
  pdfState.currentSentenceText = data.sentences[0]?.text || "";

  if (data.isScanned) {
    pdfState.scannedWarning =
      "This page appears to be scanned (image-only with no selectable text). OCR is required to read scanned PDFs.";
  } else if (data.isEmpty) {
    pdfState.scannedWarning = "This page contains no selectable text.";
  } else {
    pdfState.scannedWarning = null;
  }
  return data;
}

async function findFirstReadablePageInRange(startPage, endPage) {
  for (let p = startPage; p <= endPage; p++) {
    const data = await pdfSession.extractPage(p);
    if (data.sentences.length > 0) return data;
  }
  return null;
}

async function speakPdfSentence(pageNum, sentenceIdx) {
  const token = ++playbackToken;
  stopAudioElements();
  try {
    synth.cancel();
  } catch {}

  if (pageNum > pdfState.rangeEnd) {
    pdfStop({ clearResume: true });
    return;
  }

  let pageData = await pdfSession.extractPage(pageNum);
  if (token !== playbackToken || pdfState.status !== "playing") return;

  if (!pageData.sentences.length) {
    // Check if subsequent pages in range have readable text or if whole selection is scanned
    const nextReadable = await findFirstReadablePageInRange(pageNum + 1, pdfState.rangeEnd);
    if (token !== playbackToken || pdfState.status !== "playing") return;

    if (!nextReadable) {
      pdfState.currentPage = pageData.pageNum;
      pdfState.sentences = [];
      pdfState.sentenceIndex = 0;
      pdfState.currentSentenceText = "";
      pdfState.isSynthesizing = false;
      pdfState.scannedWarning = pageData.isScanned
        ? "This PDF appears to be a scanned/image-only document without selectable text. OCR (Optical Character Recognition) is required to read it."
        : "No selectable text found in the selected page range. If this is a scanned PDF, OCR is required.";
      pdfState.status = "idle";
      broadcastPdfState();
      return;
    }

    pageData = nextReadable;
  }

  if (pdfState.currentPage !== pageData.pageNum || pdfState.sentences !== pageData.sentences) {
    pdfState.currentPage = pageData.pageNum;
    pdfState.sentences = pageData.sentences;
    pdfState.scannedWarning = null;
  }

  if (sentenceIdx >= pageData.sentences.length) {
    if (pageData.pageNum < pdfState.rangeEnd) {
      await speakPdfSentence(pageData.pageNum + 1, 0);
    } else {
      pdfStop({ clearResume: true });
    }
    return;
  }

  const idx = Math.max(0, sentenceIdx);
  pdfState.sentenceIndex = idx;
  const entry = pageData.sentences[idx];
  pdfState.currentSentenceText = entry.text;
  pdfState.scannedWarning = null;
  pdfState.error = null;

  // Natural breathing pause when moving into a new paragraph
  if (idx > 0 && entry.paragraphIndex > pageData.sentences[idx - 1].paragraphIndex) {
    broadcastPdfState();
    await new Promise((r) => setTimeout(r, 220));
    if (token !== playbackToken || pdfState.status !== "playing") return;
  }

  currentSettings = await loadSettings();
  if (token !== playbackToken || pdfState.status !== "playing") return;

  const voiceURI = await resolveVoiceURI(currentSettings.voiceURI, entry.text);
  if (token !== playbackToken || pdfState.status !== "playing") return;

  if (isPiperVoiceURI(voiceURI)) {
    pdfState.isSynthesizing = true;
    broadcastPdfState();

    const voiceId = piperIdFromURI(voiceURI) || BUNDLED_PIPER_VOICE_ID;
    let wavBlob = null;
    let aiFailed = false;
    try {
      ({ wavBlob } = await synthesizeSentence(voiceId, entry.text, currentSettings.pitch));
    } catch (err) {
      aiFailed = true;
      console.warn("Local AI voice unavailable, falling back to browser voice:", err);
    }
    if (token !== playbackToken || pdfState.status !== "playing") {
      pdfState.isSynthesizing = false;
      return;
    }
    pdfState.isSynthesizing = false;

    if (!aiFailed && wavBlob) {
      broadcastPdfState();

      // Prefetch next sentence (or first sentence of next page) seamlessly
      const nextEntry = pageData.sentences[idx + 1];
      if (nextEntry) {
        resolveVoiceURI(currentSettings.voiceURI, nextEntry.text)
          .then((nUri) => {
            const nId = piperIdFromURI(nUri);
            if (nId) return synthesizeSentence(nId, nextEntry.text, currentSettings.pitch);
          })
          .catch(() => {});
      } else if (pageData.pageNum < pdfState.rangeEnd) {
        pdfSession
          .extractPage(pageData.pageNum + 1)
          .then(async (np) => {
            if (np.sentences[0]) {
              const nUri = await resolveVoiceURI(currentSettings.voiceURI, np.sentences[0].text);
              const nId = piperIdFromURI(nUri);
              if (nId) await synthesizeSentence(nId, np.sentences[0].text, currentSettings.pitch);
            }
          })
          .catch(() => {});
      }

      const url = URL.createObjectURL(wavBlob);
      const audio = new Audio(url);
      audio.playbackRate = currentSettings.rate;
      audio.volume = currentSettings.volume;
      currentAudio = audio;
      currentAudioUrl = url;

      audio.onended = () => {
        if (token !== playbackToken || pdfState.status !== "playing") return;
        stopAudioElements();
        speakPdfSentence(pageData.pageNum, idx + 1);
      };
      audio.onerror = () => {
        if (token !== playbackToken || pdfState.status !== "playing") return;
        stopAudioElements();
        speakPdfSentence(pageData.pageNum, idx + 1);
      };

      try {
        await audio.play();
      } catch (err) {
        if (token !== playbackToken) return;
        pdfState.status = "error";
        pdfState.error = err.message || "Audio playback failed.";
        broadcastPdfState();
      }
      return;
    }
  }

  // Browser SpeechSynthesis playback
  broadcastPdfState();
  const voices = await waitForBrowserVoices();
  if (token !== playbackToken || pdfState.status !== "playing") return;
  const match = voices.find((v) => v.voiceURI === voiceURI) || voices[0];

  const utter = new SpeechSynthesisUtterance(entry.text);
  if (match) utter.voice = match;
  utter.rate = currentSettings.rate;
  utter.pitch = currentSettings.pitch;
  utter.volume = currentSettings.volume;

  utter.onend = () => {
    if (token !== playbackToken || pdfState.status !== "playing") return;
    speakPdfSentence(pageData.pageNum, idx + 1);
  };
  utter.onerror = () => {
    if (token !== playbackToken || pdfState.status !== "playing") return;
    speakPdfSentence(pageData.pageNum, idx + 1);
  };

  synth.speak(utter);
}

async function pdfStart({ page, rangeStart, rangeEnd } = {}) {
  if (!pdfSession.getDoc()) {
    pdfState.error = "No PDF document loaded.";
    broadcastPdfState();
    return getPublicPdfState();
  }

  // Stop any website reading in tabs before starting PDF reading
  webStop();
  chrome.runtime.sendMessage({ action: "stopAllWebTabs" }).catch(() => {});

  const total = pdfSession.getNumPages();
  const startR = clampPage(rangeStart ?? pdfState.rangeStart, total);
  const endR = Math.max(startR, clampPage(rangeEnd ?? pdfState.rangeEnd, total));
  pdfState.rangeStart = startR;
  pdfState.rangeEnd = endR;

  const targetPage = clampPage(page ?? pdfState.currentPage ?? startR, total);
  if (targetPage < startR || targetPage > endR) {
    pdfState.rangeStart = Math.min(startR, targetPage);
    pdfState.rangeEnd = Math.max(endR, targetPage);
  }

  const docKey = getPdfDocKey();
  const resumeMatches =
    pdfState.stoppedPosition &&
    pdfState.stoppedPosition.key === docKey &&
    pdfState.stoppedPosition.currentPage === targetPage;
  const startSentenceIdx = resumeMatches
    ? Math.max(0, pdfState.stoppedPosition.sentenceIndex || 0)
    : 0;
  if (!resumeMatches) {
    pdfState.stoppedPosition = null;
  }

  pdfState.status = "playing";
  pdfState.error = null;
  broadcastPdfState();

  await speakPdfSentence(targetPage, startSentenceIdx);
  return getPublicPdfState();
}

function pdfPause() {
  if (pdfState.status !== "playing") return getPublicPdfState();
  playbackToken++; // cancel pending async synthesis continuation
  pdfState.status = "paused";
  pdfState.isSynthesizing = false;
  if (currentAudio && !currentAudio.paused) {
    currentAudio.pause();
  } else if (synth.speaking && !synth.paused) {
    synth.pause();
  }
  broadcastPdfState();
  return getPublicPdfState();
}

async function pdfResume() {
  if (pdfState.status !== "paused") return getPublicPdfState();
  pdfState.status = "playing";
  broadcastPdfState();

  const resolvedURI = await resolveVoiceURI(currentSettings.voiceURI);
  if (isPiperVoiceURI(resolvedURI) && currentAudio && currentAudio.paused) {
    try {
      await currentAudio.play();
      return getPublicPdfState();
    } catch {
      // Fall through to re-speak current sentence
    }
  } else if (!isPiperVoiceURI(resolvedURI) && synth.paused && synth.speaking) {
    synth.resume();
    return getPublicPdfState();
  }

  await speakPdfSentence(pdfState.currentPage, pdfState.sentenceIndex);
  return getPublicPdfState();
}

function pdfStop(opts = {}) {
  const clearResume = Boolean(opts && opts.clearResume);
  const wasActive = pdfState.status === "playing" || pdfState.status === "paused";
  const docKey = getPdfDocKey();

  clearAllSpeech();
  pdfState.status = "idle";
  pdfState.isSynthesizing = false;

  if (clearResume) {
    pdfState.stoppedPosition = null;
    pdfState.currentPage = pdfState.rangeStart || 1;
    pdfState.sentenceIndex = 0;
    pdfState.currentSentenceText = pdfState.sentences[0]?.text || "";
    if (docKey) clearPdfResumePosition(docKey);
    if (pdfSession.getDoc()) {
      loadPdfPageIntoState(pdfState.currentPage)
        .then(() => broadcastPdfState())
        .catch(() => broadcastPdfState());
      return getPublicPdfState();
    }
  } else if (wasActive && pdfSession.getDoc()) {
    const savedPos = {
      key: docKey,
      currentPage: pdfState.currentPage,
      sentenceIndex: pdfState.sentenceIndex,
      rangeStart: pdfState.rangeStart,
      rangeEnd: pdfState.rangeEnd,
    };
    pdfState.stoppedPosition = savedPos;
    if (docKey) savePdfResumePosition(docKey, savedPos);
  }

  broadcastPdfState();
  return getPublicPdfState();
}

async function pdfGoToPage(pageNum, preservePlayback = true) {
  if (!pdfSession.getDoc()) return getPublicPdfState();
  const total = pdfSession.getNumPages();
  const target = clampPage(pageNum, total);

  if (target < pdfState.rangeStart) pdfState.rangeStart = target;
  if (target > pdfState.rangeEnd) pdfState.rangeEnd = target;

  const wasPlaying = pdfState.status === "playing";
  clearAllSpeech();
  await loadPdfPageIntoState(target);

  if (wasPlaying && preservePlayback) {
    pdfState.status = "playing";
    await speakPdfSentence(target, 0);
  } else {
    if (pdfState.status === "paused") {
      pdfState.sentenceIndex = 0;
    } else {
      const docKey = getPdfDocKey();
      pdfState.stoppedPosition = {
        key: docKey,
        currentPage: target,
        sentenceIndex: 0,
        rangeStart: pdfState.rangeStart,
        rangeEnd: pdfState.rangeEnd,
      };
      if (docKey) savePdfResumePosition(docKey, pdfState.stoppedPosition);
    }
    broadcastPdfState();
  }
  return getPublicPdfState();
}

async function pdfJumpSentence(delta) {
  if (!pdfSession.getDoc()) return getPublicPdfState();
  const wasPlaying = pdfState.status === "playing";
  let targetPage = pdfState.currentPage;
  let targetIdx = pdfState.sentenceIndex + delta;

  if (targetIdx < 0) {
    if (targetPage > pdfState.rangeStart) {
      targetPage -= 1;
      await loadPdfPageIntoState(targetPage);
      targetIdx = Math.max(0, pdfState.sentences.length - 1);
    } else {
      targetIdx = 0;
    }
  } else if (targetIdx >= pdfState.sentences.length) {
    if (targetPage < pdfState.rangeEnd) {
      targetPage += 1;
      await loadPdfPageIntoState(targetPage);
      targetIdx = 0;
    } else {
      if (wasPlaying) return pdfStop({ clearResume: true });
      targetIdx = Math.max(0, pdfState.sentences.length - 1);
    }
  }

  clearAllSpeech();
  pdfState.sentenceIndex = targetIdx;
  pdfState.currentSentenceText = pdfState.sentences[targetIdx]?.text || "";

  if (wasPlaying) {
    pdfState.status = "playing";
    await speakPdfSentence(targetPage, targetIdx);
  } else {
    if (pdfState.status === "idle") {
      const docKey = getPdfDocKey();
      pdfState.stoppedPosition = {
        key: docKey,
        currentPage: targetPage,
        sentenceIndex: targetIdx,
        rangeStart: pdfState.rangeStart,
        rangeEnd: pdfState.rangeEnd,
      };
      if (docKey) savePdfResumePosition(docKey, pdfState.stoppedPosition);
    }
    broadcastPdfState();
  }
  return getPublicPdfState();
}

function pdfSetRange(rangeStart, rangeEnd) {
  if (!pdfSession.getDoc()) return getPublicPdfState();
  const total = pdfSession.getNumPages();
  const s = clampPage(rangeStart, total);
  const e = Math.max(s, clampPage(rangeEnd, total));
  pdfState.rangeStart = s;
  pdfState.rangeEnd = e;
  broadcastPdfState();
  return getPublicPdfState();
}

async function pdfUpdateVoiceParams({ voiceURI, rate, pitch, volume }) {
  const voiceChanged = voiceURI !== undefined && voiceURI !== currentSettings.voiceURI;
  const pitchChanged = typeof pitch === "number" && Math.abs(pitch - currentSettings.pitch) > 0.01;
  const rateChanged = typeof rate === "number" && Math.abs(rate - currentSettings.rate) > 0.01;

  if (voiceURI !== undefined) currentSettings.voiceURI = voiceURI;
  if (typeof rate === "number") currentSettings.rate = rate;
  if (typeof pitch === "number") currentSettings.pitch = pitch;
  if (typeof volume === "number") currentSettings.volume = volume;

  if (pdfState.status !== "playing" && pdfState.status !== "paused") {
    return getPublicPdfState();
  }

  const activeIsPiper = isPiperVoiceURI(await resolveVoiceURI(currentSettings.voiceURI));

  // If only speed/volume changed while playing Piper audio, apply live immediately
  if (!voiceChanged && !pitchChanged && activeIsPiper && currentAudio) {
    if (typeof rate === "number") currentAudio.playbackRate = rate;
    if (typeof volume === "number") currentAudio.volume = volume;
    return getPublicPdfState();
  }

  // If voice or pitch changed (or browser speech rate changed) while playing, re-speak current sentence seamlessly
  if (pdfState.status === "playing" && (voiceChanged || pitchChanged || (!activeIsPiper && rateChanged))) {
    clearSynthesisCache();
    await speakPdfSentence(pdfState.currentPage, pdfState.sentenceIndex);
  } else if (pdfState.status === "paused" && (voiceChanged || pitchChanged || rateChanged)) {
    // Discard old paused buffer so resuming uses the newly chosen voice/rate/pitch
    clearAllSpeech();
    clearSynthesisCache();
  }

  return getPublicPdfState();
}

function clampPage(val, max) {
  const n = Number(val) || 1;
  return Math.max(1, Math.min(max || 1, Math.floor(n)));
}

// ---------- Message Router ----------
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg._target !== "offscreen") return false;

  (async () => {
    switch (msg.action) {
      case "getVoiceInventory":
        return await buildVoiceInventory();

      case "previewVoice":
        return await handlePreviewVoice(msg);

      case "downloadLocalVoice": {
        const { voiceId } = msg;
        if (activeDownloads.has(voiceId)) return { ok: true, alreadyDownloading: true };
        activeDownloads.set(voiceId, { loaded: 0, total: 1 });
        try {
          await downloadLocalVoice(voiceId, (prog) => {
            activeDownloads.set(voiceId, { loaded: prog.loaded, total: prog.total });
            chrome.runtime
              .sendMessage({
                action: "voiceDownloadProgress",
                voiceId,
                loaded: prog.loaded,
                total: prog.total,
              })
              .catch(() => {});
          });
          activeDownloads.delete(voiceId);
          chrome.runtime
            .sendMessage({ action: "voiceDownloadComplete", voiceId })
            .catch(() => {});
          return { ok: true, inventory: await buildVoiceInventory() };
        } catch (err) {
          activeDownloads.delete(voiceId);
          chrome.runtime
            .sendMessage({
              action: "voiceDownloadError",
              voiceId,
              error: err.message || "Download failed",
            })
            .catch(() => {});
          throw err;
        }
      }

      case "removeLocalVoice":
        await removeLocalVoice(msg.voiceId);
        return { ok: true, inventory: await buildVoiceInventory() };

      case "webSpeak":
        return await webSpeak(msg);
      case "webPause":
        webPause(msg.sessionId);
        return { ok: true };
      case "webResume":
        webResume(msg.sessionId);
        return { ok: true };
      case "webStop":
        webStop(msg.sessionId);
        return { ok: true };
      case "webUpdateParams":
        webUpdateParams(msg);
        return { ok: true };

      case "pdfLoadUrl":
        return await pdfLoadUrl(msg);
      case "pdfLoadBuffer":
        return await pdfLoadBuffer(msg);
      case "pdfLoadOpfsTemp":
        return await pdfLoadOpfsTemp(msg);
      case "pdfStart":
        return await pdfStart(msg);
      case "pdfToggleRead":
        if (pdfState.status === "playing") return pdfPause();
        if (pdfState.status === "paused") return await pdfResume();
        return await pdfStart(msg);
      case "pdfPause":
        return pdfPause();
      case "pdfResume":
        return await pdfResume();
      case "pdfStop":
        return pdfStop();
      case "pdfNextPage":
        return await pdfGoToPage(pdfState.currentPage + 1);
      case "pdfPrevPage":
        return await pdfGoToPage(pdfState.currentPage - 1);
      case "pdfGoToPage":
        return await pdfGoToPage(msg.page);
      case "pdfNextSentence":
        return await pdfJumpSentence(1);
      case "pdfPrevSentence":
        return await pdfJumpSentence(-1);
      case "pdfSetRange":
        return pdfSetRange(msg.rangeStart, msg.rangeEnd);
      case "pdfUpdateVoiceParams":
        return await pdfUpdateVoiceParams(msg);
      case "pdfGetState":
        return getPublicPdfState();

      default:
        throw new Error(`Unknown offscreen action: ${msg.action}`);
    }
  })()
    .then((res) => sendResponse({ ok: true, data: res }))
    .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));

  return true;
});

// Initialize settings on startup
loadSettings().then((s) => {
  currentSettings = { ...currentSettings, ...s };
});
