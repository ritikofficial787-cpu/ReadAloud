<div align="center">
  <img src="./assets/readme/hero-banner.svg" alt="ReadAloud Accessible Page and PDF Reader Banner" width="840" />
</div>

<br />

# ReadAloud - Accessible Page and PDF Reader

A Manifest V3 Chrome extension that extracts main article content from webpages and multi-page PDF documents, reading them aloud with locally executed Piper neural AI voices and browser speech synthesis—without sending page or PDF text to external cloud servers.

<div align="center">
  <img src="./assets/readme/voices-spectrum.svg" alt="Pre-bundled Local Neural Voice Models" width="840" />
</div>

---

## Core Capabilities

| Area | Details |
| :--- | :--- |
| **Webpage Extraction** | Targets primary article nodes (`article`, `main`, `[role="main"]`, `#firstHeading`, `.mw-parser-output`) while skipping sidebars, navigation menus, TOCs, ads, infoboxes, edit tags, and footers. |
| **PDF Reader** | Uses local `pdfjs-dist` (`vendor/pdfjs/`) inside an MV3 offscreen document and dedicated viewer (`reader.html`). Reconstructs multi-column layouts, rejoins hyphenated line breaks, and detects scanned image-only PDFs that require OCR. |
| **Local AI Speech** | Runs ONNX Runtime Web (`vendor/onnx/`) + eSpeak-ng phonemization (`vendor/piper/`) on-device at 22,050 Hz PCM WAV with LRU sentence caching and seamless prefetching. |
| **Pre-Bundled Voices** | Ships offline-ready with `Deep Motivational Voice` (`en_US-joe-medium` with baritone mastering), `HFC Female (US)`, `Joe (US)`, `Priyamvada (Hindi)`, and `Pratham (Hindi)`. |
| **Downloadable Catalog** | Includes 22 curated Piper VITS voices across 9 languages (`English`, `Hindi`, `Spanish`, `French`, `German`, `Italian`, `Portuguese`, `Russian`, `Chinese`) stored locally in OPFS (`piper-models`). |
| **Synchronized UI** | Subtle sentence tinting, `140ms` animated teal word underline highlights, smooth scroll-into-view, persistent floating dark pill widget, and dark/light theme adaptation. |

---

## Local Architecture

<div align="center">
  <img src="./assets/readme/architecture-flow.svg" alt="ReadAloud MV3 Local Execution Pipeline" width="840" />
</div>

| File | Responsibility |
| :--- | :--- |
| `manifest.json` | MV3 manifest (`v2.0.0`), permissions (`activeTab`, `scripting`, `storage`, `offscreen`, `tabs`, `webRequest`), `'wasm-unsafe-eval'` CSP, and keyboard commands. |
| `background.js` | Service worker coordinating PDF header detection, tab badge state, single-tab playback exclusivity, storage bridge, and offscreen lifecycle. |
| `offscreen.js` / `offscreen.html` | Persistent audio worker running PDF.js extraction and Piper ONNX + WebAssembly phonemization/playback when the popup closes. |
| `content.js` / `content.css` | Main-article DOM extractor, word/sentence span highlighter, floating dark pill controller, and browser `speechSynthesis` integration. |
| `popup.html` / `popup.js` | Minimal extension popup (`Reader` and `Voices` tabs, transport controls, speed/pitch/volume sliders, voice filters, preview, and catalog manager). |
| `reader.html` / `reader.js` / `reader.css` | Dedicated PDF Highlighted Reader supporting local file selection, page/range navigation, text layer highlighting, and live status bar. |
| `shared/piper-engine.js` | ONNX Runtime Web setup, OPFS storage, phonemization, PCM synthesis, pitch shifting, WAV encoding, and motivational mastering. |
| `shared/pdf-extractor.js` | Page-by-page PDF loading, 12-page LRU text cache, `file://` access detection, and scanned PDF image-operator detection. |
| `shared/voices-catalog.js` | 22 open-source Piper voice definitions (`rhasspy/piper-voices`), gender inference, preview phrases, and `[Local AI]` / `[Browser]` labeling. |
| `shared/text-utils.js` | Abbreviation-safe English and Hindi (`।`) sentence splitting and PDF column reading-order reconstruction. |
| `shared/settings.js` | `chrome.storage.sync` persistence with automatic runtime messaging fallback for offscreen contexts. |

---

## Voice Engine Summary

### Pre-Bundled Local AI Voices

| Voice Label | Model ID | Language | Gender | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Deep Motivational Voice** | `en_US-joe-medium` | `en-US` | Male | Deep, expressive narration with custom ONNX scales and subtle EQ/compression mastering |
| **HFC Female (US)** | `en_US-hfc_female-medium` | `en-US` | Female | Default balanced English voice |
| **Joe (US)** | `en_US-joe-medium` | `en-US` | Male | Clean unmastered US male neural voice |
| **Priyamvada (Hindi)** | `hi_IN-priyamvada-medium` | `hi-IN` | Female | Realistic Devanagari neural Hindi narration |
| **Pratham (Hindi)** | `hi_IN-pratham-medium` | `hi-IN` | Male | Natural male neural Hindi narration |

Installed browser `window.speechSynthesis` voices are listed alongside local AI voices and tagged with `[Browser]`.

---

## Installation (Unpacked Extension)

1. Clone or download this repository locally.
2. Open Chrome and navigate to `chrome://extensions`.
3. Enable **Developer mode** in the top-right corner.
4. Click **Load unpacked** and select the `readaloud-extension` folder.
5. *(Optional for local `file://` PDFs)* Open **Details** on the ReadAloud card and enable **Allow access to file URLs**, or load PDFs directly via **Choose Local PDF** in the Highlighted Reader.

---

## Controls and Shortcuts

| Control / Action | Effect |
| :--- | :--- |
| `Ctrl+Shift+U` (`Command+Shift+U` on macOS) | Start, pause, or resume reading the active webpage or PDF |
| `Ctrl+Shift+S` (`Command+Shift+S` on macOS) | Stop playback and clear highlights |
| Floating Page Widget | Toggle play/pause, jump previous/next sentence, stop, or adjust voice/speed/pitch/volume |
| Highlighted PDF Reader | Read specific pages or custom page ranges (`Start` to `End`) with auto-advance across pages |

---

## Environment Configuration and Hidden Files

Chrome extensions run client-side and should not ship secrets or private keys inside the bundle. This repository includes:

- **`.env`**: Local configuration file for signing keys, Chrome Web Store API credentials, local test PDF paths, and optional Hugging Face mirror settings.
- **`.env.example`**: Safe template documenting supported variables without exposing real credentials.
- **`.gitignore`**: Prevents `.env`, private signing keys (`*.pem`, `*.key`, `*.p12`), packaged archives (`*.crx`, `*.zip`), local test PDFs (`*.pdf`), and temporary IDE/test folders from being committed to GitHub.

Never commit `.env`, `.pem`, `.key`, or private files to a public repository. Keep `.env` local and commit `.env.example` instead.

---

## Project Layout

```text
readaloud-extension/
|-- assets/readme/       # Local animated SVGs used by this README
|-- icons/               # Extension toolbar icons (16, 48, 128 px)
|-- models/              # Pre-bundled Piper .onnx and .onnx.json voice models
|-- shared/              # PDF extractor, Piper ONNX engine, settings, text & voice utils
|-- vendor/              # Local pdfjs-dist, onnxruntime-web, and piper-phonemize WASM
|-- background.js        # MV3 service worker
|-- content.js / .css    # Webpage main-content reader, highlights, floating widget
|-- offscreen.html / .js # Offscreen document for local AI TTS and PDF parsing
|-- popup.html / .js     # Minimal popup UI and Voice Catalog panel
|-- reader.html / .js    # Highlighted PDF viewer
|-- manifest.json        # Chrome MV3 configuration
|-- .env                 # Local private configuration (ignored by Git)
|-- .env.example         # Shareable configuration template
|-- .gitignore           # Excludes sensitive/private files from version control
`-- README.md
```

<div align="center">
  <img src="./assets/readme/footer-wave.svg" alt="Footer Wave Divider" width="840" />
</div>
