import { AGENT_ENABLED } from './features';
import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { CommunicationBoard } from './components/CommunicationBoard';
import { SettingsModal } from './components/SettingsModal';
import { OnboardingModal } from './components/OnboardingModal';
import { WelcomeVideoModal } from './components/WelcomeVideoModal';
import { LanguageStartupModal } from './components/LanguageStartupModal';
import {
  shouldShowOnboarding,
  shouldShowWelcomeVideo,
  markWelcomeVideoSeen,
  markOnboardingSkippedIfUnseen,
} from './utils/onboarding';
import { ContextModal } from './components/ContextModal';
import {
  findTopicPictogram,
  getCoreStrip,
  getQuickPhrases,
  getVocabulary,
  isDefaultQuickPhrases,
} from './components/vocabulary';
import { personalForm } from './utils/spanish';
import {
  LANGUAGE_STORAGE_KEY,
  LanguageProvider,
  appLangToLocale,
  normalizeAppLang,
  t as translate,
} from './i18n';
import {
  CURSOR_STILLNESS_MS,
  POST_AUTO_SWAP_GUARD_MS,
  areSuggestionSetsEqual,
  evaluateAutoUpdatePolicy,
  shouldAbsorbAccidentalTap,
} from './utils/autoModeGuard';

import { useTTS } from './hooks/useTTS';
import { useSpeechRecognition } from './hooks/useSpeechRecognition';
import {
  getSmartSuggestions,
  fetchCuratedVoices,
  logConversationTurn,
  fetchAgentState,
  processAgentMessage,
  setAgentLight,
  addAgentCalendarEvent,
  deleteAgentCalendarEvent,
} from './services/api';


/* oxlint-disable-next-line react/only-export-components */
export function getDefaultFastVoiceId(grammaticalForm = 'masculine', voices = [], appLang = 'es') {
  const isFeminine = grammaticalForm === 'feminine';
  const english = normalizeAppLang(appLang) === 'en';
  const preferredNeural = english
    ? (isFeminine ? 'en-US-JennyNeural' : 'en-US-GuyNeural')
    : (isFeminine ? 'es-ES-ElviraNeural' : 'es-ES-AlvaroNeural');
  if (!Array.isArray(voices) || voices.length === 0 || voices.some((v) => v.id === preferredNeural)) {
    return preferredNeural;
  }
  const geminiFallback = isFeminine ? 'Aoede' : 'Puck';
  if (voices.some((v) => v.id === geminiFallback)) {
    return geminiFallback;
  }
  if (isFeminine && voices.some((v) => v.id === 'Kore')) {
    return 'Kore';
  }
  if (english) {
    const enNonCloned = voices.find(
      (v) => v.id !== 'qwen-clone' && v.id !== 'gemini-personal' && /^en(?:[-_]|$)/i.test(String(v.lang || '').trim())
    );
    if (enNonCloned) {
      return enNonCloned.id;
    }
  }
  const esEsNonCloned = voices.find(
    (v) => v.id !== 'qwen-clone' && v.id !== 'gemini-personal' && /^es[-_]es$/i.test(String(v.lang || '').trim())
  );
  if (esEsNonCloned) {
    return esEsNonCloned.id;
  }
  const nonCloned = voices.find((v) => v.id !== 'qwen-clone' && v.id !== 'gemini-personal');
  return nonCloned ? nonCloned.id : preferredNeural;
}

/* oxlint-disable-next-line react/only-export-components */
export function coalescePartnerTurnText(prevText = '', nextText = '') {
  const left = String(prevText || '').trim();
  const right = String(nextText || '').trim();
  if (!left) return right;
  if (!right) return left;

  const leftWords = left.split(/\s+/);
  const rightWords = right.split(/\s+/);
  const normWord = (w) => w.toLowerCase().replace(/[^\wáéíóúüñ]/g, '');

  const maxOverlap = Math.min(5, leftWords.length, rightWords.length);
  let overlap = 0;
  for (let k = maxOverlap; k >= 1; k -= 1) {
    let matches = true;
    for (let i = 0; i < k; i += 1) {
      const lw = normWord(leftWords[leftWords.length - k + i]);
      const rw = normWord(rightWords[i]);
      if (!lw || lw !== rw) {
        matches = false;
        break;
      }
    }
    if (matches) {
      overlap = k;
      break;
    }
  }

  const trimmedRight = rightWords.slice(overlap).join(' ').trim();
  return trimmedRight ? `${left} ${trimmedRight}` : left;
}

const DEFAULT_SETTINGS = {
  appLang: 'es',
  grammaticalForm: 'masculine',
  speakTiles: true,
  pictogramSize: 100,
  ttsMode: 'edge-tts', // 'edge-tts' (Fast neural / Qwen3-TTS server) | 'pocket' | 'browser'
  edgeVoiceId: 'es-ES-AlvaroNeural',
  qwenEngine: 'streaming', // 'streaming' | 'standard'
  browserVoiceURI: '',
  speechRate: 1.0,
  speechPitch: 1.0,
  preferredEngine: 'gemini', // 'gemini' | 'groq' | 'heuristic'
  tone: 'natural',
  responseGenerationMode: 'manual', // 'manual' (default: wait for generate button) | 'auto' (generate automatically)
  sttMode: 'whisper', // 'whisper' (Groq transcription) | 'browser'
  sttLang: 'es-ES',
  suggestionCount: 6,
  autoTriggerDelay: 1000,
  userContext: '',
  auditLogging: false,
};

function readStoredAppLang() {
  try {
    const raw = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    if (raw === 'es' || raw === 'en') return raw;
  } catch { /* Storage unavailable */ }
  return null;
}

const speakerLabels = import.meta.env.VITE_SPEAKER_LABELS !== 'false';

function preparationPhrases(form, appLang = 'es') {
  const vocab = getVocabulary(appLang);
  const defaultQuick = getQuickPhrases(appLang);
  const coreStrip = getCoreStrip(appLang);
  let quick = defaultQuick;
  let saved = [];
  try {
    const stored = JSON.parse(localStorage.getItem('vocalis_quick_phrases'));
    if (Array.isArray(stored) && !isDefaultQuickPhrases(stored)) {
      quick = stored.filter(item => typeof item?.text === 'string');
    }
  } catch { /* Use the built-in quick phrases. */ }
  try {
    const stored = JSON.parse(localStorage.getItem('vocalis_saved_phrases'));
    if (Array.isArray(stored)) saved = stored.filter(text => typeof text === 'string' && text.trim());
  } catch { /* No saved phrases yet. */ }
  const frequent = [...new Set([
    ...quick.map(item => item.text),
    ...coreStrip.map(item => item.text),
    ...vocab.needs.slice(0, 4).map(item => item.text),
    ...vocab.social.slice(0, 4).map(item => item.text),
  ].map(text => personalForm(text, form, appLang)))];
  const all = [...new Set([
    ...frequent,
    ...Object.values(vocab).flat().map(item => personalForm(item.text, form, appLang)),
    ...saved,
  ])];
  return { frequent, all };
}

export function App({ voiceAuthenticated = true, authRequired = false, onVoiceLogin, onLogout }) {
  const [needsLanguageChoice, setNeedsLanguageChoice] = useState(() => readStoredAppLang() === null);

  // Load saved settings or defaults
  const [settings, setSettings] = useState(() => {
    const storedLang = readStoredAppLang();
    try {
      const saved = localStorage.getItem('vocalis_settings');
      if (!saved) {
        const initLang = storedLang || 'es';
        const initLocale = appLangToLocale(initLang);
        return {
          ...DEFAULT_SETTINGS,
          appLang: initLang,
          sttLang: initLocale,
          edgeVoiceId: getDefaultFastVoiceId('masculine', [], initLang),
        };
      }
      const stored = JSON.parse(saved);
      delete stored.geminiApiKey;
      delete stored.groqApiKey;
      if (stored.autoTriggerDelay === 1500 || stored.autoTriggerDelay === 1800) {
        stored.autoTriggerDelay = 1000;
      }
      const resolvedAppLang = normalizeAppLang(storedLang || stored.appLang || 'es');
      const form = stored.grammaticalForm || 'masculine';
      const defaultFastVoice = getDefaultFastVoiceId(form, [], resolvedAppLang);
      const hasPersonalClone = Boolean(
        stored.voiceCloned && (stored.edgeVoiceId === 'qwen-clone' || stored.edgeVoiceId?.startsWith('voice_'))
      ) || Boolean(stored.edgeVoiceId?.startsWith('voice_'));
      const initialVoiceId = hasPersonalClone
        ? stored.edgeVoiceId
        : (stored.edgeVoiceId && stored.edgeVoiceId !== 'qwen-clone' && stored.edgeVoiceId !== 'gemini-personal' && stored.edgeVoiceId !== 'Puck')
        ? stored.edgeVoiceId
        : defaultFastVoice;
        const normalizedStoredSttLang = !stored.sttLang || /^es$/i.test(String(stored.sttLang).trim())
          ? appLangToLocale(resolvedAppLang)
          : stored.sttLang;
        return {
          ...DEFAULT_SETTINGS,
          ...stored,
          appLang: resolvedAppLang,
          sttLang: normalizedStoredSttLang,
          ttsMode: stored.ttsMode_v2 ? stored.ttsMode_v2 : (stored.ttsMode === 'browser' ? 'browser' : 'edge-tts'),
          edgeVoiceId: initialVoiceId,
          qwenEngine: stored.qwenEngine || 'streaming',
          preferredEngine: stored.preferredEngine_v2 ? stored.preferredEngine_v2 : 'gemini',
        responseGenerationMode: stored.responseGenerationMode_v2 ? (stored.responseGenerationMode_v2 === 'auto' ? 'auto' : 'manual') : 'manual',
        auditLogging: Boolean(stored.auditLogging),
      };
    } catch {
      // Corrupt settings JSON: fall back to defaults but keep the stored UI language.
      const fallbackLang = storedLang || 'es';
      return {
        ...DEFAULT_SETTINGS,
        appLang: fallbackLang,
        sttLang: appLangToLocale(fallbackLang),
        edgeVoiceId: getDefaultFastVoiceId('masculine', [], fallbackLang),
      };
    }
  });
  const appLang = normalizeAppLang(settings.appLang);
  const appLocale = appLangToLocale(appLang);
  const t = useCallback((key, params) => translate(appLang, key, params), [appLang]);
  const pocketReady = typeof Worker !== 'undefined' && typeof WebAssembly !== 'undefined';
  const activeSettings = {
    ...settings,
    appLang,
    ttsMode: settings.ttsMode === 'pocket' && !pocketReady ? 'edge-tts' : settings.ttsMode,
  };

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = appLang;
      document.title = translate(appLang, 'app.title');
      const descMeta = document.querySelector('meta[name="description"]');
      if (descMeta) descMeta.setAttribute('content', translate(appLang, 'app.description'));
    }
  }, [appLang]);

  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isWelcomeVideoOpen, setIsWelcomeVideoOpen] = useState(() => readStoredAppLang() !== null && shouldShowWelcomeVideo());
  const [isOnboardingOpen, setIsOnboardingOpen] = useState(() => readStoredAppLang() !== null && !shouldShowWelcomeVideo() && shouldShowOnboarding());
  const [tutorialStep, setTutorialStep] = useState(null);
  const tutorialReturnView = useRef('conversation');
  const [isContextOpen, setIsContextOpen] = useState(false);
  const [view, setView] = useState('conversation');
  const handleTutorialStep = useCallback((step) => {
    const stepId = step?.id || null;
    setTutorialStep(stepId);
    let nextView = step?.view || 'conversation';
    if (
      stepId === 'visual-planner' ||
      stepId?.startsWith('visual-planner') ||
      nextView === 'visual-planner'
    ) {
      nextView = 'planner-visual';
    } else if (
      stepId === 'guided-planner' ||
      stepId?.startsWith('guided-planner') ||
      nextView === 'guided-planner'
    ) {
      nextView = 'planner-guided';
    }
    setView(nextView);
    setIsSettingsOpen(Boolean(step?.settings));
  }, []);
  const closeSettings = useCallback(() => setIsSettingsOpen(false), []);
  const closeContext = useCallback(() => setIsContextOpen(false), []);
  const [edgeVoices, setEdgeVoices] = useState([]);
  const [clonedVoiceReady, setClonedVoiceReady] = useState(false);
  const [suggestions, setSuggestions] = useState([]);
  const [directYes, setDirectYes] = useState(() => translate(appLang, 'app.directYes'));
  const [directNo, setDirectNo] = useState(() => translate(appLang, 'app.directNo'));
  const suggestionRequest = useRef(0);
  const suggestionAbort = useRef(null);
  const [conversationStatus, setConversationStatus] = useState('');
  const [isLoadingSuggestions, setIsLoadingSuggestions] = useState(false);
  const [isBackgroundRefreshing, setIsBackgroundRefreshing] = useState(false);
  const [hasPendingUpdate, setHasPendingUpdate] = useState(false);
  const [previousSuggestions, setPreviousSuggestions] = useState(null);
  // After the user speaks, the reply set stays visible (for a follow-up, a repeat or
  // recovering from a mis-tap) but is "spent": the next partner turn replaces it at once.
  const [repliesSpent, setRepliesSpent] = useState(false);
  const [spokenReplies, setSpokenReplies] = useState([]);
  const repliesSpentRef = useRef(false);
  const [justAutoUpdated, setJustAutoUpdated] = useState(false);
  const [aiEngine, setAiEngine] = useState('client-offline');
  const [conversationTopics, setConversationTopics] = useState([]);
  const [activeTopic, setActiveTopic] = useState(null);
  const [activeTopicContext, setActiveTopicContext] = useState('');
  const [speakMode, setSpeakMode] = useState(false);
  const [agentLight, setAgentLightState] = useState({ state: 'off', color: 'green', brightness: 100 });
  const [calendarEvents, setCalendarEvents] = useState([]);
  const [agentActionLog, setAgentActionLog] = useState([]);
  const [lastAgentAction, setLastAgentAction] = useState(null);

  useEffect(() => {
    if (!AGENT_ENABLED) return;
    fetchAgentState().then((state) => {
      if (state) {
        if (state.light) setAgentLightState(state.light);
        if (Array.isArray(state.calendar_events)) setCalendarEvents(state.calendar_events);
        if (Array.isArray(state.action_log)) setAgentActionLog(state.action_log);
      }
    });
  }, []);

  const suggestionsRef = useRef(suggestions);
  useEffect(() => {
    suggestionsRef.current = suggestions;
  }, [suggestions]);

  const directYesRef = useRef(directYes);
  useEffect(() => {
    directYesRef.current = directYes;
  }, [directYes]);

  const directNoRef = useRef(directNo);
  useEffect(() => {
    directNoRef.current = directNo;
  }, [directNo]);

  const aiEngineRef = useRef(aiEngine);
  useEffect(() => {
    aiEngineRef.current = aiEngine;
  }, [aiEngine]);

  const activeTopicRef = useRef(activeTopic);
  useEffect(() => {
    activeTopicRef.current = activeTopic;
  }, [activeTopic]);

  // Anti-rug-pull tracking: hold automatic updates while user is reading, moving, hovering, focusing, pressing, or editing
  const isCursorMovingRef = useRef(false);
  const cursorStopTimerRef = useRef(null);
  const pendingUpdateRef = useRef(null);
  const isHoveringRepliesRef = useRef(false);
  const isPointerDownRef = useRef(false);
  const isFocusInRepliesRef = useRef(false);
  const isUserBusyRef = useRef(false);
  const lastPointerPosRef = useRef({ x: null, y: null });
  const lastTouchTimeRef = useRef(0);
  const suggestionsShownAtRef = useRef(0);
  const lastAutoSwapAtRef = useRef(0);
  const deferRecheckTimerRef = useRef(null);
  const justAutoUpdatedTimerRef = useRef(null);
  const isManualRequestInFlightRef = useRef(false);

  const flushPendingSuggestionsRef = useRef(null);

  // Interaction locks can get stuck when a focused reply button is removed without a
  // focusout, or pointerup lands outside the window. Re-validate before trusting them.
  const releaseStaleInteractionLocks = useCallback(() => {
    if (isFocusInRepliesRef.current && typeof document !== 'undefined') {
      const active = document.activeElement;
      if (!active || active === document.body || !active.isConnected) {
        isFocusInRepliesRef.current = false;
      }
    }
  }, []);

  const resetInteractionLocks = useCallback(() => {
    isPointerDownRef.current = false;
    isHoveringRepliesRef.current = false;
    isFocusInRepliesRef.current = false;
  }, []);

  const clearDeferRecheckTimer = useCallback(() => {
    if (deferRecheckTimerRef.current) {
      clearTimeout(deferRecheckTimerRef.current);
      deferRecheckTimerRef.current = null;
    }
  }, []);

  const applySuggestionSet = useCallback((payload, { isAutoReplacement = false, savePrevious = false } = {}) => {
    if (!payload) return;
    const { newSuggestions, engine, status, nextDirectYes, nextDirectNo } = payload;
    clearDeferRecheckTimer();
    pendingUpdateRef.current = null;
    setHasPendingUpdate(false);
    // The reply buttons are about to be replaced: a press/focus on the old ones is over.
    isPointerDownRef.current = false;
    releaseStaleInteractionLocks();

    if (savePrevious && suggestionsRef.current.length > 0) {
      setPreviousSuggestions({
        suggestions: [...suggestionsRef.current],
        directYes: directYesRef.current || t('app.directYes'),
        directNo: directNoRef.current || t('app.directNo'),
        engine: aiEngineRef.current || 'gemini-flash',
      });
    }

    setSuggestions(newSuggestions);
    repliesSpentRef.current = false;
    setRepliesSpent(false);
    setSpokenReplies([]);
    if (nextDirectYes) setDirectYes(nextDirectYes);
    if (nextDirectNo) setDirectNo(nextDirectNo);
    if (engine) setAiEngine(engine);
    if (status) setConversationStatus(status);

    suggestionsShownAtRef.current = newSuggestions.length > 0 ? Date.now() : 0;

    if (justAutoUpdatedTimerRef.current) {
      clearTimeout(justAutoUpdatedTimerRef.current);
      justAutoUpdatedTimerRef.current = null;
    }

    if (isAutoReplacement && newSuggestions.length > 0) {
      lastAutoSwapAtRef.current = Date.now();
      setJustAutoUpdated(true);
      justAutoUpdatedTimerRef.current = setTimeout(() => {
        justAutoUpdatedTimerRef.current = null;
        setJustAutoUpdated(false);
      }, POST_AUTO_SWAP_GUARD_MS);
    } else {
      lastAutoSwapAtRef.current = 0;
      setJustAutoUpdated(false);
    }
  }, [clearDeferRecheckTimer, releaseStaleInteractionLocks, t]);

  const flushPendingSuggestions = useCallback(() => {
    if (!pendingUpdateRef.current) return;
    clearDeferRecheckTimer();
    releaseStaleInteractionLocks();
    const decision = repliesSpentRef.current ? { action: 'apply_now', isReplacement: true } : evaluateAutoUpdatePolicy({
      automatic: true,
      hasVisibleSuggestions: suggestionsRef.current.length > 0,
      isCursorMoving: isCursorMovingRef.current,
      isHoveringReplies: isHoveringRepliesRef.current,
      isPointerDown: isPointerDownRef.current,
      isFocusInReplies: isFocusInRepliesRef.current,
      isUserBusy: isUserBusyRef.current,
      hasActiveTopic: Boolean(activeTopicRef.current),
      now: Date.now(),
      suggestionsShownAt: suggestionsShownAtRef.current,
      lastTouchAt: lastTouchTimeRef.current,
    });
    if (decision.action === 'apply_now') {
      applySuggestionSet(pendingUpdateRef.current, {
        isAutoReplacement: Boolean(decision.isReplacement),
        savePrevious: Boolean(decision.isReplacement),
      });
    } else if (typeof decision.retryAfterMs === 'number' && decision.retryAfterMs > 0) {
      deferRecheckTimerRef.current = setTimeout(() => {
        deferRecheckTimerRef.current = null;
        flushPendingSuggestionsRef.current?.();
      }, decision.retryAfterMs + 30);
    }
  }, [applySuggestionSet, clearDeferRecheckTimer, releaseStaleInteractionLocks]);

  useEffect(() => {
    flushPendingSuggestionsRef.current = flushPendingSuggestions;
  }, [flushPendingSuggestions]);

  const handleApplyPendingSuggestions = useCallback(() => {
    if (!pendingUpdateRef.current) return;
    applySuggestionSet(pendingUpdateRef.current, {
      isAutoReplacement: false,
      savePrevious: suggestionsRef.current.length > 0,
    });
  }, [applySuggestionSet]);

  const handleRestorePreviousSuggestions = useCallback(() => {
    if (!previousSuggestions || !Array.isArray(previousSuggestions.suggestions) || previousSuggestions.suggestions.length === 0) {
      return;
    }
    const currentSnapshot = suggestionsRef.current.length > 0
      ? {
          newSuggestions: [...suggestionsRef.current],
          nextDirectYes: directYesRef.current || t('app.directYes'),
          nextDirectNo: directNoRef.current || t('app.directNo'),
          engine: aiEngineRef.current || 'gemini-flash',
          status: t('app.status.latestAvailable'),
        }
      : null;

    applySuggestionSet({
      newSuggestions: previousSuggestions.suggestions,
      nextDirectYes: previousSuggestions.directYes,
      nextDirectNo: previousSuggestions.directNo,
      engine: previousSuggestions.engine,
      status: t('app.status.previousRestored'),
    }, { isAutoReplacement: false, savePrevious: false });

    setPreviousSuggestions(null);
    if (currentSnapshot) {
      pendingUpdateRef.current = currentSnapshot;
      setHasPendingUpdate(true);
    }
  }, [previousSuggestions, applySuggestionSet, t]);

  useEffect(() => {
    const handleTouch = () => {
      lastTouchTimeRef.current = Date.now();
      isHoveringRepliesRef.current = false;
      if (pendingUpdateRef.current) {
        flushPendingSuggestions();
      }
    };
    const handlePointerDown = () => {
      isPointerDownRef.current = true;
    };
    const handlePointerUp = () => {
      isPointerDownRef.current = false;
      if (pendingUpdateRef.current) {
        flushPendingSuggestions();
      }
    };
    const handleMove = (event) => {
      if (event?.pointerType && event.pointerType !== 'mouse') return;
      if (Date.now() - lastTouchTimeRef.current < 800) return;
      if (typeof event?.clientX === 'number' && typeof event?.clientY === 'number') {
        const prev = lastPointerPosRef.current;
        if (prev.x !== null && prev.y !== null) {
          const dist = Math.hypot(event.clientX - prev.x, event.clientY - prev.y);
          // Ignore sub-6px micro-jitter (eye-gaze / head-mouse tremor)
          if (dist < 6) return;
        }
        lastPointerPosRef.current = { x: event.clientX, y: event.clientY };
      }
      isCursorMovingRef.current = true;
      if (cursorStopTimerRef.current) {
        clearTimeout(cursorStopTimerRef.current);
      }
      cursorStopTimerRef.current = setTimeout(() => {
        isCursorMovingRef.current = false;
        if (pendingUpdateRef.current && !isHoveringRepliesRef.current) {
          flushPendingSuggestions();
        }
      }, CURSOR_STILLNESS_MS);
    };

    // Window lost focus / page hidden: any press or hover in progress is over.
    const handleWindowBlur = () => {
      isPointerDownRef.current = false;
      isHoveringRepliesRef.current = false;
      isCursorMovingRef.current = false;
      releaseStaleInteractionLocks();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') handleWindowBlur();
      else if (pendingUpdateRef.current) flushPendingSuggestions();
    };

    window.addEventListener('touchstart', handleTouch, { passive: true });
    window.addEventListener('pointerdown', handlePointerDown, { passive: true });
    window.addEventListener('pointerup', handlePointerUp, { passive: true });
    window.addEventListener('pointercancel', handlePointerUp, { passive: true });
    window.addEventListener('mousemove', handleMove, { passive: true });
    window.addEventListener('pointermove', handleMove, { passive: true });
    window.addEventListener('blur', handleWindowBlur);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('touchstart', handleTouch);
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('blur', handleWindowBlur);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (cursorStopTimerRef.current) clearTimeout(cursorStopTimerRef.current);
      if (deferRecheckTimerRef.current) clearTimeout(deferRecheckTimerRef.current);
      if (justAutoUpdatedTimerRef.current) clearTimeout(justAutoUpdatedTimerRef.current);
    };
  }, [flushPendingSuggestions, releaseStaleInteractionLocks]);

  const handleRepliesMouseEnter = useCallback(() => {
    if (Date.now() - lastTouchTimeRef.current < 800) return;
    isHoveringRepliesRef.current = true;
  }, []);

  const handleRepliesMouseLeave = useCallback(() => {
    isHoveringRepliesRef.current = false;
    if (pendingUpdateRef.current && !isCursorMovingRef.current) {
      flushPendingSuggestions();
    }
  }, [flushPendingSuggestions]);

  const handleRepliesFocusIn = useCallback(() => {
    isFocusInRepliesRef.current = true;
  }, []);

  const handleRepliesFocusOut = useCallback((event) => {
    const nextTarget = event?.relatedTarget;
    if (nextTarget && event?.currentTarget?.contains?.(nextTarget)) {
      return;
    }
    isFocusInRepliesRef.current = false;
    if (pendingUpdateRef.current) {
      flushPendingSuggestions();
    }
  }, [flushPendingSuggestions]);

  const handleUserBusyChange = useCallback((isBusy) => {
    isUserBusyRef.current = Boolean(isBusy);
    if (!isBusy && pendingUpdateRef.current) {
      flushPendingSuggestions();
    }
  }, [flushPendingSuggestions]);

  // Conversation history: chronological order [oldest, ..., newest]
  const [history, setHistory] = useState(() => {
    try {
      const saved = localStorage.getItem('vocalis_history');
      const data = saved ? JSON.parse(saved) : [];
      return Array.isArray(data) ? data.filter(item => item && typeof item.text === 'string') : [];
    } catch {
      return [];
    }
  });

  const [savedConversations, setSavedConversations] = useState(() => {
    try {
      const raw = localStorage.getItem('vocalis_saved_conversations');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed)
        ? parsed.filter(c => c && c.id && Array.isArray(c.messages) && c.messages.length > 0)
        : [];
    } catch {
      return [];
    }
  });
  const [activeConversationId, setActiveConversationId] = useState(null);

  const historyRef = useRef(history);
  const conversationStart = useRef(0);

  const settingsRef = useRef(settings);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const edgeVoicesRef = useRef(edgeVoices);
  useEffect(() => {
    edgeVoicesRef.current = edgeVoices;
  }, [edgeVoices]);

  const speakModeRef = useRef(speakMode);
  useEffect(() => {
    speakModeRef.current = speakMode;
  }, [speakMode]);

  // Save settings on update
  const handleUpdateSettings = useCallback((newSettings) => {
    setSettings((prev) => {
      const updated = { ...prev, ...newSettings };
      delete updated.geminiApiKey;
      delete updated.groqApiKey;
      if (newSettings.responseGenerationMode && !newSettings.responseGenerationMode_v2) {
        updated.responseGenerationMode_v2 = newSettings.responseGenerationMode;
      }
      if (newSettings.preferredEngine && !newSettings.preferredEngine_v2) {
        updated.preferredEngine_v2 = newSettings.preferredEngine;
      }
      if (newSettings.ttsMode && !newSettings.ttsMode_v2) {
        updated.ttsMode_v2 = newSettings.ttsMode;
      }
      if (
        newSettings.grammaticalForm &&
        !newSettings.edgeVoiceId &&
        !updated.userSelectedVoice &&
        updated.edgeVoiceId !== 'qwen-clone' &&
        !updated.edgeVoiceId?.startsWith('voice_')
      ) {
        updated.edgeVoiceId = getDefaultFastVoiceId(updated.grammaticalForm, edgeVoicesRef.current, updated.appLang);
      }
      try {
        localStorage.setItem('vocalis_settings', JSON.stringify(updated));
      } catch {}
      return updated;
    });
    if (newSettings.responseGenerationMode === 'manual') {
      if (!isManualRequestInFlightRef.current) {
        if (monologueSuggestTimerRef.current) {
          clearTimeout(monologueSuggestTimerRef.current);
          monologueSuggestTimerRef.current = null;
        }
        suggestionRequest.current += 1;
        suggestionAbort.current?.abort();
        setIsBackgroundRefreshing(false);
        setIsLoadingSuggestions(false);
      }
      clearDeferRecheckTimer();
      pendingUpdateRef.current = null;
      setHasPendingUpdate(false);
    }
  }, [clearDeferRecheckTimer]);

  const lastTurnMetaRef = useRef({ sender: null, boundary: 'pause', timestamp: 0 });
  const monologueSuggestTimerRef = useRef(null);
  const lastAutoSuggestAtRef = useRef(0);

  // Add message in chronological order [oldest, ..., newest], coalescing mid-monologue chunk rotations
  const addToHistory = useCallback((sender, text, turns = [], metadata = {}) => {
    const currentLang = normalizeAppLang(settingsRef.current?.appLang);
    const capturedAt = Number(metadata?.capturedAt) || 0;
    const at = capturedAt > 0 ? Math.min(capturedAt, Date.now()) : Date.now();
    // App locale + HH:MM, consistent with the saved-conversation labels.
    const time = new Date(at).toLocaleTimeString(appLangToLocale(currentLang), { hour: '2-digit', minute: '2-digit' });
    const youLabel = translate(currentLang, 'app.you');
    const unknownLabel = translate(currentLang, 'app.unidentifiedVoice');
    const entries = (turns.length ? turns : [{ text }]).map(turn => ({
      id: `msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      sender, text: turn.text, speaker: turn.speaker || null,
      speaker_label: sender === 'user' ? youLabel : turn.speaker_label || unknownLabel, time, at,
    }));

    // A partner segment transcribed after the user already replied (the reply paused the
    // mic while the upload was in flight) belongs BEFORE that reply: order by capture time.
    let insertAt = historyRef.current.length;
    if (sender === 'partner' && capturedAt > 0) {
      while (
        insertAt > conversationStart.current &&
        historyRef.current[insertAt - 1]?.sender === 'user' &&
        Number(historyRef.current[insertAt - 1]?.at) > capturedAt
      ) {
        insertAt -= 1;
      }
    }
    if (insertAt < historyRef.current.length) {
      const reordered = [
        ...historyRef.current.slice(0, insertAt),
        ...entries,
        ...historyRef.current.slice(insertAt),
      ];
      conversationStart.current = Math.max(0, conversationStart.current - Math.max(0, reordered.length - 50));
      const trimmed = reordered.slice(-50);
      historyRef.current = trimmed;
      setHistory(trimmed);
      try { localStorage.setItem('vocalis_history', JSON.stringify(trimmed)); } catch { /* Storage may be full. */ }
      if (settingsRef.current?.auditLogging) {
        entries.forEach(entry => {
          logConversationTurn({
            sender: entry.sender,
            text: entry.text,
            speaker_label: entry.speaker_label,
            time: entry.time,
            mode: speakModeRef.current ? 'speak' : 'reply',
            metadata: { speaker: entry.speaker || null, late: true },
          }).catch((err) => console.warn('Audit logging failed for turn:', err));
        });
      }
      return;
    }

    const prevBoundary = lastTurnMetaRef.current.boundary;
    const isMonologueContinuation = (
      sender === 'partner' &&
      entries.length === 1 &&
      lastTurnMetaRef.current.sender === 'partner' &&
      (prevBoundary === 'limit' || prevBoundary === 'soft_limit') &&
      historyRef.current.length > conversationStart.current
    );

    let updated;
    if (isMonologueContinuation) {
      const prevList = [...historyRef.current];
      const lastIdx = prevList.length - 1;
      const lastItem = prevList[lastIdx];
      const sameOrUnknownSpeaker = (
        !lastItem.speaker ||
        !entries[0].speaker ||
        lastItem.speaker === entries[0].speaker
      );
      if (lastItem && lastItem.sender === 'partner' && sameOrUnknownSpeaker && lastItem.text.split(/\s+/).length < 220) {
        const mergedText = coalescePartnerTurnText(lastItem.text, entries[0].text);
        prevList[lastIdx] = {
          ...lastItem,
          text: mergedText,
          speaker: lastItem.speaker || entries[0].speaker || null,
          speaker_label: (
            lastItem.speaker_label && lastItem.speaker_label !== 'Voz sin identificar' && lastItem.speaker_label !== 'Unidentified voice'
              ? lastItem.speaker_label
              : entries[0].speaker_label
          ),
          time,
        };
        updated = prevList;
      }
    }

    if (!updated) {
      const all = [...historyRef.current, ...entries];
      conversationStart.current = Math.max(0, conversationStart.current - Math.max(0, all.length - 50));
      updated = all.slice(-50);
    }

    lastTurnMetaRef.current = {
      sender,
      boundary: metadata?.boundary || 'pause',
      timestamp: Date.now(),
    };
    historyRef.current = updated;
    setHistory(updated);
    try { localStorage.setItem('vocalis_history', JSON.stringify(updated)); } catch { /* Storage may be full. */ }

    // If opt-in audit logging is enabled, save conversation turn to server for auditing
    if (settingsRef.current?.auditLogging) {
      entries.forEach(entry => {
        logConversationTurn({
          sender: entry.sender,
          text: entry.text,
          speaker_label: entry.speaker_label,
          time: entry.time,
          mode: speakModeRef.current ? 'speak' : 'reply',
          metadata: {
            speaker: entry.speaker || null,
          },
        }).catch((err) => console.warn('Audit logging failed for turn:', err));
      });
    }
  }, []);

  const clearMonologueTimer = useCallback(() => {
    if (monologueSuggestTimerRef.current) {
      clearTimeout(monologueSuggestTimerRef.current);
      monologueSuggestTimerRef.current = null;
    }
  }, []);

  const abortPendingSuggestions = useCallback(() => {
    clearMonologueTimer();
    suggestionRequest.current += 1;
    suggestionAbort.current?.abort();
    isManualRequestInFlightRef.current = false;
    setIsLoadingSuggestions(false);
    setIsBackgroundRefreshing(false);
  }, [clearMonologueTimer]);

  const clearSuggestions = useCallback(() => {
    abortPendingSuggestions();
    clearDeferRecheckTimer();
    if (justAutoUpdatedTimerRef.current) {
      clearTimeout(justAutoUpdatedTimerRef.current);
      justAutoUpdatedTimerRef.current = null;
    }
    pendingUpdateRef.current = null;
    setHasPendingUpdate(false);
    setPreviousSuggestions(null);
    setJustAutoUpdated(false);
    suggestionsShownAtRef.current = 0;
    lastAutoSwapAtRef.current = 0;
    resetInteractionLocks();
    repliesSpentRef.current = false;
    setRepliesSpent(false);
    setSpokenReplies([]);
    setSuggestions([]);
    setDirectYes(t('app.directYes'));
    setDirectNo(t('app.directNo'));
  }, [abortPendingSuggestions, clearDeferRecheckTimer, resetInteractionLocks, t]);

  // The user spoke: keep the visible replies (and "previous replies") but mark the set as
  // answered. Obsolete requests for the turn just answered are cancelled.
  const markRepliesSpoken = useCallback((spokenText) => {
    abortPendingSuggestions();
    clearDeferRecheckTimer();
    if (justAutoUpdatedTimerRef.current) {
      clearTimeout(justAutoUpdatedTimerRef.current);
      justAutoUpdatedTimerRef.current = null;
    }
    pendingUpdateRef.current = null;
    setHasPendingUpdate(false);
    setJustAutoUpdated(false);
    lastAutoSwapAtRef.current = 0;
    resetInteractionLocks();
    if (suggestionsRef.current.length === 0) return;
    repliesSpentRef.current = true;
    setRepliesSpent(true);
    if (suggestionsRef.current.includes(spokenText)) {
      setSpokenReplies((prev) => (prev.includes(spokenText) ? prev : [...prev, spokenText]));
    }
  }, [abortPendingSuggestions, clearDeferRecheckTimer, resetInteractionLocks]);

  const switchAppLanguage = useCallback((nextLang, { fromStartup = false } = {}) => {
    const normalized = normalizeAppLang(nextLang);
    const nextLocale = appLangToLocale(normalized);
    try {
      localStorage.setItem(LANGUAGE_STORAGE_KEY, normalized);
    } catch { /* ignore */ }
    // If stored quick phrases are unmodified defaults, clear them so the new language's defaults load cleanly
    try {
      const storedQuick = JSON.parse(localStorage.getItem('vocalis_quick_phrases'));
      if (Array.isArray(storedQuick) && isDefaultQuickPhrases(storedQuick)) {
        localStorage.removeItem('vocalis_quick_phrases');
      }
    } catch { /* ignore */ }

    setSettings((prev) => {
      const isCloned = prev.edgeVoiceId === 'qwen-clone' || prev.edgeVoiceId?.startsWith('voice_');
      const targetVoice = isCloned
        ? prev.edgeVoiceId
        : getDefaultFastVoiceId(prev.grammaticalForm || 'masculine', edgeVoicesRef.current, normalized);
      const updated = {
        ...prev,
        appLang: normalized,
        sttLang: nextLocale,
        edgeVoiceId: targetVoice,
        browserVoiceURI: '',
      };
      try {
        localStorage.setItem('vocalis_settings', JSON.stringify(updated));
      } catch { /* ignore */ }
      return updated;
    });

    // Suggestions, topics and any in-flight/pending update are in the old language:
    // drop them so Spanish cards are never spoken with an English voice (or vice versa).
    clearSuggestions();
    setConversationTopics([]);
    setActiveTopic(null);
    setActiveTopicContext('');
    setDirectYes(translate(normalized, 'app.directYes'));
    setDirectNo(translate(normalized, 'app.directNo'));

    if (fromStartup) {
      setNeedsLanguageChoice(false);
      if (shouldShowWelcomeVideo()) {
        setIsWelcomeVideoOpen(true);
      } else if (shouldShowOnboarding()) {
        setIsOnboardingOpen(true);
      }
    }
  }, [clearSuggestions]);


  const handleToggleLight = useCallback(async (targetState, targetColor = 'green') => {
    const res = await setAgentLight({ state: targetState, color: targetColor, brightness: 100 });
    if (res?.light && res.status !== 'error') {
      setAgentLightState(res.light);
      const action = { tool: 'control_light', result: res, timestamp: new Date().toISOString() };
      setLastAgentAction(action);
      setAgentActionLog(prev => [action, ...prev.slice(0, 49)]);
    }
    return res;
  }, []);

  const handleAddCalendarEvent = useCallback(async (eventData) => {
    const res = await addAgentCalendarEvent(eventData);
    if (res?.event) {
      setCalendarEvents(prev => [...prev, res.event].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)));
      const action = { tool: 'add_calendar_event', result: res, timestamp: new Date().toISOString() };
      setLastAgentAction(action);
      setAgentActionLog(prev => [action, ...prev.slice(0, 49)]);
    }
    return res;
  }, []);

  const handleDeleteCalendarEvent = useCallback(async (eventId) => {
    const res = await deleteAgentCalendarEvent(eventId);
    if (res?.status === 'success') {
      setCalendarEvents(prev => prev.filter(e => e.id !== eventId));
    }
    return res;
  }, []);

  const handleProcessAgentCommand = useCallback(async (text) => {
    const res = await processAgentMessage(text, settingsRef.current?.userContext, historyRef.current);
    if (res?.state) {
      if (res.state.light) setAgentLightState(res.state.light);
      if (Array.isArray(res.state.calendar_events)) setCalendarEvents(res.state.calendar_events);
      if (Array.isArray(res.state.action_log)) setAgentActionLog(res.state.action_log);
    }
    if (Array.isArray(res?.tool_calls) && res.tool_calls.length > 0) {
      setLastAgentAction(res.tool_calls[0]);
    }
    if (res?.updated_context) {
      handleUpdateSettings({ userContext: res.updated_context });
    }
    return res;
  }, [handleUpdateSettings]);

  const archiveCurrentConversation = useCallback((excludeId = null) => {
    const currentMessages = historyRef.current;
    if (!currentMessages || currentMessages.length === 0) return;
    const now = new Date();
    const dateLabel = now.toLocaleString(appLocale, {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
    const topicNames = (conversationTopics || [])
      .map(t => (typeof t === 'string' ? t : t?.name))
      .filter(Boolean);
    const firstMsg = (currentMessages.find(m => m?.text?.trim())?.text || '').trim();
    const snippet = firstMsg.length > 44 ? firstMsg.slice(0, 44).trimEnd() + '…' : firstMsg;
    const title = topicNames.length > 0 && snippet
      ? `${topicNames[0]} · ${snippet}`
      : (snippet || topicNames[0] || t('app.savedConversationDefault'));
    const convId = activeConversationId || `conv-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const entry = {
      id: convId,
      title,
      dateLabel,
      updatedAt: now.toISOString(),
      messages: [...currentMessages],
      topics: [...conversationTopics],
    };
    setSavedConversations(prev => {
      const filtered = prev.filter(item => item.id !== convId && item.id !== excludeId);
      const next = [entry, ...filtered].slice(0, 30);
      try {
        localStorage.setItem('vocalis_saved_conversations', JSON.stringify(next));
      } catch {}
      return next;
    });
  }, [activeConversationId, conversationTopics, appLocale, t]);

  const handleStartNewConversation = () => {
    archiveCurrentConversation();
    setActiveConversationId(null);
    clearSuggestions();
    setConversationTopics([]);
    setActiveTopic(null);
    setActiveTopicContext('');
    setSpeakMode(false);
    setLastAgentAction(null);
    historyRef.current = [];
    conversationStart.current = 0;
    setHistory([]);
    setConversationStatus('');
    tts.stop();
    stt.resetConversation();
    try {
      localStorage.removeItem('vocalis_history');
    } catch {}
  };

  const handleLoadConversation = (conversationId) => {
    const target = savedConversations.find(c => c.id === conversationId);
    if (!target || !Array.isArray(target.messages)) return;
    if (historyRef.current.length > 0 && activeConversationId !== conversationId) {
      archiveCurrentConversation(conversationId);
    } else if (historyRef.current.length > 0 && activeConversationId === conversationId) {
      archiveCurrentConversation();
    }
    clearSuggestions();
    setActiveTopic(null);
    setActiveTopicContext('');
    setSpeakMode(false);
    setLastAgentAction(null);
    const restoredMessages = target.messages.filter(item => item && typeof item.text === 'string');
    const restoredTopics = Array.isArray(target.topics) ? target.topics : [];
    setActiveConversationId(target.id);
    historyRef.current = restoredMessages;
    conversationStart.current = 0;
    setHistory(restoredMessages);
    setConversationTopics(restoredTopics);
    setConversationStatus(t('app.status.conversationRestored'));
    tts.stop();
    stt.resetConversation();
    try {
      localStorage.setItem('vocalis_history', JSON.stringify(restoredMessages));
    } catch {}
  };

  const handleDeleteSavedConversation = useCallback((conversationId) => {
    setSavedConversations(prev => {
      const next = prev.filter(item => item.id !== conversationId);
      try {
        if (next.length > 0) localStorage.setItem('vocalis_saved_conversations', JSON.stringify(next));
        else localStorage.removeItem('vocalis_saved_conversations');
      } catch {}
      return next;
    });
    setActiveConversationId(prev => (prev === conversationId ? null : prev));
  }, []);

  const handleClearSavedConversations = useCallback(() => {
    setSavedConversations([]);
    setActiveConversationId(null);
    try {
      localStorage.removeItem('vocalis_saved_conversations');
    } catch {}
  }, []);

  const handleClearHistory = () => {
    setActiveConversationId(null);
    clearSuggestions();
    setConversationTopics([]);
    setActiveTopic(null);
    setActiveTopicContext('');
    setSpeakMode(false);
    setLastAgentAction(null);
    historyRef.current = [];
    conversationStart.current = 0;
    setHistory([]);
    setConversationStatus('');
    tts.stop();
    stt.resetConversation();
    try {
      localStorage.removeItem('vocalis_history');
    } catch {}
  };

  // TTS Hook
  const tts = useTTS(activeSettings);
  const prewarmPhrases = tts.prewarmPhrases;
  const phrasesToPrepare = useMemo(
    () => (isSettingsOpen ? preparationPhrases(settings.grammaticalForm, appLang) : { frequent: [], all: [] }),
    [settings.grammaticalForm, appLang, isSettingsOpen]
  );

  // Fetch Server Edge-TTS voices on mount
  useEffect(() => {
    fetchCuratedVoices().then((voices) => {
      if (voices && voices.length > 0) {
        setEdgeVoices(voices);
        const qwenEntry = voices.find((v) => v.id === 'qwen-clone');
        const isQwenReady = Boolean(qwenEntry && qwenEntry.ready);
        setClonedVoiceReady(isQwenReady);
        setSettings((prev) => {
          const fastVoice = getDefaultFastVoiceId(prev.grammaticalForm, voices, prev.appLang);
          let next = prev;
          if (isQwenReady && (!prev.userSelectedVoice || prev.edgeVoiceId === 'qwen-clone')) {
            next = { ...prev, edgeVoiceId: 'qwen-clone', voiceCloned: true };
          } else if (!isQwenReady && (prev.edgeVoiceId === 'qwen-clone' || prev.edgeVoiceId === 'gemini-personal')) {
            next = { ...prev, edgeVoiceId: fastVoice, voiceCloned: false };
          } else if (!prev.edgeVoiceId?.startsWith('voice_') && !voices.some((v) => v.id === prev.edgeVoiceId)) {
            next = { ...prev, edgeVoiceId: fastVoice };
          }
          if (next !== prev) {
            try { localStorage.setItem('vocalis_settings', JSON.stringify(next)); } catch {}
          }
          return next;
        });
      }
    });
  }, []);

  // Fetch Smart Suggestions from backend with full conversation thread
  const fetchSuggestions = useCallback(async (
    heardSpeech,
    automatic = false,
    focusTopic = null,
    userContext = settings.userContext,
    mode = speakMode ? 'speak' : 'reply',
    topicContext = null
  ) => {
    if (!heardSpeech || !heardSpeech.trim()) return;
    // An explicit request supersedes any trailing automatic monologue refresh.
    if (!automatic) clearMonologueTimer();
    const requestId = ++suggestionRequest.current;
    suggestionAbort.current?.abort();
    const controller = new AbortController();
    suggestionAbort.current = controller;
    const isBackgroundAuto = Boolean(automatic && suggestionsRef.current.length > 0);
    isManualRequestInFlightRef.current = !automatic;
    if (isBackgroundAuto) {
      setIsBackgroundRefreshing(true);
    } else {
      setIsLoadingSuggestions(true);
      setIsBackgroundRefreshing(false);
    }

    try {
      // Pass recent chronological conversation context (both what was heard and spoken)
      // When focusing on a topic (callback), provide a wider slice of history so prior mentions aren't lost
      const historySliceLimit = focusTopic ? -40 : -28;
      const contextHistory = historyRef.current.slice(conversationStart.current).slice(historySliceLimit).map((h) => ({
        role: h.sender,
        content: h.text,
        speaker_label: h.speaker_label || t('app.unidentifiedVoice'),
      }));

      const res = await getSmartSuggestions({
        text: heardSpeech,
        history: contextHistory,
        tone: settings.tone,
        grammaticalForm: settings.grammaticalForm,
        count: settings.suggestionCount || 6,
        userContext,
        preferredEngine: activeSettings.preferredEngine,
        automatic,
        focusTopic,
        mode,
        topicContext: topicContext || (focusTopic ? activeTopicContext : null),
        language: appLocale,
        signal: controller.signal,
      });

      if (requestId === suggestionRequest.current && res) {
        const newSuggestions = Array.isArray(res.suggestions) ? res.suggestions : [];
        const nextEngine = res.engine || 'gemini-flash';
        // Offline fallback replies must never look like AI suggestions.
        const offlineStatus = t('app.status.offlineReplies') === 'app.status.offlineReplies'
          ? (appLang === 'en' ? 'Offline: basic replies' : 'Sin conexión con el servidor: respuestas básicas')
          : t('app.status.offlineReplies');
        const nextStatus = res.offline && newSuggestions.length > 0
          ? offlineStatus
          : focusTopic
          ? t('app.status.topicCallback', { topic: focusTopic })
          : mode === 'speak'
            ? t('app.status.speakMode')
            : res.reason === 'service_unavailable'
              ? t('app.status.serviceUnavailable')
              : automatic && !res.should_suggest
                ? t('app.status.followingConversation')
                : t('app.status.turnReady');

        const nextDirectYes = res.direct_yes || t('app.directYes');
        const nextDirectNo = res.direct_no || t('app.directNo');

        if (newSuggestions.length > 0 || !automatic) {
          // Prewarm top suggestions + binary replies in the background so reply taps play with ~0ms latency
          if (!needsLanguageChoice && !isOnboardingOpen && !isWelcomeVideoOpen && newSuggestions.length > 0) {
            prewarmPhrases?.([nextDirectYes, nextDirectNo, ...newSuggestions.slice(0, 3)]);
          }

          const identicalToCurrent = automatic && suggestionsRef.current.length > 0 && areSuggestionSetsEqual(
            suggestionsRef.current,
            newSuggestions,
            directYesRef.current,
            nextDirectYes,
            directNoRef.current,
            nextDirectNo
          );

          if (identicalToCurrent) {
            setAiEngine(nextEngine);
            // Same replies for a new partner turn: they are fresh again, not "answered".
            if (repliesSpentRef.current) {
              repliesSpentRef.current = false;
              setRepliesSpent(false);
              setSpokenReplies([]);
            }
          } else {
            const isSpentSet = automatic && repliesSpentRef.current && suggestionsRef.current.length > 0;
            const isPointerInteracting = !isSpentSet && (isCursorMovingRef.current || isHoveringRepliesRef.current);
            // A spent set (the user already answered) is replaced as soon as the partner
            // speaks again; the accidental-tap guard still absorbs a tap during the swap.
            const decision = isSpentSet ? { action: 'apply_now', isReplacement: true } : evaluateAutoUpdatePolicy({
              automatic,
              hasVisibleSuggestions: suggestionsRef.current.length > 0,
              isCursorMoving: isCursorMovingRef.current,
              isHoveringReplies: isHoveringRepliesRef.current,
              isPointerDown: isPointerDownRef.current,
              isFocusInReplies: isFocusInRepliesRef.current,
              isUserBusy: isUserBusyRef.current,
              hasActiveTopic: Boolean(activeTopicRef.current),
              now: Date.now(),
              suggestionsShownAt: suggestionsShownAtRef.current,
              lastTouchAt: lastTouchTimeRef.current,
            });

            const payload = {
              newSuggestions,
              nextDirectYes,
              nextDirectNo,
              engine: nextEngine,
              status: nextStatus,
            };

            if (decision.action === 'defer' || (automatic && suggestionsRef.current.length > 0 && isPointerInteracting)) {
              pendingUpdateRef.current = payload;
              setHasPendingUpdate(true);
              clearDeferRecheckTimer();
              if (typeof decision.retryAfterMs === 'number' && decision.retryAfterMs > 0) {
                deferRecheckTimerRef.current = setTimeout(() => {
                  deferRecheckTimerRef.current = null;
                  flushPendingSuggestions();
                }, decision.retryAfterMs + 30);
              }
            } else {
              applySuggestionSet(payload, {
                isAutoReplacement: Boolean(decision.isReplacement),
                savePrevious: Boolean(decision.isReplacement),
              });
            }
          }
        } else {
          // Keep available replies, but explain why this turn produced no new ones.
          setConversationStatus(nextStatus);
          setAiEngine(nextEngine);
        }
        if (Array.isArray(res.topics) && res.topics.length > 0) {
          setConversationTopics((prev) => {
            const next = [...prev];
            for (const t of res.topics) {
              const name = typeof t === 'string' ? t.trim() : (t.name || '').trim();
              if (!name) continue;
              const existingIdx = next.findIndex(item => item.name.toLowerCase() === name.toLowerCase());
              const entry = {
                name,
                pictogram: (typeof t === 'object' && t.pictogram) || findTopicPictogram(name, appLang)
              };
              if (existingIdx !== -1) {
                next.splice(existingIdx, 1);
              }
              next.push(entry);
            }
            return next.slice(-6);
          });
        }
        if (AGENT_ENABLED && res.agent_state) {
          if (res.agent_state.light) setAgentLightState(res.agent_state.light);
          if (Array.isArray(res.agent_state.calendar_events)) setCalendarEvents(res.agent_state.calendar_events);
          if (Array.isArray(res.agent_state.action_log)) setAgentActionLog(res.agent_state.action_log);
        }
        if (AGENT_ENABLED && Array.isArray(res.tool_calls) && res.tool_calls.length > 0) {
          setLastAgentAction(res.tool_calls[0]);
        }
        if (AGENT_ENABLED && res.updated_user_context) {
          handleUpdateSettings({ userContext: res.updated_user_context });
        }
      }
    } catch (err) {

      if (err.name !== 'AbortError') console.error('Error fetching suggestions:', err);
    } finally {
      if (requestId === suggestionRequest.current) {
        isManualRequestInFlightRef.current = false;
        setIsLoadingSuggestions(false);
        setIsBackgroundRefreshing(false);
      }
    }
  }, [clearMonologueTimer, settings.grammaticalForm, settings.tone, settings.suggestionCount, settings.userContext, activeSettings.preferredEngine, appLang, appLocale, t, speakMode, activeTopicContext, needsLanguageChoice, isOnboardingOpen, isWelcomeVideoOpen, prewarmPhrases, flushPendingSuggestions, applySuggestionSet, clearDeferRecheckTimer, handleUpdateSettings]);

  const fetchSuggestionsRef = useRef(fetchSuggestions);
  useEffect(() => {
    fetchSuggestionsRef.current = fetchSuggestions;
  }, [fetchSuggestions]);

  // Handle incoming speech recognized from partner
  const handleSpeechCompleted = useCallback((heardText, metadata = {}) => {
    if (!heardText || !heardText.trim()) return;
    addToHistory('partner', heardText.trim(), metadata.turns, metadata);
    if (metadata.suppressSuggestions) {
      return;
    }
    const isAutoSpeech = metadata.automatic !== false;
    if (settings.responseGenerationMode === 'manual' && isAutoSpeech) {
      setConversationStatus(t('app.status.manualReceived'));
      return;
    }

    // Never let background automatic speech abort an explicit manual request or clobber a pinned topic
    if (isAutoSpeech && isManualRequestInFlightRef.current) {
      return;
    }
    if (isAutoSpeech && activeTopicRef.current) {
      return;
    }

    const latestPartnerMsg = [...historyRef.current].reverse().find(m => m.sender === 'partner')?.text || heardText.trim();
    const isMidMonologueCut = isAutoSpeech && (metadata.boundary === 'limit' || metadata.boundary === 'soft_limit');

    if (monologueSuggestTimerRef.current) {
      clearTimeout(monologueSuggestTimerRef.current);
      monologueSuggestTimerRef.current = null;
    }

    if (isMidMonologueCut) {
      const now = Date.now();
      // Refresh suggestions periodically (~25s) during long monologues without aborting on every 10s chunk,
      // and schedule a quick trailing refresh in case the speaker stops right after a boundary rotation.
      if (now - lastAutoSuggestAtRef.current >= 25000 && !isLoadingSuggestions && !isBackgroundRefreshing) {
        lastAutoSuggestAtRef.current = now;
        fetchSuggestions(latestPartnerMsg, true, activeTopic, settings.userContext, speakMode ? 'speak' : 'reply');
      } else {
        setConversationStatus(t('app.status.longMonologue'));
        monologueSuggestTimerRef.current = setTimeout(() => {
          monologueSuggestTimerRef.current = null;
          // Re-check live state: the user may have pinned a topic, started a manual
          // request or switched to manual mode during the 1.8 s wait.
          if (isManualRequestInFlightRef.current || activeTopicRef.current) return;
          if (settingsRef.current?.responseGenerationMode === 'manual') return;
          lastAutoSuggestAtRef.current = Date.now();
          const finalMsg = [...historyRef.current].reverse().find(m => m.sender === 'partner')?.text || latestPartnerMsg;
          fetchSuggestionsRef.current?.(
            finalMsg,
            true,
            null,
            settingsRef.current?.userContext,
            speakModeRef.current ? 'speak' : 'reply',
          );
        }, 1800);
      }
      return;
    }

    lastAutoSuggestAtRef.current = Date.now();
    abortPendingSuggestions();
    fetchSuggestions(latestPartnerMsg, isAutoSpeech, activeTopic, settings.userContext, speakMode ? 'speak' : 'reply');
  }, [addToHistory, abortPendingSuggestions, fetchSuggestions, activeTopic, settings.userContext, settings.responseGenerationMode, speakMode, isLoadingSuggestions, isBackgroundRefreshing, t]);

  const handleSpeechActivity = useCallback(() => {
    if (monologueSuggestTimerRef.current) {
      clearTimeout(monologueSuggestTimerRef.current);
      monologueSuggestTimerRef.current = null;
    }
    setConversationStatus(t('app.status.listening'));
  }, [t]);

  // STT Hook
  const stt = useSpeechRecognition({
    onSpeechCompleted: handleSpeechCompleted,
    onSpeechActivity: handleSpeechActivity,
    autoTriggerDelay: settings.autoTriggerDelay || 1000,
    sttMode: activeSettings.sttMode || 'whisper',
    sttLang: settings.sttLang || appLocale,
    autoListen: view === 'conversation' && !needsLanguageChoice && !isOnboardingOpen && !isWelcomeVideoOpen,
    suspended: tts.isSpeaking || tts.isLoading || needsLanguageChoice || isSettingsOpen || isContextOpen || isOnboardingOpen || isWelcomeVideoOpen
  });

  const handleSaveContext = useCallback((newContext) => {
    handleUpdateSettings({ userContext: newContext });
    const recent = [...historyRef.current].reverse().find(m => m.sender === 'partner');
    if (recent && recent.text) {
      fetchSuggestions(recent.text, false, activeTopic, newContext, speakMode ? 'speak' : 'reply');
    }
  }, [handleUpdateSettings, fetchSuggestions, activeTopic, speakMode]);

  useEffect(() => () => {
    if (monologueSuggestTimerRef.current) clearTimeout(monologueSuggestTimerRef.current);
    suggestionAbort.current?.abort();
  }, []);

  const handleToggleSpeakMode = useCallback(() => {
    // Side effects stay outside the state updater (updaters may run twice in StrictMode).
    const next = !speakModeRef.current;
    speakModeRef.current = next;
    setSpeakMode(next);
    const lastPartner = [...historyRef.current].reverse().find(m => m.sender === 'partner');
    const textToUse = lastPartner?.text || (activeTopic ? t('app.aboutTopic', { topic: activeTopic }) : '');
    if (textToUse) {
      fetchSuggestions(textToUse, false, activeTopic, settings.userContext, next ? 'speak' : 'reply');
    }
  }, [activeTopic, fetchSuggestions, settings.userContext, t]);

  // Replace a misheard partner turn with the user's correction (instead of appending a new one).
  const handleCorrectPartnerTurn = useCallback((originalText, correctedText) => {
    const corrected = String(correctedText || '').trim();
    if (!corrected) return;
    const original = String(originalText || '').trim();
    const list = [...historyRef.current];
    let index = -1;
    if (original) {
      for (let i = list.length - 1; i >= conversationStart.current; i -= 1) {
        const item = list[i];
        if (item?.sender === 'partner' && typeof item.text === 'string' && item.text.includes(original)) {
          index = i;
          break;
        }
      }
    }
    if (index === -1) {
      // Nothing to replace (e.g. history cleared): treat it as typed partner speech.
      stt.simulateSpeech(corrected);
      return;
    }
    const item = list[index];
    const nextText = item.text.trim() === original ? corrected : item.text.replace(original, corrected);
    list[index] = { ...item, text: nextText, corrected: true };
    historyRef.current = list;
    setHistory(list);
    try { localStorage.setItem('vocalis_history', JSON.stringify(list)); } catch { /* Storage may be full. */ }
    stt.replaceTranscript?.(corrected);
    fetchSuggestions(
      nextText,
      false,
      activeTopicRef.current,
      settingsRef.current?.userContext,
      speakModeRef.current ? 'speak' : 'reply',
    );
  }, [fetchSuggestions, stt]);

  const handleSelectTopic = useCallback((topicName) => {
    if (activeTopic === topicName) {
      setActiveTopic(null);
      setActiveTopicContext('');
      const lastPartner = [...historyRef.current].reverse().find(m => m.sender === 'partner');
      if (lastPartner?.text) fetchSuggestions(lastPartner.text, false, null, settings.userContext, speakMode ? 'speak' : 'reply');
    } else {
      setActiveTopic(topicName);
      // For the callback feature: scan conversation history for prior mentions to provide rich context
      const relevantTurns = historyRef.current.filter(item =>
        (item.text || '').toLowerCase().includes(topicName.toLowerCase())
      );
      const snippet = relevantTurns.length > 0
        ? relevantTurns.slice(-4).map(item => `${item.sender === 'user' ? t('app.you') : item.speaker_label || t('app.partnerFallback')}: "${item.text}"`).join(' · ')
        : '';
      setActiveTopicContext(snippet);

      const lastPartner = [...historyRef.current].reverse().find(m => m.sender === 'partner');
      fetchSuggestions(
        lastPartner?.text || topicName,
        false,
        topicName,
        settings.userContext,
        speakMode ? 'speak' : 'reply',
        snippet
      );
    }
  }, [activeTopic, fetchSuggestions, settings.userContext, speakMode, t]);

  // Action: User picks a response (or types) to speak aloud
  const handleSelectAndSpeak = useCallback((text, options) => {
    if (!text || !text.trim()) return false;
    if (
      options?.fromAutoProtectedSurface &&
      shouldAbsorbAccidentalTap({ now: Date.now(), lastAutoSwapAt: lastAutoSwapAtRef.current })
    ) {
      // Absorb accidental tap right after an automatic refresh; a second tap speaks immediately.
      lastAutoSwapAtRef.current = 0;
      setJustAutoUpdated(false);
      setConversationStatus(t('app.status.justUpdatedTapAgain'));
      return false;
    }
    markRepliesSpoken(text.trim());
    setActiveTopic(null);
    setConversationStatus('');
    stt.pauseForPlayback();
    tts.speak(text.trim(), options);
    addToHistory('user', text.trim());
    if (AGENT_ENABLED) processAgentMessage(text.trim(), settingsRef.current?.userContext, historyRef.current)
      .then((agentRes) => {
        if (agentRes?.state) {
          if (agentRes.state.light) setAgentLightState(agentRes.state.light);
          if (Array.isArray(agentRes.state.calendar_events)) setCalendarEvents(agentRes.state.calendar_events);
          if (Array.isArray(agentRes.state.action_log)) setAgentActionLog(agentRes.state.action_log);
        }
        if (Array.isArray(agentRes?.tool_calls) && agentRes.tool_calls.length > 0) {
          setLastAgentAction(agentRes.tool_calls[0]);
        }
        if (agentRes?.updated_context) {
          handleUpdateSettings({ userContext: agentRes.updated_context });
        }
      })
      .catch((err) => console.warn('Agent command processing error:', err));
  }, [tts, addToHistory, stt, markRepliesSpoken, handleUpdateSettings, t]);

  // Floor-holding speech while composing: announces "Un momento..." without clearing draft, active topic, or suggestions
  const handleSpeakInterruption = useCallback((text, options) => {
    const phrase = (text || '').trim();
    if (!phrase) return;
    stt.pauseForPlayback();
    tts.speak(phrase, options);
  }, [stt, tts]);

  const handleTestVoice = () => {
    tts.speak(t('app.testVoiceSample'));
  };

  return (
    <LanguageProvider lang={appLang} onChangeLang={switchAppLanguage}>
    <div className="vocalis-redesign">
      <CommunicationBoard
        inert={needsLanguageChoice || isSettingsOpen || isContextOpen || isWelcomeVideoOpen}
        tutorialStep={isOnboardingOpen ? tutorialStep : null}
        speakerLabels={speakerLabels}
        view={view}
        onChangeView={setView}
        settings={activeSettings}
        onUpdateSettings={handleUpdateSettings}
        tts={isOnboardingOpen ? { ...tts, speak: () => {} } : tts}
        stt={isOnboardingOpen ? { ...stt, transcript: t('app.onboarding.sampleTranscript'), turns: [], toggleListening: () => {}, simulateSpeech: () => {} } : stt}
        suggestions={isOnboardingOpen ? (view === 'conversation' ? [t('app.onboarding.sampleReply1'), t('app.onboarding.sampleReply2'), t('app.onboarding.sampleReply3')] : []) : suggestions}
        directYes={directYes}
        directNo={directNo}
        loading={isOnboardingOpen ? false : isLoadingSuggestions}
        backgroundRefreshing={isOnboardingOpen ? false : isBackgroundRefreshing}
        hasPendingUpdate={isOnboardingOpen ? false : hasPendingUpdate}
        onApplyPendingUpdate={handleApplyPendingSuggestions}
        hasPreviousSuggestions={isOnboardingOpen ? false : Boolean(previousSuggestions?.suggestions?.length)}
        onRestorePreviousSuggestions={handleRestorePreviousSuggestions}
        justAutoUpdated={isOnboardingOpen ? false : justAutoUpdated}
        repliesSpent={isOnboardingOpen ? false : repliesSpent}
        spokenReplies={isOnboardingOpen ? [] : spokenReplies}
        onSpeak={isOnboardingOpen ? () => {} : handleSelectAndSpeak}
        onSpeakInterruption={isOnboardingOpen ? () => {} : handleSpeakInterruption}
        onSettings={() => setIsSettingsOpen(true)}
        onOpenContext={() => setIsContextOpen(true)}
        onRegenerate={(text) => {
          const lastPartner = [...historyRef.current].reverse().find(m => m.sender === 'partner')?.text;
          const fallback = lastPartner || (activeTopic ? t('app.aboutTopic', { topic: activeTopic }) : t('app.continueConversation'));
          fetchSuggestions(text || fallback, false, activeTopic, settings.userContext, speakMode ? 'speak' : 'reply');
        }}
        conversationStatus={conversationStatus}
        history={isOnboardingOpen ? [{ sender: 'user', text: t('app.onboarding.sampleHistory'), time: t('app.onboarding.sampleTime') }] : history}
        onClearHistory={handleClearHistory}
        onStartNewConversation={handleStartNewConversation}
        savedConversations={isOnboardingOpen ? [] : savedConversations}
        activeConversationId={activeConversationId}
        onLoadConversation={handleLoadConversation}
        onDeleteSavedConversation={handleDeleteSavedConversation}
        onClearSavedConversations={handleClearSavedConversations}
        engine={aiEngine}
        agentLight={agentLight}
        onToggleLight={handleToggleLight}
        calendarEvents={calendarEvents}
        onAddCalendarEvent={handleAddCalendarEvent}
        onDeleteCalendarEvent={handleDeleteCalendarEvent}
        agentActionLog={agentActionLog}
        lastAgentAction={lastAgentAction}
        onProcessCommand={handleProcessAgentCommand}
        voiceLabel={
          activeSettings.ttsMode === 'browser'
            ? t('app.voiceLabel.browser')
            : activeSettings.ttsMode === 'pocket'
            ? t('app.voiceLabel.pocket')
            : activeSettings.edgeVoiceId === 'qwen-clone' && clonedVoiceReady
            ? t('app.voiceLabel.qwen')
            : activeSettings.edgeVoiceId?.startsWith('voice_')
            ? t('app.voiceLabel.personal')
            : (edgeVoices.find(v => v.id === activeSettings.edgeVoiceId)?.name || t('app.voiceLabel.defaultFast'))
        }
        topics={isOnboardingOpen ? [{ name: t('app.onboarding.sampleTopic'), pictogram: 8649 }] : conversationTopics}
        activeTopic={activeTopic}
        activeTopicContext={activeTopicContext}
        onSelectTopic={handleSelectTopic}
        speakMode={speakMode}
        onToggleSpeakMode={handleToggleSpeakMode}
        onCorrectPartnerTurn={isOnboardingOpen ? null : handleCorrectPartnerTurn}
        onRepliesMouseEnter={handleRepliesMouseEnter}
        onRepliesMouseLeave={handleRepliesMouseLeave}
        onRepliesFocusIn={handleRepliesFocusIn}
        onRepliesFocusOut={handleRepliesFocusOut}
        onUserBusyChange={handleUserBusyChange}
      />

      {/* Settings Modal */}
      <SettingsModal
        speakerLabels={speakerLabels}
        isOpen={isSettingsOpen}
        onClose={closeSettings}
        onOpenTutorial={() => { tutorialReturnView.current = view; tts.stop(); setIsSettingsOpen(false); setIsOnboardingOpen(true); }}
        onOpenWelcomeVideo={() => { tts.stop(); setIsSettingsOpen(false); setIsOnboardingOpen(false); setIsWelcomeVideoOpen(true); }}
        guided={isOnboardingOpen}
        voiceAuthenticated={voiceAuthenticated}
        authRequired={authRequired}
        pocketReady={pocketReady}
        onVoiceLogin={onVoiceLogin}
        onLogout={onLogout}
        settings={activeSettings}
        onUpdateSettings={handleUpdateSettings}
        browserVoices={tts.browserVoices}
        edgeVoices={edgeVoices}
        onTestVoice={handleTestVoice}
        preparationCounts={{ frequent: phrasesToPrepare.frequent.length, all: phrasesToPrepare.all.length }}
        onPreparePhrases={(scope, onProgress) => tts.preparePhrases(phrasesToPrepare[scope], onProgress)}
        onCancelPreparation={tts.cancelPreparation}
        onVoiceCloned={(voiceId) => {
          setClonedVoiceReady(true);
          tts.clearCache();
          handleUpdateSettings({
            ttsMode: 'edge-tts',
            edgeVoiceId: voiceId || 'qwen-clone',
            voiceCloned: true,
            userSelectedVoice: false,
            voiceRevision: String(Date.now())
          });
          fetchCuratedVoices().then((voices) => {
            if (voices && voices.length > 0) setEdgeVoices(voices);
          });
        }}
        onPocketSelected={() => {
          tts.clearCache();
          handleUpdateSettings({ ttsMode: pocketReady ? 'pocket' : 'edge-tts', voiceRevision: String(Date.now()) });
        }}
        onPocketRemoved={() => {
          tts.clearCache();
          handleUpdateSettings({
            ttsMode: 'edge-tts',
            edgeVoiceId: clonedVoiceReady ? 'qwen-clone' : getDefaultFastVoiceId(settings.grammaticalForm, edgeVoices, appLang),
            voiceRevision: String(Date.now()),
          });
        }}
      />

      {needsLanguageChoice && (
        <LanguageStartupModal
          onSelectLanguage={(chosenLang) => switchAppLanguage(chosenLang, { fromStartup: true })}
        />
      )}

      {!needsLanguageChoice && isWelcomeVideoOpen && <WelcomeVideoModal
        onClose={({ completed } = {}) => {
          markWelcomeVideoSeen(completed ? 'completed' : 'skipped');
          markOnboardingSkippedIfUnseen();
          setIsWelcomeVideoOpen(false);
        }}
        onStartInteractiveTour={() => {
          markWelcomeVideoSeen('skipped');
          tutorialReturnView.current = view;
          tts.stop();
          setIsWelcomeVideoOpen(false);
          setIsOnboardingOpen(true);
        }}
      />}

      {!needsLanguageChoice && isOnboardingOpen && <OnboardingModal
        onStepChange={handleTutorialStep}
        tts={tts}
        onClose={(nextView) => {
          setView(nextView || tutorialReturnView.current);
          setIsSettingsOpen(false);
          setTutorialStep(null);
          setIsOnboardingOpen(false);
        }}
      />}

      {/* Context Modal */}
      <ContextModal
        isOpen={isContextOpen}
        onClose={closeContext}
        contextValue={settings.userContext || ''}
        onSaveContext={handleSaveContext}
      />
    </div>
    </LanguageProvider>
  );
}

export default App;
