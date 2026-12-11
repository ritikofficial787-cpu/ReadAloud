// background.js — Manifest V3 service worker
// Coordinates PDF detection, Offscreen Document lifecycle (PDF.js + Piper AI TTS),
// single-active playback across tabs, and keyboard shortcuts.

const pdfTabs = new Map(); // tabId -> url (detected via Content-Type: application/pdf or .pdf URL)
let activeWebTabId = null;
let offscreenCreating = null;

function isPdfUrl(url) {
  if (!url || typeof url !== "string") return false;
  if (url.startsWith(chrome.runtime.getURL("reader.html"))) return false;
  const clean = url.split("#")[0].split("?")[0].toLowerCase();
  if (clean.endsWith(".pdf")) return true;
  if (/^https?:\/\/arxiv\.org\/pdf\//i.test(url)) return true;
  return false;
}

function isReaderPageUrl(url) {
  return typeof url === "string" && url.startsWith(chrome.runtime.getURL("reader.html"));
}

function isTabPdf(tab) {
  if (!tab || !tab.id) return false;
  if (pdfTabs.has(tab.id)) return true;
  return isPdfUrl(tab.url);
}

function updateBadgeForTab(tabId, url) {
  if (!tabId || tabId < 0) return;
  const isPdf = pdfTabs.has(tabId) || isPdfUrl(url);
  chrome.action
    .setBadgeText({ tabId, text: isPdf ? "PDF" : "" })
    .catch(() => {});
  if (isPdf) {
    chrome.action
      .setBadgeBackgroundColor({ tabId, color: "#0d9488" })
      .catch(() => {});
  }
}

// Detect PDFs served without a .pdf extension via response Content-Type header
chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId < 0) return;
    const headers = details.responseHeaders || [];
    const ct = headers.find((h) => h.name && h.name.toLowerCase() === "content-type");
    const val = (ct?.value || "").toLowerCase();
    if (val.includes("application/pdf")) {
      pdfTabs.set(details.tabId, details.url);
      updateBadgeForTab(details.tabId, details.url);
    } else if (val.includes("text/html")) {
      pdfTabs.delete(details.tabId);
      updateBadgeForTab(details.tabId, details.url);
    }
  },
  { urls: ["<all_urls>"], types: ["main_frame"] },
  ["responseHeaders"]
);

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url) {
    if (!isPdfUrl(changeInfo.url) && pdfTabs.get(tabId) !== changeInfo.url) {
      pdfTabs.delete(tabId);
    }
    if (activeWebTabId === tabId) {
      sendToOffscreen({ action: "webStop" }).catch(() => {});
      activeWebTabId = null;
    }
  }
  if (changeInfo.status === "complete" || changeInfo.url) {
    updateBadgeForTab(tabId, tab?.url || changeInfo.url);
  }
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  chrome.tabs.get(tabId, (tab) => {
    if (chrome.runtime.lastError || !tab) return;
    updateBadgeForTab(tabId, tab.url);
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  pdfTabs.delete(tabId);
  if (activeWebTabId === tabId) {
    sendToOffscreen({ action: "webStop" }).catch(() => {});
    activeWebTabId = null;
  }
});

async function ensureOffscreen() {
  if (typeof chrome.runtime.getContexts === "function") {
    const existing = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
    });
    if (existing.length > 0) return;
  }

  if (offscreenCreating) {
    await offscreenCreating;
    return;
  }

  offscreenCreating = chrome.offscreen
    .createDocument({
      url: "offscreen.html",
      reasons: ["AUDIO_PLAYBACK"],
      justification:
        "Run local PDF.js extraction, local Piper neural TTS inference, and audio playback across popup closes.",
    })
    .catch((err) => {
      // Ignore error if already exists
      if (!String(err?.message || "").includes("Only a single offscreen")) {
        throw err;
      }
    })
    .finally(() => {
      offscreenCreating = null;
    });

  await offscreenCreating;
}

async function sendToOffscreen(payload) {
  await ensureOffscreen();
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ ...payload, _target: "offscreen" }, (resp) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
      } else {
        resolve(resp || { ok: false, error: "No response from audio engine" });
      }
    });
  });
}

async function stopActiveWebTab(exceptTabId = null) {
  if (activeWebTabId !== null && activeWebTabId !== exceptTabId) {
    chrome.tabs.sendMessage(activeWebTabId, { action: "stop" }).catch(() => {});
    activeWebTabId = null;
  }
}

// Keyboard shortcuts
chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) return;

  if (isTabPdf(tab)) {
    const pdfUrl = pdfTabs.get(tab.id) || tab.url;
    if (command === "toggle-read") {
      await stopActiveWebTab();
      const stateResp = await sendToOffscreen({ action: "pdfGetState" });
      if (!stateResp?.data?.url || stateResp.data.url !== pdfUrl) {
        await sendToOffscreen({ action: "pdfLoadUrl", url: pdfUrl, tabId: tab.id });
      }
      await sendToOffscreen({ action: "pdfToggleRead" });
    } else if (command === "stop-read") {
      await sendToOffscreen({ action: "pdfStop" });
    }
    return;
  }

  if (command === "toggle-read") {
    chrome.tabs.sendMessage(tab.id, { action: "toggleRead" }).catch(() => {});
  } else if (command === "stop-read") {
    chrome.tabs.sendMessage(tab.id, { action: "stop" }).catch(() => {});
  }
});

// Unified message hub between popup, reader.html, content.js, and offscreen.js
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg._target === "offscreen") return false;

  if (msg._toOffscreen) {
    const payload = { ...msg };
    delete payload._toOffscreen;
    if (sender?.tab?.id && payload.tabId === undefined) {
      payload.tabId = sender.tab.id;
    }
    if (payload.action === "webSpeak" && sender?.tab?.id) {
      stopActiveWebTab(sender.tab.id);
      activeWebTabId = sender.tab.id;
    }
    sendToOffscreen(payload).then(sendResponse);
    return true;
  }

  switch (msg.action) {
    case "getSettings": {
      const keys = ["rate", "pitch", "volume", "voiceURI", "languageFilter", "genderFilter"];
      chrome.storage.sync.get(keys, (res) => {
        sendResponse(res || {});
      });
      return true;
    }

    case "saveSettings": {
      chrome.storage.sync.set(msg.settings || {}, () => {
        sendResponse({ ok: true });
      });
      return true;
    }

    case "getPdfResumePositions": {
      chrome.storage.local.get(["readaloudPdfResume"], (res) => {
        sendResponse(res?.readaloudPdfResume || {});
      });
      return true;
    }

    case "savePdfResumePositions": {
      chrome.storage.local.set({ readaloudPdfResume: msg.positions || {} }, () => {
        sendResponse({ ok: true });
      });
      return true;
    }

    case "isAllowedFileAccess": {
      chrome.extension.isAllowedFileSchemeAccess((allowed) => {
        sendResponse({ allowed: Boolean(allowed) });
      });
      return true;
    }

    case "getTabContext": {
      const tabId = msg.tabId;
      const tabUrl = msg.tabUrl || "";
      const isPdf = pdfTabs.has(tabId) || isPdfUrl(tabUrl);
      const isReader = isReaderPageUrl(tabUrl);
      sendResponse({
        isPdf,
        isReader,
        pdfUrl: isPdf ? pdfTabs.get(tabId) || tabUrl : null,
      });
      return false;
    }

    case "webPlaybackStarting": {
      const tabId = sender?.tab?.id ?? msg.tabId ?? null;
      stopActiveWebTab(tabId);
      activeWebTabId = tabId;
      // Stop any active PDF reading so audio never overlaps
      sendToOffscreen({ action: "pdfStop" }).catch(() => {});
      sendResponse({ ok: true });
      return false;
    }

    case "webPlaybackStopped": {
      if (sender?.tab?.id && activeWebTabId === sender.tab.id) {
        activeWebTabId = null;
      }
      sendToOffscreen({ action: "webStop", sessionId: msg.sessionId }).catch(() => {});
      sendResponse({ ok: true });
      return false;
    }

    case "stopAllWebTabs": {
      stopActiveWebTab();
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        if (tabs[0]?.id) {
          chrome.tabs.sendMessage(tabs[0].id, { action: "stop" }).catch(() => {});
        }
      });
      sendResponse({ ok: true });
      return false;
    }

    case "forwardToTab": {
      if (msg.tabId) {
        chrome.tabs.sendMessage(msg.tabId, msg.payload).catch(() => {});
      }
      sendResponse({ ok: true });
      return false;
    }

    case "openPdfReaderTab": {
      const readerUrl = chrome.runtime.getURL(
        `reader.html?url=${encodeURIComponent(msg.pdfUrl || "")}&page=${msg.page || 1}`
      );
      chrome.tabs.create({ url: readerUrl }, (created) => {
        sendResponse({ ok: true, tabId: created?.id });
      });
      return true;
    }
  }

  return false;
});

// Make sure a freshly-installed extension works on tabs that were already
// open before install (content scripts only auto-inject on new loads).
chrome.runtime.onInstalled.addListener(() => {
  chrome.tabs.query({ url: ["http://*/*", "https://*/*"] }, (tabs) => {
    for (const tab of tabs) {
      if (!tab.id) continue;
      updateBadgeForTab(tab.id, tab.url);
      if (isTabPdf(tab)) continue;
      chrome.scripting
        .executeScript({ target: { tabId: tab.id }, files: ["content.js"] })
        .catch(() => {});
      chrome.scripting
        .insertCSS({ target: { tabId: tab.id }, files: ["content.css"] })
        .catch(() => {});
    }
  });
});
