// shared/pdf-extractor.js — Local PDF.js page-by-page extraction and scanned-PDF detection.

import * as pdfjsLib from "../vendor/pdfjs/pdf.min.mjs";
import { reconstructPdfPageText } from "./text-utils.js";

let workerConfigured = false;
function ensurePdfWorker() {
  if (workerConfigured) return;
  pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL(
    "vendor/pdfjs/pdf.worker.min.mjs"
  );
  workerConfigured = true;
}

const IMAGE_OPS = new Set([
  pdfjsLib.OPS.paintImageXObject,
  pdfjsLib.OPS.paintInlineImageXObject,
  pdfjsLib.OPS.paintImageMaskXObject,
  pdfjsLib.OPS.paintImageXObjectRepeat,
]);

export function createPdfSession() {
  ensurePdfWorker();

  let pdfDoc = null;
  let sourceUrl = null;
  let title = "";
  const pageCache = new Map();

  async function openFromUrl(url) {
    close();
    sourceUrl = url;
    title = filenameFromUrl(url);

    let data;
    try {
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} while loading PDF`);
      }
      data = await res.arrayBuffer();
    } catch (err) {
      if (url.startsWith("file://")) {
        const allowed = await checkFileSchemeAccess();
        if (!allowed) {
          const e = new Error(
            "Chrome blocks local file access by default. Enable 'Allow access to file URLs' for ReadAloud in chrome://extensions, or open the file via 'Choose Local PDF'."
          );
          e.code = "FILE_ACCESS_DENIED";
          throw e;
        }
      }
      throw err;
    }

    return openFromBuffer(data, url);
  }

  async function openFromBuffer(buffer, label = "Local PDF") {
    close();
    sourceUrl = label;
    title = filenameFromUrl(label);

    const loadingTask = pdfjsLib.getDocument({
      data: buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer),
      cMapUrl: chrome.runtime.getURL("vendor/pdfjs/cmaps/"),
      cMapPacked: true,
      standardFontDataUrl: chrome.runtime.getURL("vendor/pdfjs/standard_fonts/"),
      wasmUrl: chrome.runtime.getURL("vendor/pdfjs/wasm/"),
    });

    pdfDoc = await loadingTask.promise;
    const meta = await pdfDoc.getMetadata().catch(() => null);
    if (meta?.info?.Title && String(meta.info.Title).trim()) {
      title = String(meta.info.Title).trim();
    }
    return {
      numPages: pdfDoc.numPages,
      title,
      url: sourceUrl,
    };
  }

  async function extractPage(pageNum) {
    if (!pdfDoc) throw new Error("No PDF document is open.");
    const clamped = Math.max(1, Math.min(pdfDoc.numPages, pageNum));
    if (pageCache.has(clamped)) return pageCache.get(clamped);

    const page = await pdfDoc.getPage(clamped);
    const viewport = page.getViewport({ scale: 1 });
    const textContent = await page.getTextContent({ includeMarkedContent: false });
    const parsed = reconstructPdfPageText(textContent, viewport.width);

    let hasImages = false;
    if (parsed.nonWhitespaceChars < 12) {
      try {
        const opList = await page.getOperatorList();
        hasImages = opList.fnArray.some((fn) => IMAGE_OPS.has(fn));
      } catch {
        hasImages = false;
      }
    }

    const isScanned = parsed.nonWhitespaceChars < 12 && hasImages;
    const isEmpty = parsed.nonWhitespaceChars === 0 && !hasImages;

    const result = {
      pageNum: clamped,
      numPages: pdfDoc.numPages,
      text: parsed.text,
      paragraphs: parsed.paragraphs,
      sentences: parsed.sentences,
      nonWhitespaceChars: parsed.nonWhitespaceChars,
      hasImages,
      isScanned,
      isEmpty,
    };

    if (pageCache.size >= 12) {
      const oldest = pageCache.keys().next().value;
      pageCache.delete(oldest);
    }
    pageCache.set(clamped, result);
    page.cleanup();
    return result;
  }

  function getDoc() {
    return pdfDoc;
  }

  function getNumPages() {
    return pdfDoc ? pdfDoc.numPages : 0;
  }

  function getInfo() {
    return {
      numPages: getNumPages(),
      title,
      url: sourceUrl,
    };
  }

  function close() {
    pageCache.clear();
    if (pdfDoc) {
      const doc = pdfDoc;
      pdfDoc = null;
      try {
        if (typeof doc.destroy === "function") {
          Promise.resolve(doc.destroy()).catch(() => {});
        } else if (typeof doc.loadingTask?.destroy === "function") {
          Promise.resolve(doc.loadingTask.destroy()).catch(() => {});
        } else {
          doc.cleanup?.();
        }
      } catch {}
    }
    sourceUrl = null;
    title = "";
  }

  return {
    openFromUrl,
    openFromBuffer,
    extractPage,
    getDoc,
    getNumPages,
    getInfo,
    close,
  };
}

function checkFileSchemeAccess() {
  if (typeof chrome !== "undefined" && chrome.extension?.isAllowedFileSchemeAccess) {
    return new Promise((resolve) => chrome.extension.isAllowedFileSchemeAccess(resolve));
  }
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ action: "isAllowedFileAccess" }, (resp) => {
      resolve(Boolean(!chrome.runtime.lastError && resp?.allowed));
    });
  });
}

function filenameFromUrl(url) {
  if (!url) return "PDF Document";
  try {
    const clean = url.split("#")[0].split("?")[0];
    const part = decodeURIComponent(clean.split("/").pop() || "");
    return part || "PDF Document";
  } catch {
    return "PDF Document";
  }
}

export { pdfjsLib };
