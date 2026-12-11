// shared/piper-engine.js — Local ONNX Runtime Web + eSpeak-ng WASM Piper TTS engine.
// Runs inside the extension Offscreen Document with 100% local inference (no user text sent externally).

import * as ort from "../vendor/onnx/ort.wasm.min.mjs";
import {
  HF_PIPER_BASE,
  getBundledPiperVoiceIds,
  getPiperEntry,
} from "./voices-catalog.js";

const OPFS_DIR = "piper-models";

let ortConfigured = false;
let activeModelId = null;
let activeSession = null;
let activeConfig = null;
let loadingVoicePromise = null;

function ensureOrtConfigured() {
  if (ortConfigured) return;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = chrome.runtime.getURL("vendor/onnx/");
  ortConfigured = true;
}

async function getOpfsDir(create = false) {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(OPFS_DIR, { create });
}

export async function listInstalledOpfsVoiceIds() {
  try {
    const dir = await getOpfsDir(true);
    const ids = new Set();
    const hasConfig = new Set();
    for await (const name of dir.keys()) {
      if (name.endsWith(".onnx.json")) {
        hasConfig.add(name.slice(0, -".onnx.json".length));
      } else if (name.endsWith(".onnx")) {
        ids.add(name.slice(0, -".onnx".length));
      }
    }
    const opfsModels = new Set([...ids].filter((id) => hasConfig.has(id)));
    return [...opfsModels].filter((id) => getPiperEntry(id));
  } catch {
    return [];
  }
}

export async function getAvailableLocalVoiceIds() {
  const opfsIds = await listInstalledOpfsVoiceIds();
  const bundledIds = getBundledPiperVoiceIds();
  return Array.from(new Set([...bundledIds, ...opfsIds]));
}

export async function isLocalVoiceInstalled(voiceId) {
  const entry = getPiperEntry(voiceId);
  if (!entry) return false;
  if (entry.bundled) return true;
  const modelId = entry.modelId || entry.id;
  if (getPiperEntry(modelId)?.bundled) return true;
  const ids = await listInstalledOpfsVoiceIds();
  return ids.includes(modelId);
}

export async function downloadLocalVoice(voiceId, onProgress) {
  const entry = getPiperEntry(voiceId);
  if (!entry) throw new Error(`Unknown Piper voice: ${voiceId}`);
  if (entry.bundled) return;

  const onnxUrl = `${HF_PIPER_BASE}/${entry.onnxPath}`;
  const jsonUrl = `${HF_PIPER_BASE}/${entry.onnxPath}.json`;

  const dir = await getOpfsDir(true);

  const jsonRes = await fetch(jsonUrl);
  if (!jsonRes.ok) throw new Error(`Failed to fetch voice config (${jsonRes.status})`);
  const jsonText = await jsonRes.text();
  JSON.parse(jsonText); // validate JSON before writing

  const onnxRes = await fetch(onnxUrl);
  if (!onnxRes.ok) throw new Error(`Failed to fetch voice model (${onnxRes.status})`);
  const total = Number(onnxRes.headers.get("Content-Length")) || entry.sizeBytes || 0;
  const reader = onnxRes.body?.getReader();
  const chunks = [];
  let loaded = 0;

  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      onProgress?.({ voiceId, loaded, total: total || loaded });
    }
  } else {
    const buf = new Uint8Array(await onnxRes.arrayBuffer());
    chunks.push(buf);
    loaded = buf.byteLength;
    onProgress?.({ voiceId, loaded, total: loaded });
  }

  const onnxBlob = new Blob(chunks, { type: "application/octet-stream" });

  // Write files to OPFS (model first, config last so partial downloads never look installed)
  const onnxHandle = await dir.getFileHandle(`${voiceId}.onnx`, { create: true });
  const onnxWriter = await onnxHandle.createWritable();
  await onnxWriter.write(onnxBlob);
  await onnxWriter.close();

  const jsonHandle = await dir.getFileHandle(`${voiceId}.onnx.json`, { create: true });
  const jsonWriter = await jsonHandle.createWritable();
  await jsonWriter.write(jsonText);
  await jsonWriter.close();
}

export async function removeLocalVoice(voiceId) {
  const entry = getPiperEntry(voiceId);
  if (entry?.bundled) {
    throw new Error("Cannot remove a pre-installed default AI voice.");
  }
  const modelId = entry?.modelId || voiceId;
  if (activeModelId === modelId) {
    activeSession = null;
    activeConfig = null;
    activeModelId = null;
  }
  const dir = await getOpfsDir(false);
  await dir.removeEntry(`${modelId}.onnx`).catch(() => {});
  await dir.removeEntry(`${modelId}.onnx.json`).catch(() => {});
}

async function readModelBuffers(voiceId) {
  const entry = getPiperEntry(voiceId);
  if (!entry) throw new Error(`Unknown Piper voice: ${voiceId}`);
  const modelId = entry.modelId || entry.id;
  const isBundled = Boolean(entry.bundled || getPiperEntry(modelId)?.bundled);

  if (isBundled) {
    const jsonUrl = chrome.runtime.getURL(`models/${modelId}.onnx.json`);
    const onnxUrl = chrome.runtime.getURL(`models/${modelId}.onnx`);
    const [cfgRes, modelRes] = await Promise.all([fetch(jsonUrl), fetch(onnxUrl)]);
    if (!cfgRes.ok || !modelRes.ok) {
      throw new Error(`Bundled model files missing for ${modelId}`);
    }
    return {
      config: await cfgRes.json(),
      modelBuffer: await modelRes.arrayBuffer(),
    };
  }

  const dir = await getOpfsDir(false);
  const jsonFile = await (await dir.getFileHandle(`${modelId}.onnx.json`)).getFile();
  const onnxFile = await (await dir.getFileHandle(`${modelId}.onnx`)).getFile();
  return {
    config: JSON.parse(await jsonFile.text()),
    modelBuffer: await onnxFile.arrayBuffer(),
  };
}

async function ensureVoiceSession(voiceId) {
  const entry = getPiperEntry(voiceId);
  if (!entry) throw new Error(`Unknown Piper voice: ${voiceId}`);
  const modelId = entry.modelId || entry.id;

  if (activeModelId === modelId && activeSession && activeConfig) {
    return { session: activeSession, config: activeConfig, entry };
  }
  if (loadingVoicePromise && loadingVoicePromise.modelId === modelId) {
    const res = await loadingVoicePromise.promise;
    return { ...res, entry };
  }

  const promise = (async () => {
    ensureOrtConfigured();
    if (activeSession && typeof activeSession.release === "function") {
      await activeSession.release().catch(() => {});
    }
    activeSession = null;
    activeConfig = null;
    activeModelId = null;

    const { config, modelBuffer } = await readModelBuffers(voiceId);
    const session = await ort.InferenceSession.create(modelBuffer, {
      executionProviders: ["wasm"],
    });
    activeModelId = modelId;
    activeSession = session;
    activeConfig = config;
    return { session, config };
  })();

  loadingVoicePromise = { modelId, promise };
  try {
    const res = await promise;
    return { ...res, entry };
  } finally {
    if (loadingVoicePromise?.promise === promise) {
      loadingVoicePromise = null;
    }
  }
}

async function phonemize(text, espeakVoice) {
  const createPiperPhonemize = globalThis.createPiperPhonemize;
  if (typeof createPiperPhonemize !== "function") {
    throw new Error("Piper phonemizer runtime is not loaded.");
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    createPiperPhonemize({
      print: (data) => {
        if (settled) return;
        settled = true;
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          reject(e);
        }
      },
      printErr: (msg) => {
        if (!settled && msg && /error|fatal/i.test(String(msg))) {
          settled = true;
          reject(new Error(String(msg)));
        }
      },
      locateFile: (file) => chrome.runtime.getURL(`vendor/piper/${file}`),
    })
      .then((mod) => {
        mod.callMain([
          "-l",
          espeakVoice,
          "--input",
          JSON.stringify([{ text: text.trim() }]),
          "--espeak_data",
          "/espeak-ng-data",
        ]);
      })
      .catch((err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
  });
}

/**
 * Converts piper_phonemize output into exact model phoneme IDs, supporting
 * both Piper 1.0.0 models and Piper 1.5.0 models with vowel_clusters.
 */
function mapPhonemesToIds(phResult, config) {
  const baseIds = phResult.phoneme_ids || [];
  const phonemes = phResult.phonemes || [];
  const idMap = config.phoneme_id_map || {};

  if (!config.vowel_clusters || !config.vowel_clusters.length || !phonemes.length) {
    // Check if config IDs align with piper_phonemize directly (Piper 1.0.0)
    if (!config.piper_version || config.piper_version === "1.0.0") {
      return baseIds;
    }
  }

  const clusterSet = new Set((config.vowel_clusters || []).map((c) => c.join("")));
  const bosId = (idMap["^"] && idMap["^"][0]) ?? 1;
  const padId = (idMap["_"] && idMap["_"][0]) ?? 0;
  const eosId = (idMap["$"] && idMap["$"][0]) ?? 2;

  const out = [];
  let pIdx = 0;

  for (let i = 0; i < baseIds.length; i++) {
    const tok = baseIds[i];
    if (tok === 0) continue; // padding regenerated cleanly below
    if (tok === 1) {
      out.push(bosId, padId);
      continue;
    }
    if (tok === 2) {
      out.push(eosId);
      continue;
    }
    if (pIdx >= phonemes.length) continue;

    const curr = phonemes[pIdx];
    const next = pIdx + 1 < phonemes.length ? phonemes[pIdx + 1] : "";
    const pair = curr + next;

    // Only combine cluster if next token in baseIds isn't a sentence boundary
    let combined = false;
    if (next && clusterSet.has(pair) && idMap[pair]) {
      // Advance i past the next non-0/1/2 token in baseIds too
      let j = i + 1;
      while (j < baseIds.length && baseIds[j] === 0) j++;
      if (j < baseIds.length && baseIds[j] > 2) {
        for (const mapped of idMap[pair]) out.push(mapped, padId);
        pIdx += 2;
        i = j;
        combined = true;
      }
    }

    if (!combined) {
      const mapped = idMap[curr];
      if (mapped) {
        for (const m of mapped) out.push(m, padId);
      }
      pIdx += 1;
    }
  }

  if (!out.length) return baseIds;
  if (out[out.length - 1] !== eosId) out.push(eosId);
  return out;
}

/**
 * Clean time-domain overlap-add pitch shifter preserving duration.
 * Only runs when user selects pitch != 1.0.
 */
function shiftPcmPitch(pcm, pitch) {
  if (!pcm.length || Math.abs(pitch - 1.0) <= 0.02) return pcm;
  const clampedPitch = Math.max(0.5, Math.min(2.0, pitch));

  // Step 1: Time-stretch by `clampedPitch` using WSOLA-style cross-correlated frames
  const targetStretchLen = Math.max(1, Math.round(pcm.length * clampedPitch));
  const stretched = timeStretchOlad(pcm, clampedPitch, targetStretchLen);

  // Step 2: Resample back to original pcm.length -> shifts pitch by `clampedPitch` at original duration
  const out = new Float32Array(pcm.length);
  const ratio = (stretched.length - 1) / Math.max(1, pcm.length - 1);
  for (let i = 0; i < out.length; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = stretched[idx] ?? 0;
    const s1 = stretched[Math.min(idx + 1, stretched.length - 1)] ?? s0;
    out[i] = s0 + (s1 - s0) * frac;
  }
  return out;
}

function timeStretchOlad(input, factor, outLength) {
  const winSize = 1024;
  const halfWin = winSize >> 1;
  const synHop = halfWin;
  const anaHop = Math.max(16, Math.round(synHop / factor));
  const searchRadius = 128;

  const hann = new Float32Array(winSize);
  for (let i = 0; i < winSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (winSize - 1)));
  }

  const out = new Float32Array(outLength + winSize);
  const norm = new Float32Array(outLength + winSize);

  let inPos = 0;
  let outPos = 0;

  // First frame copied directly
  for (let i = 0; i < winSize && i < input.length; i++) {
    out[i] += input[i] * hann[i];
    norm[i] += hann[i];
  }

  inPos += anaHop;
  outPos += synHop;

  while (outPos < outLength && inPos < input.length) {
    let bestOffset = 0;
    let bestCorr = -Infinity;
    const minOff = Math.max(-searchRadius, -inPos);
    const maxOff = Math.min(searchRadius, input.length - winSize - inPos);

    for (let off = minOff; off <= maxOff; off += 2) {
      let corr = 0;
      const candStart = inPos + off;
      for (let k = 0; k < halfWin; k += 2) {
        corr += out[outPos + k] * input[candStart + k];
      }
      if (corr > bestCorr) {
        bestCorr = corr;
        bestOffset = off;
      }
    }

    const src = inPos + bestOffset;
    for (let i = 0; i < winSize && src + i < input.length; i++) {
      const w = hann[i];
      out[outPos + i] += input[src + i] * w;
      norm[outPos + i] += w;
    }

    inPos += anaHop;
    outPos += synHop;
  }

  const result = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    result[i] = norm[i] > 1e-4 ? out[i] / norm[i] : (input[Math.min(i, input.length - 1)] || 0);
  }
  return result;
}

/**
 * Studio vocal mastering for Deep Motivational Voice preset:
 * - Warm masculine chest resonance (+3.5 dB low shelf @ 175 Hz)
 * - Authoritative vocal presence (+2.5 dB peaking EQ @ 2.6 kHz)
 * - Subtle analog harmonic warmth/grit + RMS broadcast leveling + soft limiter
 */
function applyBiquad(samples, coeffs) {
  const out = new Float32Array(samples.length);
  const { b0, b1, b2, a1, a2 } = coeffs;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < samples.length; i++) {
    const x0 = samples[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x0;
    y2 = y1; y1 = y0;
    out[i] = y0;
  }
  return out;
}

function lowShelfCoeffs(freq, gainDb, sr) {
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * freq) / sr;
  const cosw = Math.cos(w0);
  const sinw = Math.sin(w0);
  const alpha = (sinw / 2) * Math.sqrt(2);
  const sqrtA2Alpha = 2 * Math.sqrt(A) * alpha;
  const a0 = (A + 1) + (A - 1) * cosw + sqrtA2Alpha;
  return {
    b0: (A * ((A + 1) - (A - 1) * cosw + sqrtA2Alpha)) / a0,
    b1: (2 * A * ((A - 1) - (A + 1) * cosw)) / a0,
    b2: (A * ((A + 1) - (A - 1) * cosw - sqrtA2Alpha)) / a0,
    a1: (-2 * ((A - 1) + (A + 1) * cosw)) / a0,
    a2: ((A + 1) + (A - 1) * cosw - sqrtA2Alpha) / a0,
  };
}

function peakingCoeffs(freq, gainDb, Q, sr) {
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * freq) / sr;
  const cosw = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Q);
  const a0 = 1 + alpha / A;
  return {
    b0: (1 + alpha * A) / a0,
    b1: (-2 * cosw) / a0,
    b2: (1 - alpha * A) / a0,
    a1: (-2 * cosw) / a0,
    a2: (1 - alpha / A) / a0,
  };
}

export function applyMotivationalMastering(pcm, sampleRate) {
  if (!pcm.length) return pcm;

  // Remove any tiny DC offset
  let mean = 0;
  for (let i = 0; i < pcm.length; i++) mean += pcm[i];
  mean /= pcm.length;
  const centered = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) centered[i] = pcm[i] - mean;

  // Warm chest low-shelf (+3.5 dB @ 175 Hz) + crisp presence (+2.5 dB @ 2600 Hz)
  let shaped = applyBiquad(centered, lowShelfCoeffs(175, 3.5, sampleRate));
  shaped = applyBiquad(shaped, peakingCoeffs(2600, 2.5, 1.0, sampleRate));

  // Measure active RMS to normalize consistently across long articles/PDFs
  let sumSq = 0;
  for (let i = 0; i < shaped.length; i++) sumSq += shaped[i] * shaped[i];
  const rms = Math.sqrt(sumSq / shaped.length) || 1e-4;
  const gain = Math.min(2.6, Math.max(0.8, 0.11 / rms));

  // Subtle harmonic warmth/grit + soft peak limiter (never hard-clips)
  for (let i = 0; i < shaped.length; i++) {
    let s = shaped[i] * gain;
    // Gentle warm vocal saturation on higher energy syllables
    s = s + 0.08 * (Math.tanh(s * 2.2) - s);
    if (Math.abs(s) > 0.72) {
      const sign = s < 0 ? -1 : 1;
      const excess = Math.abs(s) - 0.72;
      s = sign * (0.72 + 0.2 * Math.tanh(excess / 0.2));
    }
    shaped[i] = Math.max(-0.94, Math.min(0.94, s));
  }
  return shaped;
}

function encodeWav(pcm, sampleRate, trailingSilenceSamples = 0) {
  const numChannels = 1;
  const headerLength = 44;
  const totalSamples = pcm.length + Math.max(0, trailingSilenceSamples);
  const buf = new ArrayBuffer(totalSamples * 2 + headerLength);
  const view = new DataView(buf);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, buf.byteLength - 8, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, numChannels * 2 * sampleRate, true);
  view.setUint16(32, numChannels * 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, totalSamples * 2, true);

  let p = headerLength;
  for (let i = 0; i < pcm.length; i++) {
    const s = Math.max(-1, Math.min(1, pcm[i]));
    view.setInt16(p, s < 0 ? s * 32768 : s * 32767, true);
    p += 2;
  }
  return new Blob([buf], { type: "audio/wav" });
}

// Simple LRU synthesis cache (keeps up to 6 recent clips so prefetch + Prev/Replay are instant)
const synthCache = new Map();

export function clearSynthesisCache() {
  synthCache.clear();
}

export async function synthesizeSentence(voiceId, text, pitch = 1.0) {
  const cleanText = String(text || "").trim();
  if (!cleanText) throw new Error("Empty text");

  const pitchBucket = Math.round(pitch * 20) / 20;
  const cacheKey = `${voiceId}::${pitchBucket}::${cleanText}`;
  if (synthCache.has(cacheKey)) {
    return synthCache.get(cacheKey);
  }

  const { session, config, entry } = await ensureVoiceSession(voiceId);
  const espeakVoice = config.espeak?.voice || "en-us";
  const phResult = await phonemize(cleanText, espeakVoice);
  const ids = mapPhonemesToIds(phResult, config);
  if (!ids.length) throw new Error("Could not phonemize sentence");

  const ov = entry?.inferenceOverrides || {};
  const noiseScale = ov.noiseScale ?? config.inference?.noise_scale ?? 0.667;
  const lengthScale = ov.lengthScale ?? config.inference?.length_scale ?? 1.0;
  const noiseW = ov.noiseW ?? config.inference?.noise_w ?? 0.8;

  const feeds = {
    input: new ort.Tensor("int64", BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
    input_lengths: new ort.Tensor("int64", BigInt64Array.from([BigInt(ids.length)]), [1]),
    scales: new ort.Tensor("float32", Float32Array.from([noiseScale, lengthScale, noiseW]), [3]),
  };

  if (config.speaker_id_map && Object.keys(config.speaker_id_map).length > 0) {
    const defaultSid = config.default_speaker_id ?? 0;
    feeds.sid = new ort.Tensor("int64", BigInt64Array.from([BigInt(defaultSid)]), [1]);
  }

  const out = await session.run(feeds);
  const rawPcm = out.output?.data;
  if (!rawPcm || !rawPcm.length) throw new Error("Empty audio returned by model");

  const sampleRate = config.audio?.sample_rate || 22050;
  let finalPcm = shiftPcmPitch(rawPcm, pitchBucket);
  if (entry?.masteringPreset === "motivational") {
    finalPcm = applyMotivationalMastering(finalPcm, sampleRate);
  }
  const hasEndPause = /[.!?।]$/.test(cleanText);
  const silencePad = hasEndPause ? Math.round(sampleRate * 0.09) : 0;
  const wavBlob = encodeWav(finalPcm, sampleRate, silencePad);
  const result = {
    wavBlob,
    durationSec: (finalPcm.length + silencePad) / sampleRate,
  };

  if (synthCache.size >= 6) {
    const oldestKey = synthCache.keys().next().value;
    synthCache.delete(oldestKey);
  }
  synthCache.set(cacheKey, result);
  return result;
}
