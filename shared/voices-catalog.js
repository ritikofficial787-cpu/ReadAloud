// shared/voices-catalog.js — Verified free & open-source Piper neural voice catalog
// and browser voice metadata helpers.

export const HF_PIPER_BASE = "https://huggingface.co/rhasspy/piper-voices/resolve/main";

export const BUNDLED_PIPER_VOICE_ID = "en_US-hfc_female-medium";
export const BUNDLED_HINDI_VOICE_ID = "hi_IN-priyamvada-medium";
export const DEEP_MOTIVATIONAL_VOICE_ID = "deep_motivational";

export function getBundledPiperVoiceIds() {
  return PIPER_CATALOG.filter((v) => v.bundled).map((v) => v.id);
}

export function hasDevanagariText(text) {
  return /[\u0900-\u097F]/.test(String(text || ""));
}

/**
 * Curated open-source Piper VITS neural voice models verified against rhasspy/piper-voices.
 * Only voices that are bundled or downloaded to local OPFS are marked as installed/available
 * in the active voice selector.
 */
export const PIPER_CATALOG = [
  {
    id: "deep_motivational",
    modelId: "en_US-joe-medium",
    name: "Deep Motivational Voice",
    description: "Deep, powerful and expressive AI narration.",
    lang: "en-US",
    languageLabel: "English (US)",
    gender: "male",
    quality: "medium",
    sizeBytes: 63221984,
    onnxPath: "en/en_US/joe/medium/en_US-joe-medium.onnx",
    bundled: true,
    inferenceOverrides: {
      noiseScale: 0.58,
      lengthScale: 0.96,
      noiseW: 0.45,
    },
    masteringPreset: "motivational",
  },
  {
    id: "en_US-hfc_female-medium",
    name: "HFC Female (US)",
    lang: "en-US",
    languageLabel: "English (US)",
    gender: "female",
    quality: "medium",
    sizeBytes: 63221984,
    onnxPath: "en/en_US/hfc_female/medium/en_US-hfc_female-medium.onnx",
    bundled: true,
  },
  {
    id: "en_US-hfc_male-medium",
    name: "HFC Male (US)",
    lang: "en-US",
    languageLabel: "English (US)",
    gender: "male",
    quality: "medium",
    sizeBytes: 63221984,
    onnxPath: "en/en_US/hfc_male/medium/en_US-hfc_male-medium.onnx",
    bundled: false,
  },
  {
    id: "en_US-lessac-medium",
    name: "Lessac (US)",
    lang: "en-US",
    languageLabel: "English (US)",
    gender: "female",
    quality: "medium",
    sizeBytes: 63201294,
    onnxPath: "en/en_US/lessac/medium/en_US-lessac-medium.onnx",
    bundled: false,
  },
  {
    id: "en_US-amy-medium",
    name: "Amy (US)",
    lang: "en-US",
    languageLabel: "English (US)",
    gender: "female",
    quality: "medium",
    sizeBytes: 63221984,
    onnxPath: "en/en_US/amy/medium/en_US-amy-medium.onnx",
    bundled: false,
  },
  {
    id: "en_US-kristin-medium",
    name: "Kristin (US)",
    lang: "en-US",
    languageLabel: "English (US)",
    gender: "female",
    quality: "medium",
    sizeBytes: 63531379,
    onnxPath: "en/en_US/kristin/medium/en_US-kristin-medium.onnx",
    bundled: false,
  },
  {
    id: "en_US-ryan-medium",
    name: "Ryan (US)",
    lang: "en-US",
    languageLabel: "English (US)",
    gender: "male",
    quality: "medium",
    sizeBytes: 63221984,
    onnxPath: "en/en_US/ryan/medium/en_US-ryan-medium.onnx",
    bundled: false,
  },
  {
    id: "en_US-joe-medium",
    name: "Joe (US)",
    lang: "en-US",
    languageLabel: "English (US)",
    gender: "male",
    quality: "medium",
    sizeBytes: 63221984,
    onnxPath: "en/en_US/joe/medium/en_US-joe-medium.onnx",
    bundled: true,
  },
  {
    id: "en_US-bryce-medium",
    name: "Bryce (US)",
    lang: "en-US",
    languageLabel: "English (US)",
    gender: "male",
    quality: "medium",
    sizeBytes: 63531379,
    onnxPath: "en/en_US/bryce/medium/en_US-bryce-medium.onnx",
    bundled: false,
  },
  {
    id: "en_GB-alba-medium",
    name: "Alba (UK)",
    lang: "en-GB",
    languageLabel: "English (UK)",
    gender: "female",
    quality: "medium",
    sizeBytes: 63221984,
    onnxPath: "en/en_GB/alba/medium/en_GB-alba-medium.onnx",
    bundled: false,
  },
  {
    id: "en_GB-jenny_dioco-medium",
    name: "Jenny (UK)",
    lang: "en-GB",
    languageLabel: "English (UK)",
    gender: "female",
    quality: "medium",
    sizeBytes: 63221984,
    onnxPath: "en/en_GB/jenny_dioco/medium/en_GB-jenny_dioco-medium.onnx",
    bundled: false,
  },
  {
    id: "en_GB-alan-medium",
    name: "Alan (UK)",
    lang: "en-GB",
    languageLabel: "English (UK)",
    gender: "male",
    quality: "medium",
    sizeBytes: 63221984,
    onnxPath: "en/en_GB/alan/medium/en_GB-alan-medium.onnx",
    bundled: false,
  },
  {
    id: "hi_IN-priyamvada-medium",
    name: "Priyamvada (Hindi)",
    lang: "hi-IN",
    languageLabel: "Hindi (India)",
    gender: "female",
    quality: "medium",
    sizeBytes: 63516050,
    onnxPath: "hi/hi_IN/priyamvada/medium/hi_IN-priyamvada-medium.onnx",
    bundled: true,
  },
  {
    id: "hi_IN-pratham-medium",
    name: "Pratham (Hindi)",
    lang: "hi-IN",
    languageLabel: "Hindi (India)",
    gender: "male",
    quality: "medium",
    sizeBytes: 63516050,
    onnxPath: "hi/hi_IN/pratham/medium/hi_IN-pratham-medium.onnx",
    bundled: true,
  },
  {
    id: "hi_IN-rohan-medium",
    name: "Rohan (Hindi)",
    lang: "hi-IN",
    languageLabel: "Hindi (India)",
    gender: "male",
    quality: "medium",
    sizeBytes: 63221984,
    onnxPath: "hi/hi_IN/rohan/medium/hi_IN-rohan-medium.onnx",
    bundled: false,
  },
  {
    id: "es_ES-davefx-medium",
    name: "DaveFX (Spanish)",
    lang: "es-ES",
    languageLabel: "Spanish (Spain)",
    gender: "male",
    quality: "medium",
    sizeBytes: 63221984,
    onnxPath: "es/es_ES/davefx/medium/es_ES-davefx-medium.onnx",
    bundled: false,
  },
  {
    id: "fr_FR-siwis-medium",
    name: "Siwis (French)",
    lang: "fr-FR",
    languageLabel: "French (France)",
    gender: "female",
    quality: "medium",
    sizeBytes: 63221984,
    onnxPath: "fr/fr_FR/siwis/medium/fr_FR-siwis-medium.onnx",
    bundled: false,
  },
  {
    id: "de_DE-thorsten-medium",
    name: "Thorsten (German)",
    lang: "de-DE",
    languageLabel: "German (Germany)",
    gender: "male",
    quality: "medium",
    sizeBytes: 63221984,
    onnxPath: "de/de_DE/thorsten/medium/de_DE-thorsten-medium.onnx",
    bundled: false,
  },
  {
    id: "it_IT-paola-medium",
    name: "Paola (Italian)",
    lang: "it-IT",
    languageLabel: "Italian (Italy)",
    gender: "female",
    quality: "medium",
    sizeBytes: 63221984,
    onnxPath: "it/it_IT/paola/medium/it_IT-paola-medium.onnx",
    bundled: false,
  },
  {
    id: "pt_BR-faber-medium",
    name: "Faber (Portuguese)",
    lang: "pt-BR",
    languageLabel: "Portuguese (Brazil)",
    gender: "male",
    quality: "medium",
    sizeBytes: 63221984,
    onnxPath: "pt/pt_BR/faber/medium/pt_BR-faber-medium.onnx",
    bundled: false,
  },
  {
    id: "ru_RU-irina-medium",
    name: "Irina (Russian)",
    lang: "ru-RU",
    languageLabel: "Russian (Russia)",
    gender: "female",
    quality: "medium",
    sizeBytes: 63221984,
    onnxPath: "ru/ru_RU/irina/medium/ru_RU-irina-medium.onnx",
    bundled: false,
  },
  {
    id: "zh_CN-huayan-medium",
    name: "Huayan (Chinese)",
    lang: "zh-CN",
    languageLabel: "Chinese (Mandarin)",
    gender: "female",
    quality: "medium",
    sizeBytes: 63201294,
    onnxPath: "zh/zh_CN/huayan/medium/zh_CN-huayan-medium.onnx",
    bundled: false,
  },
];

export function isPiperVoiceURI(voiceURI) {
  return typeof voiceURI === "string" && voiceURI.startsWith("piper:");
}

export function piperIdFromURI(voiceURI) {
  return isPiperVoiceURI(voiceURI) ? voiceURI.slice("piper:".length) : null;
}

export function piperURIFromId(id) {
  return `piper:${id}`;
}

export function getPiperEntry(id) {
  return PIPER_CATALOG.find((v) => v.id === id) || null;
}

export function normalizeLangFamily(lang) {
  if (!lang || typeof lang !== "string") return "other";
  return lang.replace("_", "-").split("-")[0].toLowerCase() || "other";
}

const LANG_NAMES = {
  en: "English",
  hi: "Hindi",
  es: "Spanish",
  fr: "French",
  de: "German",
  it: "Italian",
  pt: "Portuguese",
  ru: "Russian",
  zh: "Chinese",
  ja: "Japanese",
  ko: "Korean",
  nl: "Dutch",
  pl: "Polish",
  id: "Indonesian",
  ar: "Arabic",
};

export function getLanguageDisplayName(lang) {
  const family = normalizeLangFamily(lang);
  return LANG_NAMES[family] || (lang ? lang.toUpperCase() : "Other");
}

const FEMALE_NAME_RE =
  /\b(female|zira|hazel|susan|heera|kalpana|samantha|victoria|karen|tessa|fiona|serena|sara|aria|jenny|libby|sonia|natasha|neerja|swara|moira|veena|lekha|priyamvada|amy|kristin|alba|siwis|paola|irina|huayan)\b/i;
const MALE_NAME_RE =
  /\b(male|david|mark|george|daniel|ravi|hemant|prabhat|madhur|alex|fred|rishi|guy|ryan|liam|eric|joe|bryce|alan|pratham|rohan|thorsten|faber|davefx)\b/i;

export function inferBrowserVoiceGender(voice) {
  const name = voice?.name || "";
  if (FEMALE_NAME_RE.test(name)) return "female";
  if (MALE_NAME_RE.test(name)) return "male";
  return "unknown";
}

export function toPiperAvailableVoice(entry) {
  return {
    voiceURI: piperURIFromId(entry.id),
    id: entry.id,
    name: entry.name,
    description: entry.description || "",
    lang: entry.lang,
    langFamily: normalizeLangFamily(entry.lang),
    languageLabel: entry.languageLabel,
    gender: entry.gender,
    engine: "piper",
    engineLabel: "Local AI Voice",
    isLocalAI: true,
    localService: true,
    bundled: Boolean(entry.bundled),
  };
}

export function toBrowserAvailableVoice(v) {
  const lang = v.lang || "";
  return {
    voiceURI: v.voiceURI,
    id: v.voiceURI,
    name: v.name,
    lang,
    langFamily: normalizeLangFamily(lang),
    languageLabel: `${getLanguageDisplayName(lang)}${lang ? ` (${lang})` : ""}`,
    gender: inferBrowserVoiceGender(v),
    engine: "browser",
    engineLabel: v.localService ? "Browser Voice (Local)" : "Browser Voice",
    isLocalAI: false,
    localService: Boolean(v.localService),
    bundled: false,
  };
}

export function formatVoiceOptionLabel(v) {
  const badge = v.isLocalAI ? "[Local AI]" : "[Browser]";
  const genderTag =
    v.gender && v.gender !== "unknown"
      ? ` · ${v.gender[0].toUpperCase()}${v.gender.slice(1)}`
      : "";
  return `${badge} ${v.name} (${v.lang}${genderTag})`;
}

const PREVIEW_SAMPLES = {
  en: "Hello! This is a preview of how I read articles and PDF documents aloud.",
  hi: "नमस्ते! यह मेरी आवाज़ का पूर्वावलोकन है। मैं लेख और पीडीएफ दस्तावेज़ पढ़कर सुनाने के लिए तैयार हूँ।",
  es: "Hola, esta es una vista previa de cómo leo artículos y documentos PDF en voz alta.",
  fr: "Bonjour, ceci est un aperçu de la façon dont je lis des articles et des documents PDF à haute voix.",
  de: "Hallo, dies ist eine Vorschau darauf, wie ich Artikel und PDF-Dokumente vorlese.",
  it: "Ciao, questa è un'anteprima di come leggo ad alta voce articoli e documenti PDF.",
  pt: "Olá, esta é uma prévia de como leio artigos e documentos PDF em voz alta.",
  ru: "Здравствуйте! Это предварительный просмотр того, как я читаю статьи и PDF-документы вслух.",
  zh: "你好！这是我朗读文章和 PDF 文档的声音预览。",
};

const MOTIVATIONAL_PREVIEW_TEXT =
  "Your limits are not your limits. Keep pushing forward. Stay disciplined. Never give up.";

export function getPreviewText(lang, voiceId = "") {
  if (
    voiceId === DEEP_MOTIVATIONAL_VOICE_ID ||
    voiceId === piperURIFromId(DEEP_MOTIVATIONAL_VOICE_ID)
  ) {
    return MOTIVATIONAL_PREVIEW_TEXT;
  }
  return PREVIEW_SAMPLES[normalizeLangFamily(lang)] || PREVIEW_SAMPLES.en;
}

export function formatBytes(bytes) {
  if (!bytes) return "";
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
