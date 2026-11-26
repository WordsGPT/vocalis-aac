import { useState, useEffect, useRef, useCallback } from 'react';
import { fetchEdgeTTSAudio, fetchStreamingTTSAudio, getClientId, ttsTimeoutMs } from '../services/api.js';
import { clearPreparedAudio, loadPreparedAudio, savePreparedAudio } from '../services/preparedAudio.js';
import { loadPocketVoice } from '../services/pocketVoice.js';
import { generatePocketAudio, POCKET_MODEL_VERSION } from '../services/pocketBrowser.js';
import { coreMessages } from '../i18n/coreMessages.js';
import { uiMessages } from '../i18n/uiMessages.js';

const isEnglishLang = (lang) => String(lang || '').trim().toLowerCase().startsWith('en');
const ttsMsg = (lang, key, params = {}) => {
  const bucket = isEnglishLang(lang) ? coreMessages.en : coreMessages.es;
  const uiBucket = isEnglishLang(lang) ? uiMessages.en : uiMessages.es;
  const tpl = bucket[key] ?? uiBucket?.[key] ?? coreMessages.es[key] ?? uiMessages.es?.[key] ?? key;
  return tpl.replace(/\{(\w+)\}/g, (_, k) => (k in params ? String(params[k]) : `{${k}}`));
};

const START_BUFFER_SECONDS = 0.2;
const MAX_CACHE_BYTES = 24 * 1024 * 1024;
const MAX_ENTRY_BYTES = 8 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 24;
// Browser-storage reads must never block playback (and keep the mic suspended).
const STORAGE_READ_TIMEOUT_MS = 2500;
const CONTEXT_RESUME_TIMEOUT_MS = 2500;
const STREAM_STALL_TIMEOUT_MS = 15000;

/**
 * Conservative upper bound for how long speaking `text` can take, used by the
 * playback watchdogs so a missing `onend` never leaves TTS "speaking" forever.
 */
export function estimateSpeechMs(text = '', rate = 1) {
  const chars = String(text || '').length;
  const safeRate = Math.max(0.3, Number(rate) || 1);
  // ~10 chars/s is slower than any real TTS voice; +8 s margin for start-up latency.
  return Math.max(3000, Math.round((chars / 10 / safeRate) * 1000)) + 8000;
}

function withTimeoutValue(promise, ms, fallback = null) {
  let timer;
  return Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    new Promise(resolve => { timer = setTimeout(() => resolve(fallback), ms); }),
  ]).finally(() => clearTimeout(timer));
}

export function pcmToWav(chunks, sampleRate = 24000) {
  const totalRaw = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const length = totalRaw - (totalRaw % 2);
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const label = (offset, value) => {
    for (let index = 0; index < value.length; index += 1) view.setUint8(offset + index, value.charCodeAt(index));
  };
  label(0, 'RIFF'); view.setUint32(4, 36 + length, true); label(8, 'WAVE');
  label(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true);
  view.setUint16(34, 16, true); label(36, 'data'); view.setUint32(40, length, true);
  if (length === totalRaw) {
    return new Blob([header, ...chunks], { type: 'audio/wav' });
  }
  const merged = new Uint8Array(totalRaw);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return new Blob([header, merged.subarray(0, length)], { type: 'audio/wav' });
}

function hasKnownContainerHeader(bytes) {
  if (!bytes || bytes.length < 4) return false;
  // RIFF (WAV)
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) return 'wav';
  // ID3 (MP3) or MPEG frame sync
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return 'mp3';
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return 'mp3';
  // OggS
  if (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) return 'ogg';
  // fLaC
  if (bytes[0] === 0x66 && bytes[1] === 0x4c && bytes[2] === 0x61 && bytes[3] === 0x43) return 'flac';
  // MP4 / M4A ('ftyp' at offset 4)
  if (bytes.length >= 8 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) return 'mp4';
  return false;
}

export async function ensurePlayableAudioBlob(blob, fallbackSampleRate = 24000) {
  if (!blob || !blob.size) return blob;
  const mime = (blob.type || '').toLowerCase();
  const headBuf = await blob.slice(0, 12).arrayBuffer();
  const head = new Uint8Array(headBuf);
  const container = hasKnownContainerHeader(head);
  if (container === 'wav') {
    return mime.startsWith('audio/wav') ? blob : new Blob([blob], { type: 'audio/wav' });
  }
  if (container) return blob;

  // Raw PCM (e.g. Gemini audio/L16;codec=pcm;rate=24000 or headerless WAV payload)
  if (
    mime.includes('l16') ||
    mime.includes('pcm') ||
    mime.startsWith('audio/wav') ||
    mime === 'application/octet-stream' ||
    !mime
  ) {
    const rateMatch = mime.match(/rate=(\d+)/);
    const sampleRate = rateMatch ? Number(rateMatch[1]) || fallbackSampleRate : fallbackSampleRate;
    const rawBytes = new Uint8Array(await blob.arrayBuffer());
    return pcmToWav([rawBytes], sampleRate);
  }
  return blob;
}

export function stripWavHeaderIfPresent(bytes, defaultSampleRate = 24000) {
  if (!bytes || bytes.length < 44) return { pcm: bytes, sampleRate: defaultSampleRate, stripped: false };
  if (
    bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 || bytes[9] !== 0x41 || bytes[10] !== 0x56 || bytes[11] !== 0x45
  ) {
    return { pcm: bytes, sampleRate: defaultSampleRate, stripped: false };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let sampleRate = defaultSampleRate;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const id = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
    const chunkSize = view.getUint32(offset + 4, true);
    if (id === 'fmt ' && offset + 16 <= bytes.length) {
      sampleRate = view.getUint32(offset + 12, true) || defaultSampleRate;
    }
    if (id === 'data') {
      return { pcm: bytes.slice(offset + 8), sampleRate, stripped: true };
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  return { pcm: bytes.slice(44), sampleRate: view.getUint32(24, true) || defaultSampleRate, stripped: true };
}

export function isCastilianSpanishLocale(lang = '') {
  return /^es[-_]es$/i.test(String(lang || '').trim());
}

export function sortBrowserVoicesCastilianFirst(browserVoices = []) {
  if (!Array.isArray(browserVoices)) return [];
  const rank = (voice) => {
    const lang = String(voice?.lang || '').trim();
    if (isCastilianSpanishLocale(lang)) return voice?.default ? 0 : 1;
    if (/^es$/i.test(lang)) return 2;
    if (/^es[-_]/i.test(lang)) return 3;
    return 4;
  };
  return [...browserVoices].sort((a, b) => rank(a) - rank(b));
}

export function sortBrowserVoicesForLanguage(browserVoices = [], preferredLang = 'es-ES') {
  if (!isEnglishLang(preferredLang)) {
    return sortBrowserVoicesCastilianFirst(browserVoices);
  }
  if (!Array.isArray(browserVoices)) return [];
  const rank = (voice) => {
    const lang = String(voice?.lang || '').trim();
    if (/^en[-_]us$/i.test(lang)) return voice?.default ? 0 : 1;
    if (/^en[-_]gb$/i.test(lang)) return 2;
    if (/^en$/i.test(lang)) return 3;
    if (/^en[-_]/i.test(lang)) return 4;
    return 5;
  };
  return [...browserVoices].sort((a, b) => rank(a) - rank(b));
}

export function resolveBrowserUtteranceConfig(browserVoices = [], browserVoiceURI = '', preferredLang = 'es-ES') {
  const voices = Array.isArray(browserVoices) ? browserVoices : [];
  const english = isEnglishLang(preferredLang);
  if (browserVoiceURI) {
    const explicitVoice = voices.find((voice) => voice?.voiceURI === browserVoiceURI);
    if (explicitVoice) {
      const explicitLang = String(explicitVoice.lang || '').trim();
      return {
        voice: explicitVoice,
        lang: isCastilianSpanishLocale(explicitLang)
          ? 'es-ES'
          : (explicitLang || (english ? 'en-US' : 'es-ES')),
      };
    }
  }

  if (english) {
    const enUsVoices = voices.filter((voice) => /^en[-_]us$/i.test(String(voice?.lang || '').trim()));
    if (enUsVoices.length > 0) {
      const preferredEnUs = enUsVoices.find((voice) => voice?.default) || enUsVoices[0];
      return { voice: preferredEnUs, lang: 'en-US' };
    }
    const anyEnVoice = voices.find((voice) => /^en(?:[-_]|$)/i.test(String(voice?.lang || '').trim()));
    if (anyEnVoice) {
      return { voice: anyEnVoice, lang: String(anyEnVoice.lang || '').trim() || 'en-US' };
    }
    return { voice: null, lang: 'en-US' };
  }

  const esEsVoices = voices.filter((voice) => isCastilianSpanishLocale(voice?.lang));
  if (esEsVoices.length > 0) {
    const preferredEsEs = esEsVoices.find((voice) => voice?.default) || esEsVoices[0];
    return { voice: preferredEsEs, lang: 'es-ES' };
  }

  const bareEsVoice = voices.find((voice) => /^es$/i.test(String(voice?.lang || '').trim()));
  if (bareEsVoice) {
    return { voice: bareEsVoice, lang: 'es-ES' };
  }

  const fallbackEsVoice = voices.find((voice) => /^es[-_]/i.test(String(voice?.lang || '').trim()));
  if (fallbackEsVoice) {
    return { voice: fallbackEsVoice, lang: String(fallbackEsVoice.lang || '').trim() || 'es-ES' };
  }

  return { voice: null, lang: 'es-ES' };
}

export function buildAudioCacheKey({
  clientId,
  voiceRevision = 'original',
  ttsMode = 'edge-tts',
  pocketModelVersion = POCKET_MODEL_VERSION,
  text = '',
  edgeVoiceId = 'es-ES-AlvaroNeural',
  speechRate = 1,
  speechPitch = 1,
  grammaticalForm = 'masculine',
  language = 'es-ES',
}) {
  return JSON.stringify([
    clientId,
    voiceRevision,
    ttsMode === 'pocket' ? pocketModelVersion : null,
    text,
    edgeVoiceId,
    ttsMode,
    'standard',
    speechRate,
    speechPitch,
    grammaticalForm,
    language,
  ]);
}

export function useTTS(settings = {}) {
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [currentText, setCurrentText] = useState('');
  const [error, setError] = useState('');
  const [browserVoices, setBrowserVoices] = useState([]);
  const audioRef = useRef(null);
  // A single <audio> element unlocked on the first user gesture and reused for every
  // playback, so iOS allows play() after an async fetch (outside the gesture).
  const sharedAudioRef = useRef(null);
  const utteranceRef = useRef(null);
  const watchdogRef = useRef(null);
  const streamAudioRef = useRef(null);
  const urlRef = useRef(null);
  const generation = useRef(0);
  const abortRef = useRef(null);
  const preparationRef = useRef(null);
  const prewarmRef = useRef(null);
  const cacheRef = useRef(new Map());
  const cacheBytesRef = useRef(0);
  const ttsMode = settings.ttsMode || 'edge-tts';
  const qwenEngine = settings.qwenEngine || 'streaming';
  const browserVoiceURI = settings.browserVoiceURI || '';
  const appLang = isEnglishLang(settings.appLang) ? 'en' : 'es';
  const ttsLanguage = appLang === 'en' ? 'en-US' : 'es-ES';
  const grammaticalForm = settings.grammaticalForm || 'masculine';
  const defaultNeuralVoice = appLang === 'en'
    ? (grammaticalForm === 'feminine' ? 'en-US-JennyNeural' : 'en-US-GuyNeural')
    : (grammaticalForm === 'feminine' ? 'es-ES-ElviraNeural' : 'es-ES-AlvaroNeural');
  const edgeVoiceId = settings.edgeVoiceId || defaultNeuralVoice;
  const speechRate = settings.speechRate ?? 1;
  const speechPitch = settings.speechPitch ?? 1;
  const voiceRevision = settings.voiceRevision || 'original';
  const audioKey = useCallback((text) => buildAudioCacheKey({
    clientId: getClientId(),
    voiceRevision,
    ttsMode,
    pocketModelVersion: POCKET_MODEL_VERSION,
    text,
    edgeVoiceId,
    speechRate,
    speechPitch,
    grammaticalForm,
    language: ttsLanguage,
  }), [voiceRevision, edgeVoiceId, ttsMode, speechRate, speechPitch, grammaticalForm, ttsLanguage]);

  useEffect(() => {
    if (!window.speechSynthesis) return;
    const update = () => setBrowserVoices(window.speechSynthesis.getVoices());
    update();
    window.speechSynthesis.addEventListener('voiceschanged', update);
    return () => window.speechSynthesis.removeEventListener('voiceschanged', update);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof Audio === 'undefined') return undefined;
    let unlocked = false;
    const unlock = () => {
      if (unlocked) return;
      unlocked = true;
      remove();
      try {
        const element = sharedAudioRef.current || new Audio();
        sharedAudioRef.current = element;
        const silentUrl = URL.createObjectURL(pcmToWav([new Uint8Array(480)], 24000));
        element.muted = true;
        element.src = silentUrl;
        const done = () => {
          if (audioRef.current !== element) {
            element.pause();
            element.removeAttribute('src');
          }
          element.muted = false;
          URL.revokeObjectURL(silentUrl);
        };
        const attempt = element.play();
        if (attempt?.then) attempt.then(done, done);
        else done();
      } catch { /* Priming is best effort; playback falls back to a fresh element. */ }
    };
    const events = ['pointerdown', 'keydown', 'touchend'];
    const remove = () => events.forEach(type => window.removeEventListener(type, unlock, true));
    events.forEach(type => window.addEventListener(type, unlock, { capture: true, passive: true }));
    return remove;
  }, []);

  const releaseAudio = useCallback(() => {
    clearTimeout(watchdogRef.current);
    watchdogRef.current = null;
    utteranceRef.current = null;
    if (audioRef.current) {
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current.pause();
      audioRef.current = null;
    }
    const streaming = streamAudioRef.current;
    if (streaming) {
      streamAudioRef.current = null;
      clearTimeout(streaming.timer);
      streaming.reader?.cancel().catch(() => {});
      streaming.sources.forEach((source) => { try { source.stop(); } catch {} });
      streaming.context.close().catch(() => {});
    }
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    generation.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    preparationRef.current?.abort();
    preparationRef.current = null;
    prewarmRef.current?.abort();
    prewarmRef.current = null;
    window.speechSynthesis?.cancel();
    releaseAudio();
    setIsSpeaking(false);
    setIsLoading(false);
    setCurrentText('');
  }, [releaseAudio]);

  const clearCache = useCallback(() => {
    stop();
    cacheRef.current.clear();
    cacheBytesRef.current = 0;
    clearPreparedAudio().catch(() => {});
  }, [stop]);

  const cancelPreparation = useCallback(() => {
    preparationRef.current?.abort();
    preparationRef.current = null;
  }, []);

  const rememberAudio = useCallback((key, blob) => {
    if (!blob?.size || blob.size > MAX_ENTRY_BYTES) return;
    const cache = cacheRef.current;
    if (cache.has(key)) cacheBytesRef.current -= cache.get(key).size;
    cache.delete(key);
    cache.set(key, blob);
    cacheBytesRef.current += blob.size;
    while (cache.size > MAX_CACHE_ENTRIES || cacheBytesRef.current > MAX_CACHE_BYTES) {
      const oldest = cache.keys().next().value;
      cacheBytesRef.current -= cache.get(oldest).size;
      cache.delete(oldest);
    }
  }, []);

  useEffect(() => () => {
    generation.current += 1;
    abortRef.current?.abort();
    preparationRef.current?.abort();
    prewarmRef.current?.abort();
    window.speechSynthesis?.cancel();
    releaseAudio();
  }, [releaseAudio]);

  const playPcmStream = useCallback(async (response, signal, onFirstAudio) => {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) throw new Error(ttsMsg(appLang, 'tts.error.noStreamingAudio'));
    let sampleRate = Number(response.headers.get('X-Audio-Sample-Rate')) || 24000;
    const context = new AudioCtx();
    // Register playback BEFORE awaiting so stop() during resume() can close it.
    const playback = { context, reader: null, sources: new Set(), timer: null };
    streamAudioRef.current = playback;
    const resumed = await withTimeoutValue(
      Promise.resolve(context.resume?.()).then(() => true),
      CONTEXT_RESUME_TIMEOUT_MS,
      false,
    );
    if (signal.aborted || streamAudioRef.current !== playback) {
      if (streamAudioRef.current === playback) streamAudioRef.current = null;
      context.close().catch(() => {});
      response.body?.cancel?.().catch(() => {});
      throw new DOMException('Aborted', 'AbortError');
    }
    if (!resumed || context.state === 'suspended') {
      // Autoplay policy blocked the context; let the caller fall back to the standard path.
      throw new Error(ttsMsg(appLang, 'tts.error.noStreamingAudio'));
    }
    const reader = response.body.getReader();
    playback.reader = reader;
    let pending = new Uint8Array(0);
    const recorded = [];
    let recordedBytes = 0;
    let canCache = true;
    let started = false;
    let checkedHeader = false;
    let nextStart = 0;
    const getStartThreshold = () => Math.round(sampleRate * 2 * START_BUFFER_SECONDS);

    const append = (left, right) => {
      const joined = new Uint8Array(left.length + right.length);
      joined.set(left);
      joined.set(right, left.length);
      return joined;
    };
    const recordPcmChunk = (chunk) => {
      if (!chunk?.length) return;
      if (canCache && recordedBytes + chunk.length <= MAX_ENTRY_BYTES - 44) {
        recorded.push(chunk.slice());
        recordedBytes += chunk.length;
      } else {
        canCache = false;
        recorded.length = 0;
      }
    };
    const schedule = (bytes) => {
      const usableLength = bytes.length - (bytes.length % 2);
      if (!usableLength) return bytes;
      const view = new DataView(bytes.buffer, bytes.byteOffset, usableLength);
      const samples = new Float32Array(usableLength / 2);
      for (let i = 0; i < samples.length; i += 1) samples[i] = view.getInt16(i * 2, true) / 32768;
      const buffer = context.createBuffer(1, samples.length, sampleRate);
      buffer.copyToChannel(samples, 0);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.onended = () => playback.sources.delete(source);
      if (!started) {
        started = true;
        nextStart = context.currentTime + START_BUFFER_SECONDS;
        onFirstAudio();
      }
      source.start(nextStart);
      nextStart += buffer.duration;
      playback.sources.add(source);
      return bytes.slice(usableLength);
    };

    while (true) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      // A stalled stream must not hold the mic suspended: fail over to the standard engine.
      let stallTimer;
      const { value, done } = await Promise.race([
        reader.read(),
        new Promise((_, reject) => {
          stallTimer = setTimeout(() => reject(new Error(ttsMsg(appLang, 'tts.error.fastEngineEmpty'))), STREAM_STALL_TIMEOUT_MS);
        }),
      ]).finally(() => clearTimeout(stallTimer));
      if (value?.length) {
        pending = append(pending, value);
        if (!checkedHeader && (pending.length >= 44 || done)) {
          checkedHeader = true;
          const unwrapped = stripWavHeaderIfPresent(pending, sampleRate);
          sampleRate = unwrapped.sampleRate;
          pending = unwrapped.pcm;
          recordPcmChunk(pending);
        } else if (checkedHeader) {
          recordPcmChunk(value);
        }
      }
      if (checkedHeader) {
        if (!started && pending.length >= getStartThreshold()) pending = schedule(pending);
        else if (started && pending.length >= 2) pending = schedule(pending);
      }
      if (done) break;
    }
    if (!checkedHeader && pending.length > 0) {
      const unwrapped = stripWavHeaderIfPresent(pending, sampleRate);
      sampleRate = unwrapped.sampleRate;
      pending = unwrapped.pcm;
      recordPcmChunk(pending);
    }
    if (pending.length >= 2) pending = schedule(pending);
    if (!started) throw new Error(ttsMsg(appLang, 'tts.error.fastEngineEmpty'));

    const remainingMs = Math.max(0, (nextStart - context.currentTime) * 1000);
    await new Promise((resolve, reject) => {
      const abort = () => reject(new DOMException('Aborted', 'AbortError'));
      signal.addEventListener('abort', abort, { once: true });
      playback.timer = setTimeout(() => {
        signal.removeEventListener('abort', abort);
        resolve();
      }, remainingMs + 30);
    });
    return canCache ? pcmToWav(recorded, sampleRate) : null;
  }, [appLang]);

  const speak = useCallback(async (value, { prepared = false } = {}) => {
    const text = (value || '').trim();
    if (!text) return;
    stop();
    const request = generation.current;
    const isCurrent = () => generation.current === request;
    setError('');
    setIsSpeaking(true);
    setCurrentText(text);

    const finish = () => {
      if (!isCurrent()) return;
      releaseAudio();
      setIsLoading(false);
      setIsSpeaking(false);
      setCurrentText('');
    };
    const armWatchdog = (ms) => {
      clearTimeout(watchdogRef.current);
      watchdogRef.current = setTimeout(() => {
        if (!isCurrent()) return;
        console.warn('TTS playback watchdog fired; releasing the microphone.');
        if (utteranceRef.current) window.speechSynthesis?.cancel();
        finish();
      }, ms);
    };
    let browserFallbackStarted = false;
    const browserSpeak = () => {
      if (!isCurrent() || browserFallbackStarted) return;
      browserFallbackStarted = true;
      releaseAudio();
      setIsLoading(false);
      if (!window.speechSynthesis) {
        setError(ttsMsg(appLang, 'tts.error.noBrowserSpeech'));
        finish();
        return;
      }
      const utterance = new SpeechSynthesisUtterance(text);
      // Keep a reference: some browsers garbage-collect the utterance and never fire onend.
      utteranceRef.current = utterance;
      utterance.rate = speechRate;
      utterance.pitch = speechPitch;
      const { voice: resolvedVoice, lang: resolvedLang } = resolveBrowserUtteranceConfig(browserVoices, browserVoiceURI, ttsLanguage);
      if (resolvedVoice) utterance.voice = resolvedVoice;
      utterance.lang = resolvedLang;
      utterance.onend = finish;
      utterance.onerror = () => {
        if (!isCurrent()) return;
        setError(ttsMsg(appLang, 'tts.error.playbackFailed'));
        finish();
      };
      window.speechSynthesis.speak(utterance);
      armWatchdog(estimateSpeechMs(text, speechRate));
    };
    if (ttsMode === 'browser') {
      try {
        browserSpeak();
      } catch (problem) {
        console.warn('Browser speech failed:', problem);
        setError(ttsMsg(appLang, 'tts.error.playbackFailed'));
        finish();
      }
      return;
    }

    setIsLoading(true);
    const controller = new AbortController();
    abortRef.current = controller;
    let cacheKey;
    // Loading watchdog: if synthesis never produces audio (hung worker, storage, network),
    // fall back to the device voice instead of keeping the mic suspended forever.
    const loadingWatchdog = setTimeout(() => {
      if (!isCurrent() || audioRef.current || streamAudioRef.current || browserFallbackStarted) return;
      console.warn('TTS synthesis timed out; falling back to the device voice.');
      controller.abort();
      setError(ttsMsg(appLang, 'tts.error.selectedVoiceUnavailable'));
      try { browserSpeak(); } catch { finish(); }
    }, Math.min(150000, 2 * ttsTimeoutMs(text) + 10000));
    const playAudioBlob = async (rawBlob) => {
      const blob = await ensurePlayableAudioBlob(rawBlob);
      // Aborted (e.g. by the loading watchdog, which already started the device voice).
      if (!isCurrent() || controller.signal.aborted || browserFallbackStarted) return;
      const url = URL.createObjectURL(blob);
      urlRef.current = url;
      const audio = sharedAudioRef.current || new Audio();
      audio.muted = false;
      audio.src = url;
      audioRef.current = audio;
      audio.onended = finish;
      audio.onerror = () => {
        if (!isCurrent()) return;
        setError(ttsMsg(appLang, 'tts.error.selectedVoiceUnavailable'));
        browserSpeak();
      };
      await audio.play();
      if (isCurrent()) {
        setIsLoading(false);
        const durationMs = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration * 1000 + 8000 : 0;
        armWatchdog(Math.max(durationMs, estimateSpeechMs(text, speechRate)));
      }
    };
    const playStandard = async () => {
      const signed = (number) => (number >= 0 ? '+' : '') + number;
      const rateStr = `${signed(Math.round((speechRate - 1) * 100))}%`;
      const pitchStr = `${signed(Math.round((speechPitch - 1) * 50))}Hz`;
      const reference = ttsMode === 'pocket'
        ? await withTimeoutValue(loadPocketVoice(), STORAGE_READ_TIMEOUT_MS, null)
        : null;
      let blob;
      if (ttsMode === 'pocket' && reference) {
        blob = await generatePocketAudio(text, reference, controller.signal);
      } else {
        const targetVoice = ttsMode === 'pocket' ? defaultNeuralVoice : edgeVoiceId;
        try {
          blob = await fetchEdgeTTSAudio(text, targetVoice, rateStr, pitchStr, controller.signal, grammaticalForm, ttsLanguage);
        } catch (err) {
          if (err.name === 'AbortError') throw err;
          if (targetVoice === 'qwen-clone' || targetVoice?.startsWith('voice_')) {
            blob = await fetchEdgeTTSAudio(text, defaultNeuralVoice, rateStr, pitchStr, controller.signal, grammaticalForm, ttsLanguage);
          } else {
            throw err;
          }
        }
      }
      blob = await ensurePlayableAudioBlob(blob);
      if (!isCurrent()) return;
      await playAudioBlob(blob);
      if (isCurrent()) {
        rememberAudio(cacheKey, blob);
        if (prepared) savePreparedAudio(cacheKey, blob).catch(() => {});
      }
    };

    const run = async () => {
      // Inside run() so a storage failure in getClientId() is handled like any other TTS error.
      cacheKey = audioKey(text);
      let cached = cacheRef.current.get(cacheKey);
      if (!cached) {
        cached = await withTimeoutValue(loadPreparedAudio(cacheKey), STORAGE_READ_TIMEOUT_MS, null);
        if (cached && isCurrent()) rememberAudio(cacheKey, cached);
      }
      if (!isCurrent()) return;
      if (cached) {
        cacheRef.current.delete(cacheKey);
        cacheRef.current.set(cacheKey, cached);
        await playAudioBlob(cached);
        return;
      }
      const useStreaming = qwenEngine === 'streaming' && edgeVoiceId === 'qwen-clone' && !prepared;
      if (useStreaming) {
        try {
          const response = await fetchStreamingTTSAudio(text, controller.signal, ttsLanguage);
          const contentType = (response.headers.get('Content-Type') || '').toLowerCase();
          if (contentType.includes('audio/mpeg') || contentType.includes('audio/ogg') || contentType.includes('audio/mp4')) {
            const fallbackBlob = await ensurePlayableAudioBlob(await response.blob());
            if (!isCurrent()) return;
            await playAudioBlob(fallbackBlob);
            if (isCurrent()) rememberAudio(cacheKey, fallbackBlob);
            return;
          }
          const blob = await playPcmStream(response, controller.signal, () => {
            if (isCurrent()) setIsLoading(false);
          });
          if (isCurrent()) rememberAudio(cacheKey, blob);
          finish();
          return;
        } catch (problem) {
          if (!isCurrent() || problem.name === 'AbortError') return;
          releaseAudio();
          setError(ttsMsg(appLang, 'tts.error.fastEngineFallback'));
          setIsLoading(true);
        }
      }
      await playStandard();
    };

    try {
      await run();
    } catch (problem) {
      if (isCurrent() && problem?.name !== 'AbortError') {
        console.warn('TTS playback failed; falling back to the device voice:', problem);
        setError(ttsMode === 'pocket' && problem?.code === 'pocket_unsupported'
          ? ttsMsg(appLang, 'tts.error.pocketFallback', { message: ttsMsg(appLang, 'settings.pocketUnsupported') })
          : ttsMsg(appLang, 'tts.error.selectedVoiceUnavailable'));
        try {
          browserSpeak();
        } catch (fallbackProblem) {
          console.warn('Device voice fallback failed:', fallbackProblem);
          finish();
        }
      }
    } finally {
      clearTimeout(loadingWatchdog);
      // Whatever happened, never leave the hook "loading"/"speaking" with nothing playing:
      // App suspends the microphone while either flag is set.
      if (isCurrent()) {
        setIsLoading(false);
        if (!audioRef.current && !streamAudioRef.current && !utteranceRef.current) finish();
      }
    }
  }, [stop, releaseAudio, playPcmStream, rememberAudio, audioKey, ttsMode, qwenEngine, edgeVoiceId, defaultNeuralVoice, grammaticalForm, appLang, ttsLanguage, browserVoiceURI, browserVoices, speechRate, speechPitch]);

  const prewarmPhrases = useCallback(async (phrases) => {
    if (ttsMode === 'browser' || ttsMode === 'pocket' || !Array.isArray(phrases) || phrases.length === 0) return;
    prewarmRef.current?.abort();
    const controller = new AbortController();
    prewarmRef.current = controller;
    const unique = [...new Set(phrases.map(t => (t || '').trim()).filter(Boolean))].slice(0, 5);
    const signed = number => (number >= 0 ? '+' : '') + number;
    const rateStr = `${signed(Math.round((speechRate - 1) * 100))}%`;
    const pitchStr = `${signed(Math.round((speechPitch - 1) * 50))}Hz`;
    for (const text of unique) {
      if (controller.signal.aborted) break;
      const key = audioKey(text);
      if (cacheRef.current.has(key)) continue;
      try {
        const stored = await withTimeoutValue(loadPreparedAudio(key), STORAGE_READ_TIMEOUT_MS, null);
        if (stored) {
          rememberAudio(key, stored);
          continue;
        }
        if (controller.signal.aborted) break;
        const rawBlob = await fetchEdgeTTSAudio(text, edgeVoiceId, rateStr, pitchStr, controller.signal, grammaticalForm, ttsLanguage);
        if (controller.signal.aborted) break;
        const blob = await ensurePlayableAudioBlob(rawBlob);
        if (blob?.size > 128 && (!blob.type || blob.type.startsWith('audio/'))) {
          // Prewarm stays in the in-memory LRU only: writing it to the persistent
          // "Prepare phrases" store would prune (evict) the user's prepared phrases.
          rememberAudio(key, blob);
        }
      } catch {
        break;
      }
    }
    if (prewarmRef.current === controller) prewarmRef.current = null;
  }, [ttsMode, edgeVoiceId, grammaticalForm, ttsLanguage, speechRate, speechPitch, audioKey, rememberAudio]);

  const preparePhrases = useCallback(async (phrases, onProgress = () => {}) => {
    if (ttsMode === 'browser') return { completed: 0, total: 0, cancelled: false };
    cancelPreparation();
    const controller = new AbortController();
    preparationRef.current = controller;
    const words = [...new Set(phrases.map(text => text.trim()).filter(Boolean))];
    let completed = 0;
    let failed = false;
    for (const text of words) {
      if (controller.signal.aborted) break;
      const key = audioKey(text);
      let synthesizedNow = false;
      try {
        const stored = await loadPreparedAudio(key);
        let blob = stored || cacheRef.current.get(key);
        if (!stored) {
          const signed = number => (number >= 0 ? '+' : '') + number;
          if (!blob) {
            synthesizedNow = true;
            const rateStr = `${signed(Math.round((speechRate - 1) * 100))}%`;
            const pitchStr = `${signed(Math.round((speechPitch - 1) * 50))}Hz`;
            if (ttsMode === 'pocket') {
              const reference = await loadPocketVoice();
              blob = reference
                ? await generatePocketAudio(text, reference, controller.signal)
                : await fetchEdgeTTSAudio(text, defaultNeuralVoice, rateStr, pitchStr, controller.signal, grammaticalForm, ttsLanguage);
            } else {
              blob = await fetchEdgeTTSAudio(text, edgeVoiceId, rateStr, pitchStr, controller.signal, grammaticalForm, ttsLanguage);
            }
            blob = await ensurePlayableAudioBlob(blob);
          }
          if (controller.signal.aborted) break;
          if (!await savePreparedAudio(key, blob)) throw new Error(ttsMsg(appLang, 'tts.error.savePrepared'));
        }
        if (controller.signal.aborted) break;
        rememberAudio(key, blob);
        completed += 1;
      } catch (problem) {
        if (problem.name === 'AbortError') break;
        // A missing profile or offline voice service would fail every phrase.
        failed = true;
        break;
      }
      onProgress(completed, words.length);
      if (synthesizedNow) {
        await new Promise(resolve => setTimeout(resolve, 40));
      }
    }
    if (preparationRef.current === controller) preparationRef.current = null;
    return { completed, total: words.length, cancelled: controller.signal.aborted, failed };
  }, [ttsMode, cancelPreparation, audioKey, edgeVoiceId, defaultNeuralVoice, grammaticalForm, appLang, ttsLanguage, speechRate, speechPitch, rememberAudio]);

  return { isSpeaking, isLoading, currentText, error, browserVoices, speak, stop, clearCache, preparePhrases, prewarmPhrases, cancelPreparation };
}
