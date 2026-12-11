// shared/settings.js — Persistent user settings backed by chrome.storage.sync
// Falls back to background messaging in contexts where chrome.storage is restricted (e.g. MV3 offscreen document).

import { BUNDLED_PIPER_VOICE_ID, piperURIFromId } from "./voices-catalog.js";

export const DEFAULT_SETTINGS = {
  rate: 1.0,
  pitch: 1.0,
  volume: 1.0,
  voiceURI: piperURIFromId(BUNDLED_PIPER_VOICE_ID),
  languageFilter: "all",
  genderFilter: "all",
};

const SETTING_KEYS = Object.keys(DEFAULT_SETTINGS);

function normalizeSettings(res) {
  const data = res || {};
  return {
    rate: typeof data.rate === "number" ? data.rate : DEFAULT_SETTINGS.rate,
    pitch: typeof data.pitch === "number" ? data.pitch : DEFAULT_SETTINGS.pitch,
    volume: typeof data.volume === "number" ? data.volume : DEFAULT_SETTINGS.volume,
    voiceURI: data.voiceURI || DEFAULT_SETTINGS.voiceURI,
    languageFilter: data.languageFilter || DEFAULT_SETTINGS.languageFilter,
    genderFilter: data.genderFilter || DEFAULT_SETTINGS.genderFilter,
  };
}

export function loadSettings() {
  if (typeof chrome !== "undefined" && chrome.storage?.sync) {
    return new Promise((resolve) => {
      chrome.storage.sync.get(SETTING_KEYS, (res) => {
        resolve(normalizeSettings(res));
      });
    });
  }

  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ action: "getSettings" }, (resp) => {
      if (chrome.runtime.lastError || !resp) {
        resolve({ ...DEFAULT_SETTINGS });
      } else {
        resolve(normalizeSettings(resp));
      }
    });
  });
}

export function saveSettings(partial) {
  if (typeof chrome !== "undefined" && chrome.storage?.sync) {
    return new Promise((resolve) => {
      chrome.storage.sync.set(partial, () => resolve());
    });
  }

  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ action: "saveSettings", settings: partial }, () => {
      void chrome.runtime.lastError;
      resolve();
    });
  });
}
