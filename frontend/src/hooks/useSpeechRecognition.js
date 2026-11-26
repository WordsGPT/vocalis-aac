import { useState, useRef, useCallback, useEffect } from 'react';
import { transcribeAudioBlob, transcribeAudioLive } from '../services/api.js';
import { coreMessages } from '../i18n/coreMessages.js';

const isEnglishStt = (lang) => String(lang || '').trim().toLowerCase().startsWith('en');
const sttMsg = (lang, key) => {
  const bucket = isEnglishStt(lang) ? coreMessages.en : coreMessages.es;
  return bucket[key] ?? coreMessages.es[key] ?? key;
};
const unidentifiedSpeakerLabel = (lang) => sttMsg(lang, 'app.unidentifiedVoice');

const VOICE_LEVEL = 9;
const QUIET_LEVEL = 5;
const MIN_VOICE_DURATION_MS = 200;
const MAX_RECORDING_MS = 15000;
const SOFT_LIMIT_MS = 10000;
const IDLE_RESET_MS = 6000;
const newSession = () => globalThis.crypto?.randomUUID?.() || `conversation-${Date.now()}-${Math.random().toString(36).slice(2)}`;

const SILENCE_GRACIAS_WORDS = new Set([
  'gracias', 'muchas', 'muchisimas', 'muchísimas', 'mil', 'de', 'verdad',
]);

const EXACT_HALLUCINATIONS = new Set([
  'suscribete',
  'suscríbete',
  'hola como estas hoy estoy muy bien gracias',
  'hola cómo estás hoy estoy muy bien gracias',
]);

const SILENCE_EXACT_HALLUCINATIONS = new Set([
  'gracias por escuchar',
  'gracias por su atencion',
  'gracias por su atención',
]);

const YOUTUBE_OUTRO_SUBSTRINGS = [
  'gracias por ver',
  'muchas gracias por ver',
  'subtitulos por',
  'subtítulos por',
  'subtitulos realizados',
  'subtítulos realizados',
  'subtitulado por',
  'amara org',
  'amara.org',
  'suscribete al canal',
  'suscríbete al canal',
  'suscribete a mi canal',
  'suscríbete a mi canal',
  'like y suscribete',
  'like y suscríbete',
  'no olvides suscribirte',
  'nos vemos en el proximo video',
  'nos vemos en el próximo vídeo',
  'hasta el proximo video',
  'hasta el próximo vídeo',
  'thanks for watching',
  'thank you for watching',
  'conversacion espontanea en espanol',
  'conversación espontánea en español',
];

export function isHallucinatedSpeech(rawText, options = {}) {
  if (!rawText || !rawText.trim()) return true;
  const norm = rawText.toLowerCase().replace(/[^\w\sáéíóúüñ]/g, '').trim().replace(/\s+/g, ' ');
  if (!norm) return true;
  const words = norm.split(' ').filter(Boolean);
  if (words.length >= 4 && new Set(words).size === 1) return true;
  if (EXACT_HALLUCINATIONS.has(norm)) return true;
  if (YOUTUBE_OUTRO_SUBSTRINGS.some(sub => norm.includes(sub))) return true;

  const noSpeechProb = Number(options?.noSpeechProb ?? 0);
  const avgLogprob = Number(options?.avgLogprob ?? 0);
  const silenceConfirmed = Boolean(options?.silenceConfirmed)
    || noSpeechProb > 0.35
    || (noSpeechProb > 0.18 && avgLogprob < -0.7);

  if (silenceConfirmed) {
    if (SILENCE_EXACT_HALLUCINATIONS.has(norm)) return true;
    if (words.includes('gracias') && words.every(w => SILENCE_GRACIAS_WORDS.has(w))) return true;
    if (/^(thank you|thanks|thanks a lot|thank you very much|thank you so much)$/i.test(norm)) return true;
  }
  return false;
}

export function stripHallucinatedSpeech(rawText, options = {}) {
  if (!rawText || !rawText.trim() || isHallucinatedSpeech(rawText, options)) return '';
  let text = rawText.trim();
  const clauses = text.split(/(?<=[.?!…])\s+/);
  if (clauses.length > 1) {
    const kept = clauses.map(c => c.trim()).filter(c => c && !isHallucinatedSpeech(c, options));
    text = kept.join(' ').trim();
    if (!text || isHallucinatedSpeech(text, options)) return '';
  }
  text = text.replace(/(\?)\s*,\s*(?:muchas\s+|much[ií]simas\s+|mil\s+)?gracias[.!¡]*$/i, '$1').trim();
  return isHallucinatedSpeech(text, options) ? '' : text;
}

export function createAdaptiveVad({
  baseVoiceLevel = VOICE_LEVEL,
  baseQuietLevel = QUIET_LEVEL,
  windowSize = 180,
} = {}) {
  const history = [];
  let calibratedFloor = 0;

  return {
    update(level, isActive = false) {
      const lv = Math.max(0, Math.min(100, Number(level) || 0));
      history.push(lv);
      if (history.length > windowSize) history.shift();

      if (history.length >= 8) {
        const sorted = [...history].sort((a, b) => a - b);
        const p20 = sorted[Math.floor(sorted.length * 0.20)];
        const p85 = sorted[Math.floor(sorted.length * 0.85)];
        const spread = p85 - p20;
        // Fast lock-on during steady startup background noise (low dynamic spread),
        // and smooth tracking of inter-syllabic / pause valleys during conversation.
        if (history.length <= 24 && !isActive && sorted[0] > baseQuietLevel && spread <= 10) {
          calibratedFloor = Math.min(36, p20);
        } else if (p20 <= calibratedFloor) {
          calibratedFloor = calibratedFloor * 0.80 + p20 * 0.20;
        } else {
          const rate = isActive ? 0.02 : 0.08;
          calibratedFloor = Math.min(36, calibratedFloor * (1 - rate) + p20 * rate);
        }
      }

      const voiceThreshold = Math.min(
        48,
        Math.max(baseVoiceLevel, Math.round(calibratedFloor * 1.55 + 7)),
      );
      const quietThreshold = Math.min(
        voiceThreshold - 3,
        Math.max(baseQuietLevel, Math.round(calibratedFloor * 1.20 + 3)),
      );
      return {
        noiseFloor: calibratedFloor,
        voiceThreshold,
        quietThreshold,
        isVoice: lv >= voiceThreshold,
        isQuiet: lv <= quietThreshold,
      };
    },
  };
}

function acousticOptionsFromResult(result) {
  const segments = Array.isArray(result?.segments) ? result.segments : [];
  if (!segments.length) return {};
  const noSpeechProb = segments.reduce((sum, s) => sum + Number(s?.no_speech_prob ?? 0), 0) / segments.length;
  const avgLogprob = segments.reduce((sum, s) => sum + Number(s?.avg_logprob ?? 0), 0) / segments.length;
  return { noSpeechProb, avgLogprob };
}

const SPANISH_STOPWORDS = new Set([
  'a', 'al', 'de', 'del', 'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas',
  'y', 'o', 'u', 'e', 'en', 'con', 'por', 'para', 'que', 'qué', 'es', 'se', 'me',
  'te', 'le', 'lo', 'mi', 'tu', 'su', 'ya', 'no', 'si', 'sí',
]);

const ENGLISH_STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for', 'of',
  'with', 'by', 'is', 'am', 'are', 'was', 'were', 'be', 'it', 'this', 'that',
  'my', 'your', 'our', 'me', 'you', 'we', 'so', 'no', 'yes',
]);

function significantWords(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\w\sáéíóúüñ]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length >= 2 && !SPANISH_STOPWORDS.has(w) && !ENGLISH_STOPWORDS.has(w));
}

export function reconcileLiveAndFinalResult(finalResult, fallbackLiveText = '', sttLang = 'es-ES') {
  const liveClean = stripHallucinatedSpeech(fallbackLiveText || '');
  if (!liveClean) return finalResult;
  const unknownLabel = unidentifiedSpeakerLabel(sttLang);

  const filterOpts = acousticOptionsFromResult(finalResult);
  const cleanedTurns = Array.isArray(finalResult?.turns) && finalResult.turns.length
    ? finalResult.turns
        .map(t => ({ ...t, text: stripHallucinatedSpeech(t?.text || '', filterOpts) }))
        .filter(t => t.text)
    : [];
  const finalText = stripHallucinatedSpeech(
    cleanedTurns.length ? cleanedTurns.map(t => t.text).join(' ') : (finalResult?.text || ''),
    filterOpts,
  );

  if (!finalText) {
    return {
      ...(finalResult || {}),
      text: liveClean,
      turns: [{ text: liveClean, speaker: null, speaker_label: unknownLabel }],
      diarization: finalResult?.diarization && finalResult.diarization !== 'unavailable'
        ? finalResult.diarization
        : 'unavailable',
      recoveredFromLive: true,
    };
  }

  const liveSentences = liveClean.split(/(?<=[.?!…])\s+/).map(s => s.trim()).filter(Boolean);
  if (liveSentences.length >= 2) {
    const finalWordsSet = new Set(significantWords(finalText));
    const missingLeading = [];
    for (const s of liveSentences) {
      const sig = significantWords(s);
      if (sig.length >= 2 && sig.every(w => !finalWordsSet.has(w))) {
        missingLeading.push(s);
      } else {
        break;
      }
    }
    const missingTrailing = [];
    for (let i = liveSentences.length - 1; i >= missingLeading.length; i -= 1) {
      const s = liveSentences[i];
      const sig = significantWords(s);
      if (sig.length >= 2 && sig.every(w => !finalWordsSet.has(w))) {
        missingTrailing.unshift(s);
      } else {
        break;
      }
    }
    if (missingLeading.length > 0 || missingTrailing.length > 0) {
      const mergedText = [...missingLeading, finalText, ...missingTrailing].join(' ').trim();
      const mergedTurns = cleanedTurns.length
        ? cleanedTurns.map((t, idx) => {
            let txt = t.text;
            if (idx === 0 && missingLeading.length) txt = `${missingLeading.join(' ')} ${txt}`.trim();
            if (idx === cleanedTurns.length - 1 && missingTrailing.length) txt = `${txt} ${missingTrailing.join(' ')}`.trim();
            return { ...t, text: txt };
          })
        : [{ text: mergedText, speaker: null, speaker_label: unknownLabel }];
      return {
        ...(finalResult || {}),
        text: mergedText,
        turns: mergedTurns,
        recoveredFromLive: true,
      };
    }
  }

  return finalResult;
}

export function normalizeSttLocale(sttLang = 'es-ES') {
  const raw = String(sttLang || '').trim();
  if (!raw || /^es$/i.test(raw) || /^es[-_]es$/i.test(raw)) return 'es-ES';
  if (/^en$/i.test(raw) || /^en[-_]us$/i.test(raw)) return 'en-US';
  return raw;
}

export function advanceWordStream(visibleWords = [], targetText = '') {
  const targetWords = String(targetText || '').trim().split(/\s+/).filter(Boolean);
  if (!targetWords.length) return [];
  const prevCount = Array.isArray(visibleWords) ? visibleWords.length : 0;
  if (targetWords.length <= prevCount) {
    return targetWords;
  }
  const backlog = targetWords.length - prevCount;
  const step = backlog > 10 ? 3 : backlog > 5 ? 2 : 1;
  return targetWords.slice(0, Math.min(targetWords.length, prevCount + step));
}

// Session-scoped listening intent: the mic opens by default in Conversation view.
// Auto-resume (after TTS, tab switches, remounts) follows this intent; an explicit
// stop clears it for the rest of the page session until the user taps Listen again.
let sessionListenIntent = true;

export function hasSessionListenIntent() {
  return sessionListenIntent;
}

export function useSpeechRecognition({ onSpeechCompleted, onSpeechActivity, autoTriggerDelay = 1000,
  sttMode = 'whisper', sttLang = 'es-ES', suspended = false, autoListen = false }) {
  const normalizedSttLang = normalizeSttLocale(sttLang);
  const [isListening, setIsListening] = useState(() => Boolean(autoListen) && sessionListenIntent);
  const [prevAutoListen, setPrevAutoListen] = useState(autoListen);
  const [transcript, setTranscript] = useState('');
  const [interimTranscript, setInterimTranscript] = useState('');
  const [streamingWords, setStreamingWords] = useState([]);
  const [turnReveal, setTurnReveal] = useState({ seq: 0, preRevealedWords: 0 });
  const [turns, setTurns] = useState([]);
  const [audioLevel, setAudioLevel] = useState(0);
  const [isSpeechDetected, setIsSpeechDetected] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [error, setError] = useState(null);
  const [diarization, setDiarization] = useState('unknown');

  if (autoListen !== prevAutoListen) {
    setPrevAutoListen(autoListen);
    setIsListening(Boolean(autoListen) && sessionListenIntent);
    if (autoListen) setError(null);
  }

  const config = useRef({ onSpeechCompleted, onSpeechActivity, autoTriggerDelay, sttMode, sttLang: normalizedSttLang, suspended });
  useEffect(() => {
    config.current = { onSpeechCompleted, onSpeechActivity, autoTriggerDelay, sttMode, sttLang: normalizedSttLang, suspended };
  });

  const desired = useRef(Boolean(autoListen) && sessionListenIntent);
  const generation = useRef(0);
  const session = useRef(newSession());
  const capture = useRef(null);
  const queue = useRef(Promise.resolve());
  const pending = useRef(0);
  const controllers = useRef(new Set());
  const mounted = useRef(true);
  const prevSttConfig = useRef({ sttMode, sttLang: normalizedSttLang });
  const interimTargetRef = useRef('');
  const interimClaimedByQueueRef = useRef(false);
  const visibleWordsRef = useRef([]);
  const pacerTimerRef = useRef(null);
  // Segments enqueued before a playback pause must not trigger suggestions, but later
  // segments in the same listening epoch must (the epoch survives playback pauses).
  const segmentSeqRef = useRef(0);
  const suppressUpToSeqRef = useRef(0);
  const isWebSpeechSupported = typeof window !== 'undefined' && Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);

  const stopWordPacer = useCallback(() => {
    if (pacerTimerRef.current) {
      clearInterval(pacerTimerRef.current);
      pacerTimerRef.current = null;
    }
  }, []);

  const clearLiveInterim = useCallback(() => {
    stopWordPacer();
    interimTargetRef.current = '';
    interimClaimedByQueueRef.current = false;
    visibleWordsRef.current = [];
    setInterimTranscript('');
    setStreamingWords([]);
  }, [stopWordPacer]);

  const scheduleInterimTarget = useCallback((nextTargetText) => {
    const cleanTarget = String(nextTargetText || '').trim();
    interimTargetRef.current = cleanTarget;
    if (!cleanTarget) {
      clearLiveInterim();
      return;
    }
    interimClaimedByQueueRef.current = false;

    const tick = () => {
      const nextWords = advanceWordStream(visibleWordsRef.current, interimTargetRef.current);
      const prevLen = visibleWordsRef.current.length;
      visibleWordsRef.current = nextWords;
      setInterimTranscript(nextWords.join(' '));
      setStreamingWords(
        nextWords.map((word, idx) => ({
          key: `${idx}-${word}`,
          word,
          isFresh: idx >= Math.max(0, prevLen - 1) && idx >= nextWords.length - 2,
        })),
      );
      const targetCount = interimTargetRef.current.trim().split(/\s+/).filter(Boolean).length;
      if (nextWords.length >= targetCount) {
        stopWordPacer();
      }
    };

    // Reveal the next word immediately on arrival, then pace remaining words every 48ms
    tick();
    const targetCount = cleanTarget.split(/\s+/).filter(Boolean).length;
    if (visibleWordsRef.current.length < targetCount && !pacerTimerRef.current) {
      pacerTimerRef.current = setInterval(tick, 48);
    }
  }, [clearLiveInterim, stopWordPacer]);

  const deliver = useCallback((result, metadata = {}) => {
    const unknownLabel = unidentifiedSpeakerLabel(config.current.sttLang);
    const isManual = Boolean(metadata.manual || metadata.automatic === false);
    if (isManual) {
      const manualText = (result?.text || '').trim();
      if (!manualText) return;
      setError(null);
      const manualTurns = Array.isArray(result?.turns) && result.turns.length
        ? result.turns.map(t => ({ ...t, text: (t?.text || '').trim() })).filter(t => t.text)
        : [{ text: manualText, speaker: null, speaker_label: unknownLabel }];
      clearLiveInterim();
      setTurnReveal(prev => ({ seq: prev.seq + 1, preRevealedWords: 0 }));
      setTranscript(manualText);
      setTurns(manualTurns);
      setDiarization(result?.diarization || 'unavailable');
      config.current.onSpeechCompleted?.(manualText, { ...metadata, turns: manualTurns });
      return;
    }

    const filterOpts = acousticOptionsFromResult(result);
    const cleanedTurns = Array.isArray(result.turns) && result.turns.length
      ? result.turns
          .map(t => ({ ...t, text: stripHallucinatedSpeech(t?.text || '', filterOpts) }))
          .filter(t => t.text)
      : [];
    const text = stripHallucinatedSpeech(
      cleanedTurns.length ? cleanedTurns.map(t => t.text).join(' ') : (result.text || ''),
      filterOpts,
    );
    if (!text) return false;
    const alreadyShownWords = visibleWordsRef.current.length;
    setError(null);
    const nextTurns = cleanedTurns.length
      ? cleanedTurns
      : [{ text, speaker: null, speaker_label: unknownLabel }];
    clearLiveInterim();
    setTurnReveal(prev => ({ seq: prev.seq + 1, preRevealedWords: alreadyShownWords }));
    setTranscript(text);
    setTurns(nextTurns);
    setDiarization(result.diarization || 'unavailable');
    config.current.onSpeechCompleted?.(text, { ...metadata, turns: nextTurns });
    return true;
  }, [clearLiveInterim]);

  const teardownCapture = useCallback((discard = true, extraMeta = {}) => {
    const current = capture.current;
    capture.current = null;
    if (!current) return;
    current.closed = true;
    current.discard = discard;
    current.extraMeta = extraMeta;
    clearInterval(current.meterInterval);
    clearTimeout(current.timer);
    current.resumeCleanup?.();
    current.segment?.interimController?.abort();
    const unclaimedInterim = interimClaimedByQueueRef.current ? '' : interimTargetRef.current;
    if (!discard && current.segment && !current.segment.liveText && unclaimedInterim) {
      current.segment.liveText = unclaimedInterim;
      interimClaimedByQueueRef.current = true;
    }
    const browserPending = stripHallucinatedSpeech(current.text || current.liveText || '');
    if (!discard && current.recognition && browserPending) {
      current.text = '';
      current.liveText = '';
      deliver({ text: browserPending }, { automatic: true, ...extraMeta });
    } else if (!discard && !current.recognition && current.recorder?.state !== 'recording') {
      const segFallback = stripHallucinatedSpeech(current.segment?.liveText || unclaimedInterim || '');
      if (segFallback) {
        interimClaimedByQueueRef.current = true;
        deliver(
          { text: segFallback, diarization: 'unavailable' },
          { automatic: true, recoveredFromLive: true, capturedAt: current.segment?.capturedAt, ...extraMeta },
        );
      }
    } else if (discard) {
      clearLiveInterim();
    }
    current.recognition?.abort();
    if (current.recorder?.state === 'recording') current.recorder.stop();
    current.stream?.getTracks().forEach(track => track.stop());
    current.context?.close().catch(() => {});
  }, [clearLiveInterim, deliver]);

  const dispose = useCallback((discard = true, extraMeta = {}) => {
    teardownCapture(discard, extraMeta);
    setAudioLevel(0);
    setIsSpeechDetected(false);
  }, [teardownCapture]);

  const abortInFlight = useCallback(() => {
    generation.current += 1;
    controllers.current.forEach(controller => controller.abort());
    controllers.current.clear();
    pending.current = 0;
    queue.current = Promise.resolve();
  }, []);

  const invalidate = useCallback(() => {
    abortInFlight();
    setIsTranscribing(false);
  }, [abortInFlight]);

  const enqueue = useCallback((blob, epoch, metadata) => {
    if (epoch !== generation.current) return;
    segmentSeqRef.current += 1;
    const seq = segmentSeqRef.current;
    const fallbackLiveText = stripHallucinatedSpeech(metadata?.liveText || '');
    if (blob.size < 1000) {
      if (fallbackLiveText) {
        const effectiveMeta = seq <= suppressUpToSeqRef.current
          ? { ...metadata, suppressSuggestions: true, recoveredFromLive: true }
          : { ...metadata, recoveredFromLive: true };
        deliver({ text: fallbackLiveText, diarization: 'unavailable' }, effectiveMeta);
      }
      return;
    }
    const sessionId = session.current;
    const language = config.current.sttLang;
    pending.current += 1;
    setIsTranscribing(true);

    // Start network upload & STT immediately in parallel so subsequent phrases
    // do not wait for prior HTTP requests before beginning transcription.
    const controller = new AbortController();
    controllers.current.add(controller);
    const timeout = setTimeout(() => controller.abort(), 60000);
    const requestPromise = transcribeAudioBlob(blob, language, sessionId, controller.signal).then(
      result => ({ ok: true, result }),
      err => ({ ok: false, err }),
    );

    // Preserve strict chronological delivery order across phrases.
    queue.current = queue.current.then(async () => {
      let delivered = false;
      try {
        if (epoch !== generation.current || !mounted.current) return;
        const outcome = await requestPromise;
        if (epoch !== generation.current || !mounted.current) return;
        const effectiveMeta = seq <= suppressUpToSeqRef.current
          ? { ...metadata, suppressSuggestions: true }
          : metadata;
        if (outcome.ok) {
          const reconciled = reconcileLiveAndFinalResult(outcome.result, fallbackLiveText, language);
          delivered = Boolean(deliver(reconciled, effectiveMeta));
        } else if (fallbackLiveText) {
          delivered = Boolean(
            deliver(
              { text: fallbackLiveText, diarization: 'unavailable' },
              { ...effectiveMeta, recoveredFromLive: true },
            ),
          );
        } else {
          const err = outcome.err;
          setError(err?.name === 'AbortError'
            ? sttMsg(language, 'stt.error.timeout') : (err?.message || sttMsg(language, 'stt.error.generic')));
        }
      } finally {
        clearTimeout(timeout);
        controllers.current.delete(controller);
        if (epoch === generation.current && mounted.current) {
          pending.current = Math.max(0, pending.current - 1);
          const stillPending = pending.current > 0;
          setIsTranscribing(stillPending);
          if (!delivered && !stillPending && !capture.current?.active) {
            clearLiveInterim();
          }
        }
      }
    });
  }, [clearLiveInterim, deliver]);

  const begin = useCallback(async () => {
    if (capture.current || !desired.current || config.current.suspended) return;
    const epoch = generation.current;
    const current = { closed: false, discard: false, voice: false, active: false, lastVoice: 0, voiceStart: 0 };
    capture.current = current;
    try {
      if (config.current.sttMode === 'browser') {
        const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!Recognition) throw new Error(sttMsg(config.current.sttLang, 'stt.error.browserUnsupported'));
        const recognition = new Recognition();
        current.recognition = recognition;
        recognition.continuous = true;
        recognition.interimResults = true;
        recognition.lang = config.current.sttLang;
        current.text = '';
        recognition.onresult = event => {
          if (current.closed) return;
          config.current.onSpeechActivity?.();
          clearTimeout(current.timer);
          let interim = '';
          for (let i = event.resultIndex; i < event.results.length; i += 1) {
            if (event.results[i].isFinal) current.text += ` ${event.results[i][0].transcript}`;
            else interim += event.results[i][0].transcript;
          }
          const candidateInterim = stripHallucinatedSpeech(interim || current.text);
          if (candidateInterim) current.liveText = candidateInterim;
          scheduleInterimTarget(candidateInterim);
          setIsSpeechDetected(Boolean(candidateInterim));
          current.timer = setTimeout(() => {
            if (current.closed) return;
            setIsSpeechDetected(false);
            const finalBrowserText = (current.text || current.liveText || '').trim();
            if (finalBrowserText) deliver({ text: finalBrowserText }, { automatic: true });
            current.text = '';
            current.liveText = '';
          }, config.current.autoTriggerDelay);
        };
        recognition.onend = () => {
          if (!current.closed) { try { recognition.start(); } catch { /* A pending start can race onend. */ } }
        };
        recognition.onerror = event => {
          if (current.closed || event.error === 'no-speech') return;
          setError(sttMsg(config.current.sttLang, 'stt.error.browserFailed'));
          desired.current = false;
          setIsListening(false);
          dispose();
        };
        recognition.start();
        setDiarization('unavailable');
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
      if (current.closed || epoch !== generation.current || !desired.current || config.current.suspended) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      current.stream = stream;
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      current.context = new AudioCtx();
      const analyser = current.context.createAnalyser();
      analyser.fftSize = 512;
      current.context.createMediaStreamSource(stream).connect(analyser);
      const samples = new Uint8Array(analyser.fftSize);
      const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg', 'audio/mp4'].find(type => MediaRecorder.isTypeSupported(type));

      const rotate = reason => {
        const prevRecorder = current.recorder;
        const prevSegment = current.segment;
        if (!prevRecorder || prevRecorder.state !== 'recording') return;
        if (prevSegment) {
          prevSegment.reason = reason;
          prevSegment.interimController?.abort();
          prevSegment.interimController = null;
          if (reason === 'idle') {
            prevSegment.voice = false;
            prevSegment.liveText = '';
          } else {
            if (!prevSegment.liveText && !interimClaimedByQueueRef.current && interimTargetRef.current) {
              prevSegment.liveText = interimTargetRef.current;
            }
            if (prevSegment.liveText) {
              interimClaimedByQueueRef.current = true;
            }
          }
        }
        current.liveText = '';
        // Start recording the next segment BEFORE stopping the previous one
        // so zero audio is dropped if the next phrase begins during rotation.
        if (!current.closed) record();
        prevRecorder.stop();
      };
      const record = () => {
        if (current.closed) return;
        const segment = {
          chunks: [],
          voice: Boolean(current.active),
          reason: 'pause',
          // Wall-clock capture time so late transcriptions can be ordered before
          // replies the user spoke after this segment was recorded.
          capturedAt: Date.now(),
          liveText: '',
          lastInterimAt: 0,
          interimInFlight: false,
          interimController: null,
        };
        const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
        current.recorder = recorder;
        current.segment = segment;
        current.voice = segment.voice;
        current.started = performance.now();
        if (current.active) current.activeStart = current.started;
        recorder.ondataavailable = event => { if (event.data?.size) segment.chunks.push(event.data); };
        recorder.onstop = () => {
          const hasVoice = segment.voice;
          const fallbackText = stripHallucinatedSpeech(segment.liveText || '');
          const reason = segment.reason || 'pause';
          const discard = current.discard;
          const extraMeta = current.extraMeta || {};
          if (!current.closed && current.recorder === recorder) record();
          if ((hasVoice || fallbackText) && !discard && segment.chunks.length > 0) {
            if (pending.current >= 8) {
              setError(sttMsg(config.current.sttLang, 'stt.error.queueOverloaded'));
              desired.current = false;
              setIsListening(false);
              dispose();
            } else {
              enqueue(
                new Blob(segment.chunks, { type: recorder.mimeType }),
                epoch,
                { automatic: true, boundary: reason, liveText: fallbackText, capturedAt: segment.capturedAt, ...extraMeta },
              );
            }
          } else if (fallbackText && !discard) {
            deliver(
              { text: fallbackText, diarization: 'unavailable' },
              { automatic: true, boundary: reason, recoveredFromLive: true, capturedAt: segment.capturedAt, ...extraMeta },
            );
          }
        };
        recorder.onerror = () => {
          setError(sttMsg(config.current.sttLang, 'stt.error.recorderFailed'));
          desired.current = false;
          setIsListening(false);
          dispose();
        };
        recorder.start(150);
      };
      // Start recording first; never block on AudioContext.resume(): outside a user
      // gesture (this runs from an effect) autoplay policy can leave it pending forever.
      record();
      const tryResume = () => {
        if (current.closed || !current.context || current.context.state === 'running') return;
        current.context.resume?.().catch(() => {});
      };
      tryResume();
      if (current.context.state !== 'running' && typeof window !== 'undefined') {
        const onGesture = () => {
          tryResume();
          if (current.context?.state === 'running') current.resumeCleanup?.();
        };
        const gestureEvents = ['pointerdown', 'keydown', 'touchend'];
        gestureEvents.forEach(type => window.addEventListener(type, onGesture, { capture: true, passive: true }));
        current.resumeCleanup = () => {
          gestureEvents.forEach(type => window.removeEventListener(type, onGesture, true));
          current.resumeCleanup = null;
        };
        current.context.addEventListener?.('statechange', () => {
          if (current.context?.state === 'running') current.resumeCleanup?.();
        });
      }
      const vadTracker = createAdaptiveVad();
      const meter = () => {
        if (current.closed) return;
        analyser.getByteTimeDomainData(samples);
        const rms = Math.sqrt(samples.reduce((sum, sample) => sum + ((sample - 128) / 128) ** 2, 0) / samples.length);
        const level = Math.min(100, Math.round(rms * 360));
        const vad = vadTracker.update(level, current.active || Boolean(current.voiceStart));
        const now = performance.now();
        if (
          now - (current.lastLevelTime || 0) >= 90 &&
          (Math.abs(level - (current.lastReportedLevel ?? -10)) >= 3 || (level === 0 && (current.lastReportedLevel || 0) !== 0))
        ) {
          current.lastLevelTime = now;
          current.lastReportedLevel = level;
          setAudioLevel(level);
        }
        if (vad.isVoice) {
          if (!current.voiceStart) current.voiceStart = now;
          current.lastVoice = now;
          if (now - current.voiceStart >= MIN_VOICE_DURATION_MS) {
            if (current.segment) current.segment.voice = true;
            current.voice = true;
            if (!current.active) {
              current.active = true;
              current.activeStart = current.voiceStart || now;
              setIsSpeechDetected(true);
              config.current.onSpeechActivity?.();
            }
          }
        } else {
          if (!current.active && (vad.isQuiet || now - current.lastVoice > 120)) {
            current.voiceStart = 0;
          }
          const silenceDuration = now - current.lastVoice;
          const activeDuration = current.active ? (now - (current.activeStart || current.started)) : 0;
          const hitFullPause = silenceDuration >= config.current.autoTriggerDelay;
          const hitSoftLimitBreath = activeDuration >= SOFT_LIMIT_MS && silenceDuration >= 220;
          if (current.active && (hitFullPause || hitSoftLimitBreath)) {
            current.active = false;
            current.activeStart = 0;
            current.voiceStart = 0;
            setIsSpeechDetected(false);
            rotate(hitFullPause ? 'pause' : 'soft_limit');
          }
        }
        if (current.active) {
          const activeElapsed = now - (current.activeStart || current.started);
          const seg = current.segment;
          if (
            seg &&
            !seg.interimInFlight &&
            pending.current === 0 &&
            activeElapsed >= 650 &&
            now - seg.lastInterimAt >= 700 &&
            seg.chunks.length >= 3
          ) {
            const snapBlob = new Blob(seg.chunks, { type: current.recorder?.mimeType || mimeType || 'audio/webm' });
            if (snapBlob.size >= 900) {
              seg.lastInterimAt = now;
              seg.interimInFlight = true;
              const interimCtrl = new AbortController();
              seg.interimController = interimCtrl;
              transcribeAudioLive(snapBlob, config.current.sttLang, interimCtrl.signal)
                .then(res => {
                  if (current.closed || current.segment !== seg || epoch !== generation.current || !mounted.current) return;
                  if (res?.busy) return;
                  const cleaned = stripHallucinatedSpeech(res?.text || '', acousticOptionsFromResult(res));
                  if (cleaned) {
                    seg.liveText = cleaned;
                    current.liveText = cleaned;
                    scheduleInterimTarget(cleaned);
                  }
                })
                .finally(() => {
                  if (seg.interimController === interimCtrl) seg.interimController = null;
                  seg.interimInFlight = false;
                });
            }
          }
          if (activeElapsed >= MAX_RECORDING_MS) {
            current.activeStart = now;
            rotate('limit');
          }
        } else if (!current.voiceStart && now - current.started >= IDLE_RESET_MS) {
          rotate('idle');
        }
      };
      meter();
      current.meterInterval = setInterval(meter, 50);
    } catch (err) {
      if (!current.closed && epoch === generation.current) {
        const lang = config.current.sttLang;
        setError(err.name === 'NotAllowedError'
          ? sttMsg(lang, 'stt.error.micDenied')
          : err.name === 'NotFoundError'
            ? sttMsg(lang, 'stt.error.micNotFound')
            : err.name === 'NotReadableError'
              ? sttMsg(lang, 'stt.error.micBusy')
              : sttMsg(lang, 'stt.error.micGeneric'));
        desired.current = false;
        setIsListening(false);
        dispose();
      }
    }
  }, [deliver, dispose, enqueue, scheduleInterimTarget]);

  const startListening = useCallback(() => {
    // Any start goes through a user action (Listen button / toggle).
    sessionListenIntent = true;
    if (desired.current) return;
    desired.current = true;
    setIsListening(true);
    setError(null);
    begin();
  }, [begin]);

  /**
   * Stop capturing. Pending audio is still transcribed and delivered.
   * options.suppressSuggestions: deliver pending/queued segments without triggering suggestions.
   * options.explicit: the user pressed Stop — also clears the session auto-resume intent.
   * Without `explicit`, auto-resume (e.g. returning to the Conversation tab) is kept.
   */
  const stopListening = useCallback((options) => {
    const opts = options && typeof options === 'object' && !('nativeEvent' in options) ? options : {};
    if (opts.explicit) sessionListenIntent = false;
    desired.current = false;
    setIsListening(false);
    if (opts.suppressSuggestions) {
      suppressUpToSeqRef.current = segmentSeqRef.current;
      dispose(false, { suppressSuggestions: true, pausedAt: Date.now() });
    } else {
      dispose(false);
    }
  }, [dispose]);

  const pauseForPlayback = useCallback(() => {
    // The user is replying. Segments already queued for transcription keep running
    // (they are the partner's words) and still arrive in chronological order; they are
    // only marked suppressSuggestions. The in-progress recording is flushed the same way,
    // keeping any unclaimed live interim text as its fallback (flushedLive: true).
    // Each delivery carries capturedAt so App orders it before the user's reply.
    suppressUpToSeqRef.current = segmentSeqRef.current;
    dispose(false, { suppressSuggestions: true, flushedLive: true, pausedAt: Date.now() });
    clearLiveInterim();
  }, [clearLiveInterim, dispose]);

  useEffect(() => {
    if (suspended) {
      teardownCapture(false, { suppressSuggestions: true });
    } else {
      const timer = setTimeout(() => { if (desired.current) begin(); }, 220);
      return () => clearTimeout(timer);
    }
  }, [suspended, begin, teardownCapture]);

  useEffect(() => {
    if (prevSttConfig.current.sttMode === sttMode && prevSttConfig.current.sttLang === normalizedSttLang) {
      return;
    }
    prevSttConfig.current = { sttMode, sttLang: normalizedSttLang };
    abortInFlight();
    teardownCapture();
    if (desired.current) {
      const timer = setTimeout(() => { if (desired.current) begin(); }, 0);
      return () => clearTimeout(timer);
    }
  }, [sttMode, normalizedSttLang, begin, abortInFlight, teardownCapture]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      desired.current = false;
      stopWordPacer();
      abortInFlight();
      teardownCapture();
    };
  }, [abortInFlight, stopWordPacer, teardownCapture]);

  // Only entering/leaving conversation changes the listening intent. Playback
  // and transcription must not undo an explicit press of Detener escucha.
  useEffect(() => {
    if (autoListen) {
      // Respect an explicit stop made earlier in this session.
      if (!sessionListenIntent) return undefined;
      desired.current = true;
      const timer = setTimeout(() => { if (desired.current) begin(); }, 0);
      return () => clearTimeout(timer);
    }
    desired.current = false;
    teardownCapture(false);
    return undefined;
  }, [autoListen, begin, teardownCapture]);

  const resetConversation = useCallback(() => {
    invalidate();
    dispose();
    session.current = newSession();
    setTranscript('');
    clearLiveInterim();
    setTurns([]);
    setError(null);
    setDiarization('unknown');
    if (desired.current) begin();
  }, [begin, clearLiveInterim, dispose, invalidate]);

  return {
    isListening,
    transcript,
    interimTranscript: suspended ? '' : interimTranscript,
    streamingWords: suspended ? [] : streamingWords,
    turnReveal,
    turns,
    diarization,
    audioLevel: isListening && !suspended ? audioLevel : 0,
    isSpeechDetected: isListening && !suspended ? isSpeechDetected : false,
    isTranscribing: suspended ? false : isTranscribing,
    error,
    isWebSpeechSupported,
    startListening,
    stopListening,
    pauseForPlayback,
    resetConversation,
    toggleListening: () => (desired.current ? stopListening({ explicit: true }) : startListening()),
    simulateSpeech: text => deliver({ text }, { automatic: false, manual: true }),
    clearTranscript: () => { setTranscript(''); clearLiveInterim(); setTurns([]); },
    // Show a user-corrected partner turn without re-delivering it (no new history entry).
    replaceTranscript: (text) => {
      const clean = String(text || '').trim();
      if (!clean) return;
      clearLiveInterim();
      setTranscript(clean);
      setTurns([{ text: clean, speaker: null, speaker_label: unidentifiedSpeakerLabel(config.current.sttLang) }]);
    },
  };
}
