// popup.js — Extension popup controller for Website reading, PDF reading, and Voice Settings.

import { loadSettings, saveSettings } from "./shared/settings.js";
import {
  formatVoiceOptionLabel,
  formatBytes,
  getLanguageDisplayName,
  normalizeLangFamily,
} from "./shared/voices-catalog.js";

const ICON_PLAY = `<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>`;
const ICON_PAUSE = `<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>`;

// Header & Tabs
const headerSubtitle = document.getElementById("headerSubtitle");
const modeBadge = document.getElementById("modeBadge");
const tabReaderBtn = document.getElementById("tabReaderBtn");
const tabVoicesBtn = document.getElementById("tabVoicesBtn");
const readerPanel = document.getElementById("readerPanel");
const voicesPanel = document.getElementById("voicesPanel");

// Reader UI
const pdfSection = document.getElementById("pdfSection");
const pdfTitleLabel = document.getElementById("pdfTitleLabel");
const pdfPrevPageBtn = document.getElementById("pdfPrevPageBtn");
const pdfNextPageBtn = document.getElementById("pdfNextPageBtn");
const pdfPageInput = document.getElementById("pdfPageInput");
const pdfTotalPages = document.getElementById("pdfTotalPages");
const pdfRangeStart = document.getElementById("pdfRangeStart");
const pdfRangeEnd = document.getElementById("pdfRangeEnd");
const pdfThisPageBtn = document.getElementById("pdfThisPageBtn");
const pdfAllPagesBtn = document.getElementById("pdfAllPagesBtn");
const alertBox = document.getElementById("alertBox");
const sentencePreview = document.getElementById("sentencePreview");
const playerControlsWrap = document.getElementById("playerControlsWrap");
const prevSentenceBtn = document.getElementById("prevSentenceBtn");
const playPauseBtn = document.getElementById("playPauseBtn");
const stopBtn = document.getElementById("stopBtn");
const nextSentenceBtn = document.getElementById("nextSentenceBtn");
const statusLabel = document.getElementById("statusLabel");
const progressFill = document.getElementById("progressFill");
const quickVoiceSelect = document.getElementById("quickVoiceSelect");
const quickVoiceTypeTag = document.getElementById("quickVoiceTypeTag");
const quickVoiceDesc = document.getElementById("quickVoiceDesc");
const quickRateRange = document.getElementById("quickRateRange");
const quickRateValue = document.getElementById("quickRateValue");
const pdfExtraActions = document.getElementById("pdfExtraActions");
const openHighlightedPdfBtn = document.getElementById("openHighlightedPdfBtn");
const restrictedActions = document.getElementById("restrictedActions");
const openLocalPdfBtn = document.getElementById("openLocalPdfBtn");
const webHint = document.getElementById("webHint");

// Voice Settings UI
const langFilterSelect = document.getElementById("langFilterSelect");
const genderFilterSelect = document.getElementById("genderFilterSelect");
const settingsVoiceSelect = document.getElementById("settingsVoiceSelect");
const previewVoiceBtn = document.getElementById("previewVoiceBtn");
const settingsVoiceBadge = document.getElementById("settingsVoiceBadge");
const settingsVoiceDesc = document.getElementById("settingsVoiceDesc");
const voiceCountNote = document.getElementById("voiceCountNote");
const settingsRateRange = document.getElementById("settingsRateRange");
const settingsRateValue = document.getElementById("settingsRateValue");
const settingsPitchRange = document.getElementById("settingsPitchRange");
const settingsPitchValue = document.getElementById("settingsPitchValue");
const settingsVolumeRange = document.getElementById("settingsVolumeRange");
const settingsVolumeValue = document.getElementById("settingsVolumeValue");
const catalogLangFilter = document.getElementById("catalogLangFilter");
const catalogList = document.getElementById("catalogList");

const uiState = {
  tab: null,
  mode: "web", // 'web' | 'pdf' | 'reader' | 'restricted'
  pdfUrl: null,
  settings: null,
  availableVoices: [],
  catalog: [],
  pdfState: null,
  webState: null,
};

function getActiveTab() {
  return new Promise((resolve) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => resolve(tabs[0]));
  });
}

function sendToTab(tabId, message) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, message, (resp) => {
      if (chrome.runtime.lastError) resolve(null);
      else resolve(resp);
    });
  });
}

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

function showAlert(msg) {
  if (!msg) {
    alertBox.hidden = true;
    alertBox.textContent = "";
  } else {
    alertBox.textContent = msg;
    alertBox.hidden = false;
  }
}

// ---------- Tabs ----------
function switchTab(name) {
  const isReader = name === "reader";
  tabReaderBtn.classList.toggle("active", isReader);
  tabVoicesBtn.classList.toggle("active", !isReader);
  readerPanel.hidden = !isReader;
  voicesPanel.hidden = isReader;
}

tabReaderBtn.addEventListener("click", () => switchTab("reader"));
tabVoicesBtn.addEventListener("click", () => switchTab("voices"));

// ---------- Voices & Settings Rendering ----------
function updateVoiceTypeBadges(voiceURI) {
  const voice = uiState.availableVoices.find((v) => v.voiceURI === voiceURI);
  if (!voice) {
    quickVoiceTypeTag.textContent = "Unavailable";
    quickVoiceTypeTag.className = "tag-pill browser";
    settingsVoiceBadge.textContent = "Unavailable";
    settingsVoiceBadge.className = "tag-pill browser";
    quickVoiceDesc.hidden = true;
    settingsVoiceDesc.hidden = true;
    return;
  }
  const text = voice.isLocalAI ? "Local AI (Neural)" : voice.engineLabel;
  quickVoiceTypeTag.textContent = text;
  quickVoiceTypeTag.className = voice.isLocalAI ? "tag-pill" : "tag-pill browser";
  settingsVoiceBadge.textContent = text;
  settingsVoiceBadge.className = voice.isLocalAI ? "tag-pill" : "tag-pill browser";
  const desc = voice.description || "";
  quickVoiceDesc.textContent = desc;
  quickVoiceDesc.hidden = !desc;
  settingsVoiceDesc.textContent = desc;
  settingsVoiceDesc.hidden = !desc;
}

function populateLanguageFilter() {
  const current = uiState.settings.languageFilter || "all";
  const families = new Map();
  for (const v of uiState.availableVoices) {
    const fam = v.langFamily || normalizeLangFamily(v.lang);
    if (!families.has(fam)) families.set(fam, getLanguageDisplayName(v.lang));
  }
  langFilterSelect.innerHTML = `<option value="all">All Languages</option>`;
  // Sort English & Hindi to the top for convenience
  const sorted = [...families.entries()].sort(([a], [b]) => {
    const prio = (x) => (x === "en" ? 0 : x === "hi" ? 1 : 2);
    return prio(a) - prio(b) || a.localeCompare(b);
  });
  for (const [fam, label] of sorted) {
    const opt = document.createElement("option");
    opt.value = fam;
    opt.textContent = label;
    if (fam === current) opt.selected = true;
    langFilterSelect.appendChild(opt);
  }
}

function getFilteredVoices() {
  const langF = langFilterSelect.value || "all";
  const genderF = genderFilterSelect.value || "all";
  return uiState.availableVoices.filter((v) => {
    if (langF !== "all" && v.langFamily !== langF) return false;
    if (genderF !== "all" && v.gender !== genderF) return false;
    return true;
  });
}

function populateVoiceSelectors() {
  const all = uiState.availableVoices;
  const preferred = uiState.settings.voiceURI;

  // Quick selector shows all actually available voices
  quickVoiceSelect.innerHTML = "";
  if (!all.length) {
    quickVoiceSelect.innerHTML = `<option value="">No voices available</option>`;
    quickVoiceSelect.disabled = true;
  } else {
    quickVoiceSelect.disabled = false;
    all.forEach((v) => {
      const opt = document.createElement("option");
      opt.value = v.voiceURI;
      opt.textContent = formatVoiceOptionLabel(v);
      if (v.voiceURI === preferred) opt.selected = true;
      quickVoiceSelect.appendChild(opt);
    });
  }

  // Settings selector applies Language + Gender filters
  const filtered = getFilteredVoices();
  settingsVoiceSelect.innerHTML = "";
  if (!filtered.length) {
    settingsVoiceSelect.innerHTML = `<option value="">No matching installed voices</option>`;
    settingsVoiceSelect.disabled = true;
    previewVoiceBtn.disabled = true;
    voiceCountNote.textContent = "0 matching";
  } else {
    settingsVoiceSelect.disabled = false;
    previewVoiceBtn.disabled = false;
    filtered.forEach((v) => {
      const opt = document.createElement("option");
      opt.value = v.voiceURI;
      opt.textContent = formatVoiceOptionLabel(v);
      if (v.voiceURI === preferred) opt.selected = true;
      settingsVoiceSelect.appendChild(opt);
    });
    voiceCountNote.textContent = `${filtered.length} available`;
  }

  updateVoiceTypeBadges(settingsVoiceSelect.value || quickVoiceSelect.value || preferred);
}

function renderCatalog() {
  const filter = catalogLangFilter.value || "all";
  const items = uiState.catalog.filter((entry) => {
    const fam = normalizeLangFamily(entry.lang);
    if (filter === "en") return fam === "en";
    if (filter === "hi") return fam === "hi";
    if (filter === "other") return fam !== "en" && fam !== "hi";
    return true;
  });

  catalogList.innerHTML = "";
  items.forEach((entry) => {
    const row = document.createElement("div");
    row.className = "catalog-item";

    const meta = document.createElement("div");
    meta.className = "catalog-item-meta";
    const title = document.createElement("div");
    title.className = "catalog-item-title";
    title.textContent = entry.name;
    const sub = document.createElement("div");
    sub.className = "catalog-item-sub";
    const genderTxt = entry.gender ? `${entry.gender[0].toUpperCase()}${entry.gender.slice(1)}` : "";
    sub.textContent = entry.description
      ? entry.description
      : `${entry.languageLabel} · ${genderTxt} · ${formatBytes(entry.sizeBytes)}`;
    meta.appendChild(title);
    meta.appendChild(sub);

    const actionBtn = document.createElement("button");
    actionBtn.type = "button";
    actionBtn.className = "btn-sm";
    if (entry.bundled) {
      actionBtn.textContent = "Bundled";
      actionBtn.disabled = true;
    } else if (entry.downloading) {
      const pct = entry.downloadProgress?.total
        ? Math.round((entry.downloadProgress.loaded / entry.downloadProgress.total) * 100)
        : 0;
      actionBtn.textContent = `${pct}%`;
      actionBtn.disabled = true;
    } else if (entry.installed) {
      actionBtn.textContent = "Remove";
      actionBtn.addEventListener("click", async () => {
        actionBtn.disabled = true;
        actionBtn.textContent = "…";
        const resp = await offscreenCall({ action: "removeLocalVoice", voiceId: entry.id });
        if (resp?.data?.inventory) {
          applyInventory(resp.data.inventory);
        } else {
          await refreshInventory();
        }
      });
    } else {
      actionBtn.className = "btn-sm primary";
      actionBtn.textContent = "Install";
      actionBtn.addEventListener("click", async () => {
        actionBtn.disabled = true;
        actionBtn.textContent = "0%";
        const resp = await offscreenCall({ action: "downloadLocalVoice", voiceId: entry.id });
        if (!resp?.ok) {
          actionBtn.disabled = false;
          actionBtn.textContent = "Retry";
        } else if (resp.data?.inventory) {
          applyInventory(resp.data.inventory);
        } else {
          await refreshInventory();
        }
      });
    }

    row.appendChild(meta);
    row.appendChild(actionBtn);
    catalogList.appendChild(row);
  });
}

function applyInventory(inventory) {
  uiState.availableVoices = inventory.available || [];
  uiState.catalog = inventory.catalog || [];
  populateLanguageFilter();
  populateVoiceSelectors();
  renderCatalog();
}

async function refreshInventory() {
  const resp = await offscreenCall({ action: "getVoiceInventory" });
  if (resp?.ok && resp.data) {
    applyInventory(resp.data);
  }
}

// ---------- State Rendering ----------
function renderPdfState(state) {
  if (!state) return;
  uiState.pdfState = state;

  pdfSection.hidden = false;
  pdfExtraActions.hidden = false;
  webHint.hidden = true;
  restrictedActions.hidden = true;

  pdfTitleLabel.textContent = state.title || "PDF Document";
  const numPages = state.numPages || 1;
  pdfTotalPages.textContent = `/ ${numPages}`;
  pdfPageInput.max = String(numPages);
  pdfPageInput.value = String(state.currentPage || 1);
  pdfRangeStart.max = String(numPages);
  pdfRangeEnd.max = String(numPages);
  pdfRangeStart.value = String(state.rangeStart || 1);
  pdfRangeEnd.value = String(state.rangeEnd || numPages);
  pdfPrevPageBtn.disabled = (state.currentPage || 1) <= 1;
  pdfNextPageBtn.disabled = (state.currentPage || 1) >= numPages;

  if (state.status === "loading") {
    playPauseBtn.classList.add("wide");
    playPauseBtn.innerHTML = `⏳ Loading…`;
    statusLabel.textContent = "Loading PDF…";
    stopBtn.disabled = true;
  } else if (state.status === "playing") {
    playPauseBtn.classList.remove("wide");
    playPauseBtn.innerHTML = ICON_PAUSE;
    statusLabel.textContent = state.isSynthesizing
      ? `Generating AI voice · Page ${state.currentPage}/${numPages}`
      : `Reading Page ${state.currentPage}/${numPages} · Sentence ${state.sentenceIndex + 1}/${state.totalSentences}`;
    stopBtn.disabled = false;
  } else if (state.status === "paused") {
    playPauseBtn.classList.remove("wide");
    playPauseBtn.innerHTML = ICON_PLAY;
    statusLabel.textContent = `Paused · Page ${state.currentPage}/${numPages} (${state.sentenceIndex + 1}/${state.totalSentences})`;
    stopBtn.disabled = false;
  } else {
    playPauseBtn.classList.add("wide");
    playPauseBtn.innerHTML = `${ICON_PLAY} <span>${state.hasResume ? "Resume PDF" : "Read PDF"}</span>`;
    if (state.hasResume) {
      statusLabel.textContent = `Stopped · Resume Page ${state.currentPage}/${numPages} (${state.sentenceIndex + 1}/${state.totalSentences})`;
    } else {
      statusLabel.textContent = numPages > 0 ? `Ready · ${numPages} page${numPages > 1 ? "s" : ""}` : "Ready";
    }
    stopBtn.disabled = true;
  }

  progressFill.style.width = `${state.pagePct || 0}%`;

  if (state.scannedWarning) {
    showAlert(state.scannedWarning);
  } else if (state.error) {
    showAlert(state.error);
    if (state.error.includes("Choose Local PDF")) {
      restrictedActions.hidden = false;
    }
  } else {
    showAlert(null);
  }

  if ((state.status === "playing" || state.status === "paused") && state.currentSentenceText) {
    sentencePreview.textContent = state.currentSentenceText;
    sentencePreview.hidden = false;
  } else {
    sentencePreview.hidden = true;
  }
}

function renderWebState(state) {
  uiState.webState = state;
  const status = state?.status || "idle";

  pdfSection.hidden = true;
  pdfExtraActions.hidden = true;
  restrictedActions.hidden = true;
  webHint.hidden = false;
  showAlert(null);

  playPauseBtn.classList.remove("wide");
  if (status === "playing") {
    playPauseBtn.innerHTML = ICON_PAUSE;
    statusLabel.textContent =
      state.totalSentences > 0
        ? `Reading · Sentence ${state.index + 1}/${state.totalSentences}`
        : "Reading…";
    stopBtn.disabled = false;
  } else if (status === "paused") {
    playPauseBtn.innerHTML = ICON_PLAY;
    statusLabel.textContent =
      state.totalSentences > 0
        ? `Paused · Sentence ${state.index + 1}/${state.totalSentences}`
        : "Paused";
    stopBtn.disabled = false;
  } else {
    playPauseBtn.innerHTML = ICON_PLAY;
    if (state?.hasResume) {
      statusLabel.textContent = `Stopped · Resume at ${state.resumeIndex + 1}/${state.resumeTotal}`;
      playPauseBtn.title = "Resume reading from where you stopped";
    } else {
      statusLabel.textContent = "Ready";
      playPauseBtn.title = "Play or Pause";
    }
    stopBtn.disabled = true;
  }

  progressFill.style.width = `${state?.progressPct || 0}%`;
  if ((status === "playing" || status === "paused") && state?.currentSentenceText) {
    sentencePreview.textContent = state.currentSentenceText;
    sentencePreview.hidden = false;
  } else {
    sentencePreview.hidden = true;
  }
}

function renderRestrictedState() {
  pdfSection.hidden = true;
  pdfExtraActions.hidden = true;
  webHint.hidden = true;
  playerControlsWrap.hidden = true;
  restrictedActions.hidden = false;
  showAlert(
    "This Chrome internal page cannot be read directly. Open any webpage or PDF tab, or choose a local PDF file below."
  );
}

// ---------- Actions & Settings Sync ----------
async function applySettingChange(partial) {
  uiState.settings = { ...uiState.settings, ...partial };
  await saveSettings(partial);

  if (partial.rate !== undefined) {
    quickRateRange.value = partial.rate;
    quickRateValue.textContent = `${partial.rate.toFixed(1)}x`;
    settingsRateRange.value = partial.rate;
    settingsRateValue.textContent = `${partial.rate.toFixed(1)}x`;
  }
  if (partial.pitch !== undefined) {
    settingsPitchRange.value = partial.pitch;
    settingsPitchValue.textContent = partial.pitch.toFixed(1);
  }
  if (partial.volume !== undefined) {
    settingsVolumeRange.value = partial.volume;
    settingsVolumeValue.textContent = `${Math.round(partial.volume * 100)}%`;
  }
  if (partial.voiceURI !== undefined) {
    quickVoiceSelect.value = partial.voiceURI;
    if ([...settingsVoiceSelect.options].some((o) => o.value === partial.voiceURI)) {
      settingsVoiceSelect.value = partial.voiceURI;
    }
    updateVoiceTypeBadges(partial.voiceURI);
  }

  // Forward live parameter updates to PDF engine and/or active web tab
  await offscreenCall({ action: "pdfUpdateVoiceParams", ...partial });
  if (uiState.mode === "web" && uiState.tab?.id) {
    if (partial.rate !== undefined) sendToTab(uiState.tab.id, { action: "setRate", rate: partial.rate });
    if (partial.pitch !== undefined) sendToTab(uiState.tab.id, { action: "setPitch", pitch: partial.pitch });
    if (partial.volume !== undefined) sendToTab(uiState.tab.id, { action: "setVolume", volume: partial.volume });
    if (partial.voiceURI !== undefined) sendToTab(uiState.tab.id, { action: "setVoice", voiceURI: partial.voiceURI });
  }
}

playPauseBtn.addEventListener("click", async () => {
  if (uiState.mode === "pdf" || uiState.mode === "reader") {
    const resp = await offscreenCall({
      action: "pdfToggleRead",
      page: parseInt(pdfPageInput.value, 10) || 1,
      rangeStart: parseInt(pdfRangeStart.value, 10) || 1,
      rangeEnd: parseInt(pdfRangeEnd.value, 10) || 1,
    });
    if (resp?.data) renderPdfState(resp.data);
  } else if (uiState.mode === "web" && uiState.tab?.id) {
    const resp = await sendToTab(uiState.tab.id, { action: "toggleRead" });
    if (resp) renderWebState(resp);
  }
});

stopBtn.addEventListener("click", async () => {
  if (uiState.mode === "pdf" || uiState.mode === "reader") {
    const resp = await offscreenCall({ action: "pdfStop" });
    if (resp?.data) renderPdfState(resp.data);
  } else if (uiState.mode === "web" && uiState.tab?.id) {
    const resp = await sendToTab(uiState.tab.id, { action: "stop" });
    if (resp) renderWebState(resp);
  }
});

prevSentenceBtn.addEventListener("click", async () => {
  if (uiState.mode === "pdf" || uiState.mode === "reader") {
    const resp = await offscreenCall({ action: "pdfPrevSentence" });
    if (resp?.data) renderPdfState(resp.data);
  } else if (uiState.mode === "web" && uiState.tab?.id) {
    const resp = await sendToTab(uiState.tab.id, { action: "prevSentence" });
    if (resp) renderWebState(resp);
  }
});

nextSentenceBtn.addEventListener("click", async () => {
  if (uiState.mode === "pdf" || uiState.mode === "reader") {
    const resp = await offscreenCall({ action: "pdfNextSentence" });
    if (resp?.data) renderPdfState(resp.data);
  } else if (uiState.mode === "web" && uiState.tab?.id) {
    const resp = await sendToTab(uiState.tab.id, { action: "nextSentence" });
    if (resp) renderWebState(resp);
  }
});

pdfPrevPageBtn.addEventListener("click", async () => {
  const resp = await offscreenCall({ action: "pdfPrevPage" });
  if (resp?.data) renderPdfState(resp.data);
});

pdfNextPageBtn.addEventListener("click", async () => {
  const resp = await offscreenCall({ action: "pdfNextPage" });
  if (resp?.data) renderPdfState(resp.data);
});

pdfPageInput.addEventListener("change", async () => {
  const page = parseInt(pdfPageInput.value, 10) || 1;
  const resp = await offscreenCall({ action: "pdfGoToPage", page });
  if (resp?.data) renderPdfState(resp.data);
});

const applyPdfRange = async () => {
  const s = parseInt(pdfRangeStart.value, 10) || 1;
  const e = parseInt(pdfRangeEnd.value, 10) || s;
  const resp = await offscreenCall({ action: "pdfSetRange", rangeStart: s, rangeEnd: e });
  if (resp?.data) renderPdfState(resp.data);
};
pdfRangeStart.addEventListener("change", applyPdfRange);
pdfRangeEnd.addEventListener("change", applyPdfRange);

pdfThisPageBtn.addEventListener("click", async () => {
  const p = parseInt(pdfPageInput.value, 10) || 1;
  const resp = await offscreenCall({ action: "pdfSetRange", rangeStart: p, rangeEnd: p });
  if (resp?.data) renderPdfState(resp.data);
});

pdfAllPagesBtn.addEventListener("click", async () => {
  const total = uiState.pdfState?.numPages || 1;
  const resp = await offscreenCall({ action: "pdfSetRange", rangeStart: 1, rangeEnd: total });
  if (resp?.data) renderPdfState(resp.data);
});

openHighlightedPdfBtn.addEventListener("click", () => {
  chrome.runtime.sendMessage({
    action: "openPdfReaderTab",
    pdfUrl: uiState.pdfUrl || uiState.pdfState?.url || "",
    page: uiState.pdfState?.currentPage || 1,
  });
});

openLocalPdfBtn.addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("reader.html") });
});

quickVoiceSelect.addEventListener("change", () => {
  applySettingChange({ voiceURI: quickVoiceSelect.value });
});
settingsVoiceSelect.addEventListener("change", () => {
  applySettingChange({ voiceURI: settingsVoiceSelect.value });
});

quickRateRange.addEventListener("input", () => {
  applySettingChange({ rate: parseFloat(quickRateRange.value) });
});
settingsRateRange.addEventListener("input", () => {
  applySettingChange({ rate: parseFloat(settingsRateRange.value) });
});
settingsPitchRange.addEventListener("input", () => {
  applySettingChange({ pitch: parseFloat(settingsPitchRange.value) });
});
settingsVolumeRange.addEventListener("input", () => {
  applySettingChange({ volume: parseFloat(settingsVolumeRange.value) });
});

langFilterSelect.addEventListener("change", async () => {
  await saveSettings({ languageFilter: langFilterSelect.value });
  uiState.settings.languageFilter = langFilterSelect.value;
  populateVoiceSelectors();
});

genderFilterSelect.addEventListener("change", async () => {
  await saveSettings({ genderFilter: genderFilterSelect.value });
  uiState.settings.genderFilter = genderFilterSelect.value;
  populateVoiceSelectors();
});

catalogLangFilter.addEventListener("change", () => renderCatalog());

previewVoiceBtn.addEventListener("click", async () => {
  const voiceURI = settingsVoiceSelect.value || quickVoiceSelect.value;
  if (!voiceURI) return;
  previewVoiceBtn.disabled = true;
  previewVoiceBtn.textContent = "Loading…";
  try {
    const resp = await offscreenCall({
      action: "previewVoice",
      voiceURI,
      rate: uiState.settings.rate,
      pitch: uiState.settings.pitch,
      volume: uiState.settings.volume,
    });
    if (!resp?.ok) {
      voiceCountNote.textContent = resp?.error || "Preview unavailable";
    }
  } finally {
    previewVoiceBtn.disabled = false;
    previewVoiceBtn.textContent = "Preview";
  }
});

// Live updates from offscreen & content scripts while popup is open
chrome.runtime.onMessage.addListener((msg) => {
  if (!msg) return;
  if (msg.action === "pdfStateUpdated" && (uiState.mode === "pdf" || uiState.mode === "reader")) {
    renderPdfState(msg.state);
  } else if (msg.action === "webStateUpdated" && uiState.mode === "web") {
    renderWebState(msg.state);
  } else if (msg.action === "voiceDownloadProgress") {
    const item = uiState.catalog.find((c) => c.id === msg.voiceId);
    if (item) {
      item.downloading = true;
      item.downloadProgress = { loaded: msg.loaded, total: msg.total };
      renderCatalog();
    }
  } else if (msg.action === "voiceDownloadComplete" || msg.action === "voiceDownloadError") {
    refreshInventory();
  }
});

// ---------- Init ----------
async function init() {
  uiState.settings = await loadSettings();

  langFilterSelect.value = uiState.settings.languageFilter || "all";
  genderFilterSelect.value = uiState.settings.genderFilter || "all";
  quickRateRange.value = uiState.settings.rate;
  quickRateValue.textContent = `${uiState.settings.rate.toFixed(1)}x`;
  settingsRateRange.value = uiState.settings.rate;
  settingsRateValue.textContent = `${uiState.settings.rate.toFixed(1)}x`;
  settingsPitchRange.value = uiState.settings.pitch;
  settingsPitchValue.textContent = uiState.settings.pitch.toFixed(1);
  settingsVolumeRange.value = uiState.settings.volume;
  settingsVolumeValue.textContent = `${Math.round(uiState.settings.volume * 100)}%`;

  await refreshInventory();

  const tab = await getActiveTab();
  uiState.tab = tab;
  if (!tab) return;

  const ctx = await new Promise((resolve) => {
    chrome.runtime.sendMessage(
      { action: "getTabContext", tabId: tab.id, tabUrl: tab.url || "" },
      (r) => resolve(r || { isPdf: false, isReader: false })
    );
  });

  if (ctx.isReader) {
    uiState.mode = "reader";
    modeBadge.textContent = "PDF Reader";
    headerSubtitle.textContent = "Highlighted PDF View";
    const resp = await offscreenCall({ action: "pdfGetState" });
    if (resp?.data) renderPdfState(resp.data);
    return;
  }

  if (ctx.isPdf) {
    uiState.mode = "pdf";
    uiState.pdfUrl = ctx.pdfUrl || tab.url;
    modeBadge.textContent = "PDF";
    headerSubtitle.textContent = "PDF Document Detected";
    const resp = await offscreenCall({
      action: "pdfLoadUrl",
      url: uiState.pdfUrl,
      tabId: tab.id,
    });
    if (resp?.data) renderPdfState(resp.data);
    return;
  }

  // Normal website check
  const webStatus = await sendToTab(tab.id, { action: "getStatus" });
  if (webStatus) {
    uiState.mode = "web";
    modeBadge.textContent = "Webpage";
    headerSubtitle.textContent = tab.title || "Reads this page out loud";
    renderWebState(webStatus);
  } else {
    uiState.mode = "restricted";
    modeBadge.textContent = "Tools";
    headerSubtitle.textContent = "Extension page";
    renderRestrictedState();
  }
}

init();
