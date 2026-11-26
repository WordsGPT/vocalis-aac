import { AGENT_ENABLED } from '../features';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ArchiveRestore, ArrowLeft, BookOpen, Check, ChevronRight, CircleStop, Clock, Delete, Eye, EyeOff, Folder, Globe, Grid2X2, Heart, History, Keyboard, Layers, Lightbulb, Loader2, MessageSquare, MessageSquarePlus, Mic, MicOff, MoreHorizontal, Palette, Pencil, RefreshCw, Search, Settings, Sparkles, Trash2, Undo2, User, Volume2, X } from 'lucide-react';
import { getBoardCategories, getCoreStrip, getQuickPhrases, getVocabulary, isDefaultQuickPhrases, pictogramPath } from './vocabulary';
import './communication.css';
import { applySuggestedSentence, composeSentence, isRedundantSuggestion, personalForm, spokenTile, suggestSentence } from '../utils/spanish';
import { AgentPanel } from './AgentPanel';
import { ConversationSidebar } from './ConversationSidebar';
import { VisualPlanner } from './VisualPlanner';
import { GuidedPlanner } from './GuidedPlanner';
import { useI18n } from '../i18n';

function readCustomQuick() {
  try {
    const value = JSON.parse(localStorage.getItem('vocalis_quick_phrases'));
    if (Array.isArray(value) && value.every(item => typeof item?.text === 'string' && item.text.trim())) {
      return isDefaultQuickPhrases(value) ? null : value;
    }
  } catch { /* Use default phrases. */ }
  return null;
}

function readSaved() {
  try {
    const value = JSON.parse(localStorage.getItem('vocalis_saved_phrases') || '[]');
    return Array.isArray(value) ? value.filter(item => typeof item === 'string') : [];
  } catch { return []; }
}
function readDraft() {
  try {
    const value = JSON.parse(sessionStorage.getItem('vocalis_draft') || '[]');
    return Array.isArray(value) ? value.filter(item => typeof item?.text === 'string') : [];
  } catch { return []; }
}
function readShowTranscript() {
  try {
    const saved = localStorage.getItem('vocalis_show_transcript');
    return saved !== null ? saved !== 'false' : true;
  } catch { return true; }
}
const normalize = (text, lang = 'es') => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase(lang);

function Picto({ id }) {
  return <img src={pictogramPath(id)} alt="" draggable="false" width="80" height="80" />;
}
function Credits({ prefix }) {
  return <p className="pictogram-credit">{prefix} <a href="https://arasaac.org" target="_blank" rel="noreferrer">ARASAAC</a> · <a href="https://creativecommons.org/licenses/by-nc-sa/4.0/" target="_blank" rel="noreferrer">CC BY-NC-SA</a></p>;
}

const WAVE_WEIGHTS = [0.52, 0.85, 1.0, 0.76, 0.58];
// Modified Fitzgerald key: people yellow, actions green, describing blue, things orange,
// social pink, questions purple, urgent red, time teal, connecting words neutral grey.
const TONE_LEGEND = ['pronoun', 'verb', 'adjective', 'noun', 'social', 'question', 'priority', 'time', 'connector'];
const UNIDENTIFIED_LABELS = new Set(['Voz sin identificar', 'Unidentified voice', 'Interlocutor', 'Speaker']);

function VoiceWaveBars({ level = 0, active = false, pulse = false }) {
  const norm = Math.max(0, Math.min(100, Number(level) || 0)) / 100;
  return (
    <span
      className={'aac-voice-wave' + (active ? ' is-active' : '') + (pulse ? ' is-pulsing' : '')}
      aria-hidden="true"
    >
      {WAVE_WEIGHTS.map((weight, idx) => {
        const heightPct = active
          ? Math.round(24 + Math.min(76, norm * weight * 115))
          : pulse
            ? undefined
            : 26;
        return (
          <span
            key={idx}
            className="aac-voice-wave-bar"
            style={heightPct ? { height: `${heightPct}%` } : undefined}
          />
        );
      })}
    </span>
  );
}

function StaggeredTurnWords({ text = '', animate = false, revealSeq = 0, preRevealedWords = 0 }) {
  const words = useMemo(() => String(text || '').trim().split(/\s+/).filter(Boolean), [text]);
  if (!words.length) return null;
  if (!animate) return <>{text}</>;
  const safePre = Math.max(0, Math.min(words.length, Number(preRevealedWords) || 0));
  const unrevealed = Math.max(1, words.length - safePre);
  const stepMs = Math.min(46, Math.max(16, Math.floor(480 / unrevealed)));

  return (
    <span key={revealSeq} className="aac-staggered-turn">
      {words.map((word, idx) => {
        const isNewWord = idx >= safePre;
        const delayMs = isNewWord ? Math.min(540, (idx - safePre) * stepMs) : 0;
        return (
          <span key={`${idx}-${word}`}>
            {idx > 0 ? ' ' : ''}
            <span
              className={'aac-word' + (isNewWord ? ' is-settling' : '')}
              style={isNewWord ? { '--word-delay': `${delayMs}ms` } : undefined}
            >
              {word}
            </span>
          </span>
        );
      })}
    </span>
  );
}

function LiveStreamingCaption({
  streamingWords = [],
  interimTranscript = '',
  isSpeechDetected = false,
  isTranscribing = false,
  audioLevel = 0,
  capturingLabel,
  confirmingLabel,
}) {
  const words = useMemo(() => {
    if (Array.isArray(streamingWords) && streamingWords.length > 0) return streamingWords;
    const raw = String(interimTranscript || '').trim().split(/\s+/).filter(Boolean);
    return raw.map((word, idx) => ({ key: `${idx}-${word}`, word, isFresh: idx >= raw.length - 1 }));
  }, [streamingWords, interimTranscript]);

  if (words.length > 0) {
    return (
      <div className="aac-live-stream-box" aria-live="off">
        <p className="aac-heard aac-live-stream">
          {words.map((item, idx) => (
            <span key={item.key}>
              {idx > 0 ? ' ' : ''}
              <span className={'aac-stream-word' + (item.isFresh ? ' is-fresh' : '')}>
                {item.word}
              </span>
            </span>
          ))}
          <span className="aac-stream-caret" aria-hidden="true" />
        </p>
      </div>
    );
  }

  if (isSpeechDetected || isTranscribing) {
    return (
      <div className="aac-live-capturing" aria-hidden="true">
        <VoiceWaveBars
          level={audioLevel}
          active={isSpeechDetected}
          pulse={isTranscribing && !isSpeechDetected}
        />
        <span className="aac-word-ghost-track">
          <span className="aac-word-ghost w-short" />
          <span className="aac-word-ghost w-med" />
          <span className="aac-word-ghost w-long" />
        </span>
        <span className="aac-live-capturing-label">
          {isSpeechDetected ? capturingLabel : confirmingLabel}
        </span>
      </div>
    );
  }

  return null;
}

export function CommunicationBoard({
  inert = false,
  tutorialStep = null,
  speakerLabels = true,
  view,
  onChangeView,
  settings = {},
  onUpdateSettings = () => {},
  tts,
  stt,
  suggestions,
  directYes,
  directNo,
  loading,
  backgroundRefreshing = false,
  hasPendingUpdate = false,
  onApplyPendingUpdate = () => {},
  hasPreviousSuggestions = false,
  onRestorePreviousSuggestions = () => {},
  justAutoUpdated = false,
  repliesSpent = false,
  spokenReplies = [],
  onSpeak,
  onSpeakInterruption = null,
  onSettings,
  onOpenContext,
  onRegenerate,
  history,
  onClearHistory,
  onStartNewConversation,
  savedConversations = [],
  activeConversationId = null,
  onLoadConversation = () => {},
  onDeleteSavedConversation = () => {},
  onClearSavedConversations = () => {},
  // Optional: (originalText, correctedText) => void. Replaces a misheard partner turn
  // instead of appending a new one. Falls back to stt.simulateSpeech when not provided.
  onCorrectPartnerTurn = null,
  // Optional: (savedConversation) => void. Re-inserts a deleted saved conversation (undo).
  onRestoreSavedConversation = null,
  voiceLabel,
  engine,
  conversationStatus,
  topics = [],
  activeTopic = null,
  onSelectTopic = () => {},
  speakMode = false,
  onToggleSpeakMode = () => {},
  activeTopicContext = '',
  onRepliesMouseEnter,
  onRepliesMouseLeave,
  onRepliesFocusIn,
  onRepliesFocusOut,
  onUserBusyChange,
  agentLight = { state: 'off', color: 'green', brightness: 100 },
  onToggleLight = () => {},
  calendarEvents = [],
  onAddCalendarEvent = () => {},
  onDeleteCalendarEvent = () => {},
  agentActionLog = [],
  lastAgentAction = null,
  onProcessCommand = () => {},
}) {
  const { lang, isEnglish, setAppLang, t } = useI18n();
  const vocabulary = useMemo(() => getVocabulary(lang), [lang]);
  const boardCategories = useMemo(() => getBoardCategories(lang), [lang]);
  const coreStrip = useMemo(() => getCoreStrip(lang), [lang]);
  const defaultQuick = useMemo(() => getQuickPhrases(lang), [lang]);

  const tabs = useMemo(() => [
    ['board', Grid2X2, t('board.tab.board'), t('board.tabShort.board')],
    ['conversation', MessageSquare, t('board.tab.conversation'), t('board.tabShort.conversation')],
    ['planner-visual', Layers, t('board.tab.plannerVisual'), t('board.tabShort.plannerVisual')],
    ['planner-guided', BookOpen, t('board.tab.plannerGuided'), t('board.tabShort.plannerGuided')],
    ...(AGENT_ENABLED ? [['agent', Sparkles, t('board.tab.agent'), t('board.tabShort.agent')]] : []),
    ['history', History, t('board.tab.history'), t('board.tabShort.history')],
  ], [t]);
  const targetLang = isEnglish ? 'es' : 'en';
  const targetLangName = isEnglish ? 'Español' : 'English';
  const [langConfirmOpen, setLangConfirmOpen] = useState(false);
  const langSwitchRef = useRef(null);
  const [moreOpen, setMoreOpen] = useState(false);
  // The guided tour points at controls that live in the phone "More" menu; keep it open for those steps.
  const tourOpensMore = tutorialStep === 'mode' || tutorialStep === 'visibility' || tutorialStep === 'reset';
  const [deletedConv, setDeletedConv] = useState(null);
  // Text typed by the user for the other person (not heard through the microphone).
  const [typedPartnerText, setTypedPartnerText] = useState('');
  // Misheard text being corrected through "Escribir o corregir".
  const [partnerOriginal, setPartnerOriginal] = useState('');
  const speakerName = useCallback(label => (!label || UNIDENTIFIED_LABELS.has(label) ? t('common.partner') : label), [t]);

  const resolvedDirectYes = directYes || t('common.yes');
  const resolvedDirectNo = directNo || t('common.no');

  const [customQuick, setCustomQuick] = useState(readCustomQuick);
  const quick = customQuick || defaultQuick;
  const [quickText, setQuickText] = useState('');
  const [editingQuick, setEditingQuick] = useState(null);
  const adapt = useCallback(tile => ({ ...tile, text: personalForm(tile.text, settings.grammaticalForm, lang) }), [settings.grammaticalForm, lang]);
  const lastTapRef = useRef({ key: '', time: 0 });
  const [category, setCategory] = useState('core');
  const [showFolders, setShowFolders] = useState(true);
  const [isComposing, setIsComposing] = useState(false);
  const [storedSegments, setStoredSegments] = useState(readDraft);
  const [practiceSegments, setPracticeSegments] = useState([]);
  const segments = tutorialStep ? practiceSegments : storedSegments;
  const setSegments = tutorialStep ? setPracticeSegments : setStoredSegments;
  const [storedUndo, setStoredUndo] = useState([]);
  const [practiceUndo, setPracticeUndo] = useState([]);
  const undo = tutorialStep ? practiceUndo : storedUndo;
  const setUndo = tutorialStep ? setPracticeUndo : setStoredUndo;
  const [query, setQuery] = useState('');
  const [saved, setSaved] = useState(readSaved);
  const [notice, setNotice] = useState('');
  const [manageSaved, setManageSaved] = useState(false);
  const [showMessagePanel, setShowMessagePanel] = useState(() => (
    typeof window !== 'undefined' && window.innerWidth >= 1280 && !(window.innerHeight <= 480 && window.innerWidth > window.innerHeight)
  ));
  const [editReplyMode, setEditReplyMode] = useState(false);
  const [partnerText, setPartnerText] = useState('');
  const [isPartnerOpen, setIsPartnerOpen] = useState(false);
  const partnerDetailsRef = useRef(null);
  const partnerInputRef = useRef(null);
  const [showTranscript, setShowTranscript] = useState(readShowTranscript);
  const toggleTranscript = () => {
    setShowTranscript(prev => {
      const next = !prev;
      try { localStorage.setItem('vocalis_show_transcript', String(next)); } catch { /* Storage error */ }
      return next;
    });
  };

  // Persistent planned phrases and recipient for Planning modes
  const [plannedPhrases, setPlannedPhrases] = useState(() => {
    try {
      const stored = JSON.parse(localStorage.getItem('vocalis_planned_phrases') || '[]');
      return Array.isArray(stored) ? stored : [];
    } catch { return []; }
  });

  const [plannedRecipient, setPlannedRecipient] = useState(() => {
    try {
      return localStorage.getItem('vocalis_planned_recipient') || 'medico';
    } catch { return 'medico'; }
  });

  const handleSelectPlannedRecipient = (newRec) => {
    setPlannedRecipient(newRec);
    try { localStorage.setItem('vocalis_planned_recipient', newRec); } catch {}
  };

  const handleAddPlannedPhrase = (phrase) => {
    setPlannedPhrases((prev) => {
      const updated = [...prev, phrase];
      try { localStorage.setItem('vocalis_planned_phrases', JSON.stringify(updated)); } catch {}
      return updated;
    });
  };

  const handleRemovePlannedPhrase = (id, idx = -1) => {
    setPlannedPhrases((prev) => {
      const updated = prev.filter((p, i) => (p.id ? p.id !== id : i !== idx && i !== id));
      try { localStorage.setItem('vocalis_planned_phrases', JSON.stringify(updated)); } catch {}
      return updated;
    });
  };

  const handleReorderPlannedPhrases = (fromIdx, toIdx) => {
    setPlannedPhrases((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(fromIdx, 1);
      copy.splice(toIdx, 0, item);
      try { localStorage.setItem('vocalis_planned_phrases', JSON.stringify(copy)); } catch {}
      return copy;
    });
  };

  const handleClearPlannedPhrases = () => {
    if (window.confirm(t('board.clearScriptConfirm'))) {
      setPlannedPhrases([]);
      try { localStorage.removeItem('vocalis_planned_phrases'); } catch {}
    }
  };

  const handleInsertIntoComposer = (text) => {
    updateMessage([{ text }]);
    startComposing();
  };
  const input = useRef(null);
  const workspace = useRef(null);
  const scrollArea = useRef(null);
  const sentenceStrip = useRef(null);
  const [prevTutorialStep, setPrevTutorialStep] = useState(tutorialStep);
  const [boardBeforeTutorial, setBoardBeforeTutorial] = useState(null);
  if (tutorialStep !== prevTutorialStep) {
    setPrevTutorialStep(tutorialStep);
    if (tutorialStep && !boardBeforeTutorial) {
      setBoardBeforeTutorial({ category, showFolders, query });
    }
    if (tutorialStep === 'board-tiles') {
      setCategory('core');
      setShowFolders(false);
      setQuery('');
      setPracticeSegments([]);
    }
    if (tutorialStep === 'composer' || tutorialStep === 'speak' || tutorialStep === 'edit') {
      setIsComposing(false);
    }
    if (!tutorialStep) {
      setPracticeSegments([]);
      if (boardBeforeTutorial) {
        setCategory(boardBeforeTutorial.category);
        setShowFolders(boardBeforeTutorial.showFolders);
        setQuery(boardBeforeTutorial.query);
        setBoardBeforeTutorial(null);
      }
    }
  }
  const draft = composeSentence(segments, lang);
  const rawSuggestedSentence = suggestSentence(segments, lang);
  const improvedSentence = isRedundantSuggestion(draft, rawSuggestedSentence, lang) ? '' : rawSuggestedSentence;
  const heard = [stt.transcript, stt.interimTranscript].filter(Boolean).join(' ');
  const lastPartnerMessage = [...(history || [])].reverse().find(m => m.sender === 'partner')?.text || '';
  const canGenerate = Boolean(heard || lastPartnerMessage || activeTopic || speakMode);
  const targetText = heard || lastPartnerMessage || '';
  const isManualMode = settings.responseGenerationMode === 'manual';

  const handleToggleAutoMode = useCallback(() => {
    const newMode = isManualMode ? 'auto' : 'manual';
    if (onUpdateSettings) {
      onUpdateSettings({ responseGenerationMode: newMode, responseGenerationMode_v2: newMode });
    }
    if (newMode === 'auto' && !suggestions.length && canGenerate) {
      onRegenerate(targetText);
    }
  }, [isManualMode, onUpdateSettings, suggestions.length, canGenerate, onRegenerate, targetText]);
  const search = normalize(query.trim(), lang);
  const foldersVisible = showFolders && !search;
  const activeCategory = boardCategories.find(item => item.id === category);
  const pictogramScale = Math.min(160, Math.max(70, Number(settings.pictogramSize) || 100)) / 100;
  const replyTextScale = +(1 + Math.max(-0.08, Math.min(0.14, (pictogramScale - 1) * 0.3))).toFixed(3);
  const pictogramPixels = base => `${Math.round(base * pictogramScale)}px`;
  const pictogramStyle = {
    '--aac-reply-scale': replyTextScale,
    '--aac-tile-min-width': `${Math.min(280, Math.round(200 * pictogramScale))}px`,
    '--aac-tile-min-width-tablet': `${Math.min(230, Math.round(170 * pictogramScale))}px`,
    '--aac-tile-min-width-mobile': `${Math.min(140, Math.round(110 * pictogramScale))}px`,
    '--aac-tile-height': pictogramPixels(163),
    '--aac-tile-height-mobile': pictogramPixels(130),
    '--aac-tile-font': pictogramPixels(18),
    '--aac-tile-font-mobile': `${Math.max(11, Math.round(15 * pictogramScale))}px`,
    '--aac-tile-padding': pictogramPixels(12),
    '--aac-tile-padding-mobile': `${Math.max(4, Math.round(8 * pictogramScale))}px`,
    '--aac-tile-picto': pictogramPixels(96),
    '--aac-tile-picto-mobile': pictogramPixels(75),
    '--aac-core-picto': pictogramPixels(44),
    '--aac-core-picto-mobile': pictogramPixels(32),
    '--aac-quick-picto': pictogramPixels(30),
    '--aac-quick-picto-mobile': pictogramPixels(28),
    '--aac-folder-picto': pictogramPixels(65),
    '--aac-folder-picto-mobile': pictogramPixels(61),
    '--aac-sentence-picto': pictogramPixels(34),
    '--aac-sentence-picto-mobile': pictogramPixels(28),
    '--aac-sentence-picto-short': pictogramPixels(24),
    '--aac-word-symbol-size': pictogramPixels(36),
  };
  const allTiles = useMemo(
    () => [...Object.values(vocabulary).flat().map(adapt), ...saved.map(text => ({ text, pictogram: 9837, category: 'social' }))],
    [vocabulary, adapt, saved]
  );
  const tiles = useMemo(
    () => search
      ? allTiles.filter((tile, i) => normalize(tile.text, lang).includes(search) && allTiles.findIndex(other => other.text === tile.text) === i)
      : category === 'saved' ? saved.map(text => ({ text, pictogram: 9837, category: 'social' })) : (vocabulary[category] || []).map(adapt),
    [search, allTiles, category, saved, vocabulary, adapt, lang]
  );

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const resize = () => {
      if (viewport.scale === 1) workspace.current?.style.setProperty('height', `${viewport.height}px`);
      else workspace.current?.style.removeProperty('height');
    };
    resize();
    viewport.addEventListener('resize', resize);
    return () => viewport.removeEventListener('resize', resize);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(min-width: 1280px) and (min-height: 481px)');
    const onChange = event => setShowMessagePanel(event.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  useEffect(() => {
    if (tutorialStep) return;
    try { sessionStorage.setItem('vocalis_draft', JSON.stringify(segments)); } catch { /* Draft remains available in memory. */ }
    sentenceStrip.current?.scrollTo({ left: sentenceStrip.current.scrollWidth });
  }, [segments, tutorialStep]);

  useEffect(() => {
    onUserBusyChange?.(Boolean(editReplyMode || isComposing || isPartnerOpen));
  }, [editReplyMode, isComposing, isPartnerOpen, onUserBusyChange]);

  useEffect(() => {
    const onKey = event => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || document.querySelector('[role="dialog"]') || event.target.closest('input, textarea, select, [contenteditable=true]')) return;
      if (event.key === 'Escape') tts.stop();
      if (view === 'conversation' && !loading && /^[1-9]$/.test(event.key) && suggestions[Number(event.key) - 1]) {
        event.preventDefault();
        onSpeak(suggestions[Number(event.key) - 1], { fromAutoProtectedSurface: true });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [view, loading, onSpeak, suggestions, tts]);

  function updateMessage(next) {
    setUndo(previous => [...previous.slice(-39), segments]);
    setSegments(next);
    setNotice('');
  }
  function startComposing() {
    const keepPanelOpen = typeof window !== 'undefined' && window.innerWidth >= 1280 && !(window.innerHeight <= 480 && window.innerWidth > window.innerHeight);
    flushSync(() => { setIsComposing(true); if (!keepPanelOpen) setShowMessagePanel(false); setEditReplyMode(false); });
    input.current?.focus();
  }
  const isDuplicateTremorTap = useCallback((key) => {
    const now = performance.now();
    if (lastTapRef.current.key === key && now - lastTapRef.current.time < 180) {
      return true;
    }
    lastTapRef.current = { key, time: now };
    return false;
  }, []);
  function append(tile) {
    if (isDuplicateTremorTap(`tile:${tile.text}`)) return;
    updateMessage([...segments.filter(item => item.text.trim()), { text: tile.text, pictogram: tile.pictogram, connector: tile.connector }]);
    if (!tutorialStep && settings.speakTiles !== false) {
      stt.pauseForPlayback();
      tts.speak(spokenTile(segments, tile, lang), { prepared: true });
    }
  }
  function undoMessage() {
    if (!undo.length) return;
    setSegments(undo[undo.length - 1]);
    setUndo(previous => previous.slice(0, -1));
    setNotice('');
  }
  function eraseLast() {
    if (!segments.length) return;
    const last = segments[segments.length - 1];
    if (last.pictogram || last.connector) updateMessage(segments.slice(0, -1));
    else {
      const text = last.text.trimEnd().replace(/\S+$/, '').trimEnd();
      updateMessage([...segments.slice(0, -1), ...(text ? [{ text }] : [])]);
    }
  }
  function changeView(next) {
    document.activeElement?.closest('input, textarea')?.blur();
    setIsComposing(false);
    const keepPanelOpen = typeof window !== 'undefined' && window.innerWidth >= 1280 && !(window.innerHeight <= 480 && window.innerWidth > window.innerHeight);
    if (!keepPanelOpen) setShowMessagePanel(false);
    setEditReplyMode(false);
    // Leaving the conversation must not deliver the pending segment and fetch replies/prewarm voice.
    // The hook currently ignores this option; see report (useSpeechRecognition.stopListening).
    if (next !== 'conversation' && stt.isListening) stt.stopListening({ suppressSuggestions: true });
    setMoreOpen(false);
    onChangeView(next);
    scrollArea.current?.scrollTo({ top: 0 });
  }
  function openFolders() {
    setShowFolders(true); setQuery(''); setManageSaved(false);
    scrollArea.current?.scrollTo({ top: 0 });
  }
  function openCategory(id) {
    setCategory(id); setShowFolders(false); setQuery(''); setManageSaved(false);
    scrollArea.current?.scrollTo({ top: 0 });
  }
  function savePhrase() {
    if (tutorialStep) return;
    const text = draft.trim();
    if (!text) return;
    const next = [...new Set([...saved, text])];
    try {
      localStorage.setItem('vocalis_saved_phrases', JSON.stringify(next));
      setSaved(next); setNotice(t('board.noticeSaved'));
    } catch { setNotice(t('board.noticeSaveError')); }
  }
  function removePhrase(text) {
    const next = saved.filter(item => item !== text);
    try { localStorage.setItem('vocalis_saved_phrases', JSON.stringify(next)); setSaved(next); }
    catch { setNotice(t('board.noticeRemoveError')); }
  }
  function saveQuick(next) {
    try {
      localStorage.setItem('vocalis_quick_phrases', JSON.stringify(next));
      setCustomQuick(isDefaultQuickPhrases(next) ? null : next);
      setNotice(t('board.noticeQuickSaved'));
      return true;
    } catch { setNotice(t('board.noticeQuickSaveError')); return false; }
  }
  function submitQuick(event) {
    event.preventDefault();
    const text = quickText.trim();
    if (!text) return;
    const next = [...quick];
    if (editingQuick === null) next.push({ text, pictogram: 9837, category: 'social' });
    else next[editingQuick] = { ...next[editingQuick], text };
    if (saveQuick(next)) { setQuickText(''); setEditingQuick(null); }
  }
  function openSettings() {
    stt.pauseForPlayback();
    onSettings();
  }
  function handleResetConversation() {
    if (history?.length > 0 && typeof window !== 'undefined' && typeof window.confirm === 'function') {
      if (!window.confirm(t('board.resetConfirm'))) {
        return;
      }
    }
    document.activeElement?.closest('input, textarea')?.blur();
    setIsComposing(false);
    setEditReplyMode(false);
    setPartnerText('');
    setIsPartnerOpen(false);
    if (partnerDetailsRef.current) partnerDetailsRef.current.open = false;
    (onStartNewConversation || onClearHistory)?.();
  }

  const topicStrip = view === 'conversation' && topics?.length > 0 && (
    <div className="aac-header-topics" role="region" aria-label={t('board.topicsAria')}>
      <span className="aac-topics-label">{t('board.topicsLabel')}</span>
      {topics.map(tp => <button key={tp.name} type="button" className={'aac-topic-chip' + (activeTopic === tp.name ? ' active' : '')}
        aria-pressed={activeTopic === tp.name} title={activeTopic === tp.name ? t('board.topicActiveTitle', { name: tp.name }) : t('board.topicReturnTitle', { name: tp.name })}
        onClick={() => onSelectTopic(tp.name)}><Picto id={tp.pictogram || 9837} /><span>{tp.name}</span>{activeTopic === tp.name && <X size={16} aria-hidden="true" />}</button>)}
    </div>
  );

  const isNaturalOpeningStatus = Boolean(conversationStatus && conversationStatus === t('app.status.turnReady'));
  const latestTurnIsTyped = Boolean(typedPartnerText && stt.transcript && stt.transcript.trim() === typedPartnerText.trim());

  function openPartnerInput() {
    setShowTranscript(true);
    setIsPartnerOpen(true);
    if (partnerDetailsRef.current) partnerDetailsRef.current.open = true;
    if (!partnerText && heard) { setPartnerText(heard); setPartnerOriginal(heard); }
    setTimeout(() => {
      partnerInputRef.current?.focus();
      partnerInputRef.current?.select?.();
      partnerInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 60);
  }

  function submitPartnerText(event) {
    event.preventDefault();
    const text = partnerText.trim();
    if (!text) return;
    partnerInputRef.current?.blur();
    setIsPartnerOpen(false);
    if (partnerDetailsRef.current) partnerDetailsRef.current.open = false;
    const original = partnerOriginal.trim();
    setTypedPartnerText(text);
    if (original && text === original) {
      // Unchanged: ask for replies again without duplicating the turn in history.
      onRegenerate(text);
    } else if (original && onCorrectPartnerTurn) {
      onCorrectPartnerTurn(original, text);
    } else {
      stt.simulateSpeech(text);
    }
    setPartnerText('');
    setPartnerOriginal('');
  }

  function confirmLanguageSwitch() {
    setLangConfirmOpen(false);
    setAppLang(targetLang);
    langSwitchRef.current?.focus();
  }

  function deleteSavedConversation(conv) {
    // With a restore callback we delete immediately and offer Undo; otherwise ask first.
    if (onRestoreSavedConversation) {
      onDeleteSavedConversation(conv.id);
      setDeletedConv(conv);
    } else if (typeof window === 'undefined' || typeof window.confirm !== 'function' || window.confirm(t('board.deleteSavedConvConfirm', { title: conv.title }))) {
      onDeleteSavedConversation(conv.id);
    }
  }

  useEffect(() => {
    if (!deletedConv) return;
    const timer = setTimeout(() => setDeletedConv(null), 10000);
    return () => clearTimeout(timer);
  }, [deletedConv]);

  useEffect(() => {
    if (!langConfirmOpen && !moreOpen) return;
    const onKey = event => {
      if (event.key !== 'Escape') return;
      if (langConfirmOpen) { setLangConfirmOpen(false); langSwitchRef.current?.focus(); }
      if (moreOpen) { setMoreOpen(false); document.getElementById('conversation-more')?.focus(); }
    };
    const onPointer = event => {
      if (langConfirmOpen && !event.target.closest?.('.aac-lang-wrap')) setLangConfirmOpen(false);
      if (moreOpen && !event.target.closest?.('.aac-more-wrap')) setMoreOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointer);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('pointerdown', onPointer); };
  }, [langConfirmOpen, moreOpen]);

  return <div ref={workspace} inert={inert} className={'aac-app aac-view-' + view + (view === 'board' && foldersVisible ? ' aac-show-categories' : '') + (view === 'conversation' && suggestions.length > 0 && suggestions.length <= 6 && !isComposing && !isPartnerOpen ? ' aac-compact-replies' : '') + (pictogramScale >= 1.3 ? ' aac-large-pictograms' : '')} style={pictogramStyle}>
    <a className="aac-skip-link" href="#communication-panel">{t('board.skipToContent')}</a>
    <header className="aac-header">
      <button className="aac-brand" title={t('board.goHomeAria')} onClick={() => { changeView('board'); openFolders(); }}><span className="aac-brand-mark" aria-hidden="true"><Volume2 /></span><span>vocalis</span><span className="sr-only">: {t('board.goHomeAria')}</span></button>
      <span className="aac-brand-caption">{t('board.tagline')}</span>
      <div className="aac-header-actions">
        {voiceLabel && <span className="aac-voice-label">{t('board.voicePrefix')} {voiceLabel}</span>}
        <div className="aac-lang-wrap">
          <button
            ref={langSwitchRef}
            type="button"
            id="header-lang-switch"
            className="aac-tool"
            onClick={() => setLangConfirmOpen(open => !open)}
            aria-label={t('board.langSwitchAria', { target: targetLangName })}
            aria-expanded={langConfirmOpen}
            aria-controls="header-lang-confirm"
            title={t('board.langConfirmBtn', { target: targetLangName })}
          >
            <Globe size={17} aria-hidden="true" />
            <span lang={targetLang}>{targetLangName}</span>
          </button>
          {langConfirmOpen && <div id="header-lang-confirm" className="aac-lang-confirm" role="group" aria-label={t('board.langConfirmGroupAria')}>
            <p>{t('board.langConfirmQuestion', { target: targetLangName })}</p>
            <div>
              <button type="button" className="aac-lang-confirm-btn" onClick={() => { setLangConfirmOpen(false); langSwitchRef.current?.focus(); }}>{t('common.cancel')}</button>
              {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
              <button type="button" className="aac-lang-confirm-btn is-primary" autoFocus onClick={confirmLanguageSwitch}>{t('board.langConfirmBtn', { target: targetLangName })}</button>
            </div>
          </div>}
        </div>
        <button
          type="button"
          id="header-context-btn"
          className={'aac-tool aac-context-tool' + (settings.userContext?.trim() ? ' has-context' : '')}
          onClick={onOpenContext}
          aria-label={settings.userContext?.trim() ? t('board.contextActiveAria') : t('board.contextBtnAria')}
          title={settings.userContext?.trim() ? t('board.contextActiveTitle', { preview: settings.userContext.trim().slice(0, 60) }) : t('board.contextEmptyTitle')}
        >
          <User size={18} aria-hidden="true" />
          <span>{t('board.contextBtn')}</span>
          {settings.userContext?.trim() && <span className="aac-context-dot" aria-hidden="true" />}
        </button>
        {AGENT_ENABLED && <button
          type="button"
          id="header-light-btn"
          className={'aac-tool aac-light-tool' + (agentLight?.state === 'on' ? ' is-lit' : '')}
          onClick={() => changeView('agent')}
          aria-label={t('board.lightBtnAria')}
          title={agentLight?.state === 'on' ? t('board.lightOnTitle', { color: agentLight.color || 'green' }) : t('board.lightOffTitle')}
        >
          <Lightbulb size={18} className={agentLight?.state === 'on' ? 'text-emerald-700' : ''} aria-hidden="true" />
          <span>{t('board.lightBtn')}</span>
          {agentLight?.state === 'on' && (
            <span
              className="aac-light-header-dot"
              style={{
                backgroundColor: agentLight.color === 'green' ? '#22c55e' : (agentLight.color === 'blue' ? '#3b82f6' : '#22c55e')
              }}
              aria-hidden="true"
            />
          )}
        </button>}
        <button id="header-settings-btn" className="aac-tool" onClick={openSettings} aria-label={t('board.settingsBtnAria')}><Settings aria-hidden="true" /><span>{t('board.settingsBtn')}</span></button>
      </div>

    </header>

    <section id="message-composer" className="aac-composer" aria-label={t('board.composerTitle')} hidden={view !== 'board' && !isComposing}>
      <div className="aac-composer-label">
        <span className="aac-composer-title">{t('board.composerTitle')}</span>
        {view !== 'board' ? (
          <div className="aac-composer-header-actions">
            <button
              type="button"
              className="aac-tool aac-hold-floor-btn"
              onClick={() => (onSpeakInterruption || onSpeak)(t('board.holdFloorPhrase'), { prepared: true })}
              aria-label={t('board.holdFloorAria')}
              title={t('board.holdFloorTitle')}
            >
              <Clock size={17} aria-hidden="true" />
              <span>{t('board.holdFloorBtn')}</span>
            </button>
            <button className="aac-tool aac-close-composer" onClick={() => { input.current?.blur(); flushSync(() => setIsComposing(false)); document.getElementById('conversation-write')?.focus(); }}><X size={20} aria-hidden="true" />{t('board.closeKeyboard')}</button>
          </div>
        ) : <span>{t('board.enterToSpeak')}</span>}
      </div>
      <div className="aac-message-line">
        <label className="sr-only" htmlFor="message-draft">{t('board.draftLabel')}</label>
        <textarea id="message-draft" ref={input} rows={2} maxLength={2000} placeholder={view === 'board' ? t('board.draftPlaceholder') : t('board.draftPlaceholderWrite')} value={draft}
          onChange={event => updateMessage(event.target.value ? [{ text: event.target.value }] : [])}
          onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && draft.trim()) { event.preventDefault(); onSpeak(draft); } }} />
        <div className="aac-edit-tools">
          <button className="aac-tool" disabled={!draft} onClick={eraseLast} aria-label={t('board.eraseLastAria')}><Delete aria-hidden="true" /><span>{t('board.eraseLast')}</span></button>
          <button className="aac-tool" disabled={!draft} onClick={() => updateMessage([])} aria-label={t('board.clearMessageAria')}><Trash2 aria-hidden="true" /><span>{t('board.clearMessage')}</span></button>
        </div>
        <button className={'aac-speak ' + (tts.isSpeaking ? 'is-speaking' : '')} aria-label={tts.isSpeaking ? t('common.stop') : t('common.speak')} disabled={!draft.trim() && !tts.isSpeaking} onClick={() => tts.isSpeaking ? tts.stop() : onSpeak(draft)}>
          {tts.isSpeaking ? <CircleStop aria-hidden="true" /> : <Volume2 aria-hidden="true" />}<span>{tts.isSpeaking ? t('common.stop') : t('common.speak')}</span>
        </button>
      </div>
      <div className="aac-sentence-row">
        {view === 'board' && <div className="aac-board-actions"><button className="aac-tool" aria-label={t('board.categories')} title={t('board.categories')} aria-pressed={!!foldersVisible} onClick={openFolders}><Folder size={20} /><span>{t('board.categories')}</span></button><label className="aac-search"><Search size={18} /><input aria-label={t('board.searchAria')} placeholder={t('board.searchPlaceholder')} value={query} onChange={event => setQuery(event.target.value)} />{query && <button aria-label={t('board.clearSearchAria')} onClick={() => setQuery('')}><X size={18} /></button>}</label></div>}
        <div className="aac-sentence-strip" ref={sentenceStrip} role="group" aria-label={t('board.sentenceStripAria')} hidden={!segments.some(item => item.pictogram)}>
          {segments.some(item => item.pictogram) ? segments.map((item, index) => <button key={index} className="aac-sentence-symbol" onClick={() => updateMessage(segments.filter((_, i) => i !== index))} aria-label={t('board.removeFromMessage', { text: spokenTile(segments.slice(0, index), item, lang) })}>
            {item.pictogram && <Picto id={item.pictogram} />}<span>{spokenTile(segments.slice(0, index), item, lang)}</span><X size={14} aria-hidden="true" />
          </button>) : null}
        </div>
        <button className="aac-icon-tool" disabled={!undo.length} onClick={undoMessage} aria-label={t('board.undoAria')} title={t('board.undoTitle')}><Undo2 size={19} aria-hidden="true" /></button>
        <button className="aac-icon-tool" onClick={() => input.current?.focus()} aria-label={t('board.typeAria')} title={t('board.typeTitle')}><Keyboard size={21} aria-hidden="true" /></button>
        <button id="composer-save-phrase" className="aac-icon-tool" disabled={!draft.trim()} onClick={savePhrase} aria-label={t('board.savePhraseAria')} title={t('board.savePhraseTitle')}><Heart size={20} /></button>
      </div>
      {improvedSentence && <div className="aac-sentence-suggestion"><span>{t('board.youCouldSay')} <strong>{improvedSentence}</strong></span><button className="aac-tool" onClick={() => updateMessage(applySuggestedSentence(segments, improvedSentence, lang))}>{t('board.useThisPhrase')}</button><span className="sr-only">{t('board.undoHintSr')}</span></div>}
      {(notice || tts.error) && <p className={tts.error ? 'aac-error' : 'aac-notice'} role="status">{tts.error || notice}</p>}
    </section>
    {/* Always-present live regions (the composer is hidden in Conversation view). */}
    <p className="sr-only" role="status" aria-live="polite">{tts.isSpeaking ? (tts.isLoading ? t('board.preparingVoiceSr') : t('board.speakingSr')) : ''}</p>
    {view !== 'board' && !isComposing && notice && <p className="sr-only" role="status">{notice}</p>}

    <div className="aac-navigation">
      <span className="aac-nav-label">{t('board.navMySpace')}</span>
      <nav className="aac-tabs" aria-label={t('board.navModeAria')}>
        {tabs.map(([id, Icon, label, shortLabel]) => <button type="button" key={id} id={'tab-' + id} aria-pressed={view === id} aria-current={view === id ? 'page' : undefined} aria-controls="communication-panel" onClick={() => changeView(id)}>
          <Icon size={20} aria-hidden="true" /><span className="aac-tab-long">{label}</span><span className="aac-tab-short">{shortLabel}</span>{id === 'conversation' && stt.isListening && <><span className="aac-mic-dot" aria-hidden="true" /><span className="sr-only"> ({t('board.micListening')})</span></>}
        </button>)}
      </nav>
      <div className="aac-quick" role="group" aria-label={t('board.navQuickAria')}>
        <span className="aac-nav-label">{t('board.navOneTap')}</span>
        {quick.map(adapt).map((tile, index) => {
          const lower = (tile.text || '').trim().toLowerCase();
          const isYes = lower === 'sí' || lower === 'si' || lower === 'yes';
          const isNo = lower === 'no';
          const toneClass = tile.category === 'priority' ? 'aac-help' : isYes ? 'aac-quick-yes' : isNo ? 'aac-quick-no' : '';
          return (
            <button
              key={index}
              onClick={() => { if (!isDuplicateTremorTap(`quick:${tile.text}`)) onSpeak(tile.text, { prepared: true }); }}
              className={toneClass + (isYes || isNo ? ' aac-binary-quick' : '')}
            >
              <Picto id={tile.pictogram} />
              <span>{tile.text}<span className="sr-only">{t('board.sayNowSr')}</span></span>
              <Volume2 size={16} aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </div>

    <main className={'aac-scroll-area' + (view === 'conversation' ? ' aac-conversation-workspace' : '')} ref={scrollArea}>
      {view === 'conversation' && <div className="aac-page-heading"><div><h1>{t('board.conversationHeading')}</h1><p>{t('board.conversationSubtitle')}</p></div></div>}
      {view === 'conversation' && <div className="aac-conversation-controls" role="group" aria-label={t('board.controlsAria')}>
        <button type="button" className={'aac-listen ' + (stt.isListening ? 'active' : '')} aria-label={stt.isListening ? t('board.stopListeningAria') : t('board.listenAria')} aria-pressed={stt.isListening} onClick={() => { document.activeElement?.closest('input, textarea')?.blur(); setIsComposing(false); tts.stop(); stt.toggleListening(); }}>{stt.isListening ? <MicOff aria-hidden="true" /> : <Mic aria-hidden="true" />}<span>{stt.isListening ? t('board.pause') : t('board.listen')}</span></button>
        {/* Stable text: only announced when the listening state changes, not on every level tick. */}
        <div className="aac-hearing-status">
          <span role="status">{!stt.isListening ? t('board.micOff') : tts.isSpeaking || tts.isLoading ? t('board.micResumesAfterVoice') : t('board.micListening')}</span>
          {stt.isListening && <meter min="0" max="100" value={stt.audioLevel} aria-label={t('board.micLevelAria')} />}
        </div>
        <button type="button" id="conversation-write" className="aac-tool" aria-label={t('board.write')} aria-expanded={isComposing} aria-controls="message-composer" onClick={() => (isComposing ? (input.current?.blur(), setIsComposing(false)) : startComposing())}><Pencil aria-hidden="true" size={20} /><span className="aac-write-label">{t('board.write')}</span></button>
        <div className="aac-more-wrap">
          <button type="button" id="conversation-more" className="aac-tool aac-more-toggle" aria-label={t('board.moreControlsAria')} aria-expanded={moreOpen || tourOpensMore} aria-controls="conversation-more-menu" onClick={() => setMoreOpen(open => !open)}><MoreHorizontal aria-hidden="true" size={20} /><span>{t('board.moreControls')}</span></button>
          <div id="conversation-more-menu" className={'aac-more-controls' + (moreOpen || tourOpensMore ? ' is-open' : '')}>
            <button
              type="button"
              id="conversation-speak-mode"
              className={'aac-tool aac-speak-mode-btn' + (speakMode ? ' is-active' : '')}
              aria-pressed={speakMode}
              title={speakMode ? t('board.speakModeActiveTitle') : t('board.speakModeInactiveTitle')}
              onClick={() => { setMoreOpen(false); onToggleSpeakMode(); }}
            >
              <Sparkles aria-hidden="true" size={20} />
              <span>{t('board.speakMode')}</span>
              {speakMode && <span className="aac-speak-mode-dot" aria-hidden="true" />}
            </button>
            <button type="button" id="conversation-toggle-transcript" className={'aac-tool aac-transcript-toggle' + (!showTranscript ? ' is-collapsed' : '')} aria-expanded={showTranscript} aria-controls="conversation-hearing" title={showTranscript ? t('board.hideTranscriptAria') : t('board.showTranscriptAria')} onClick={() => { setMoreOpen(false); toggleTranscript(); }}>
              {showTranscript ? <EyeOff aria-hidden="true" size={20} /> : <Eye aria-hidden="true" size={20} />}
              <span>{showTranscript ? t('board.hide') : t('board.show')}<span className="aac-transcript-btn-extra">{t('board.transcriptSuffix')}</span></span>
            </button>
            <button
              type="button"
              id="conversation-reset"
              className="aac-tool aac-reset-conversation"
              title={t('board.newConversationTitle')}
              onClick={() => { setMoreOpen(false); handleResetConversation(); }}
            >
              <MessageSquarePlus aria-hidden="true" size={20} />
              <span className="aac-reset-label">{t('board.newLabel')}<span className="aac-reset-btn-extra">{t('board.newConversationSuffix')}</span></span>
            </button>
          </div>
        </div>
        <button type="button" id="conversation-toggle-messages" className="aac-icon-tool aac-chat-toggle" aria-label={showMessagePanel ? t('board.hideMessagesPanelAria') : t('board.showMessagesPanelAria')} aria-expanded={showMessagePanel} aria-controls="conversation-messages" title={t('board.messagesPanelTitle')} onClick={() => setShowMessagePanel(value => { const next = !value; if (next && typeof window !== 'undefined' && window.innerWidth <= 768) setIsComposing(false); return next; })}><History size={20} aria-hidden="true" /></button>
        {tts.isSpeaking && <button type="button" className="aac-tool" onClick={tts.stop}><CircleStop size={20} aria-hidden="true" />{t('board.stopVoice')}</button>}
      </div>}
      <section id="communication-panel" aria-labelledby={'tab-' + view} className="aac-tab-content" tabIndex={-1}>
        {view === 'board' && <>
          <div className="aac-board-toolbar">
            <div className="aac-breadcrumb">{foldersVisible ? <button className="aac-tool" onClick={() => openCategory('core')}><Grid2X2 size={20} /><span>{t('board.home')}</span></button> : (category !== 'core' || search) && <button className="aac-tool" aria-label={t('board.backToCategoriesAria')} onClick={openFolders}><ArrowLeft size={20} /><span>{t('board.categories')}</span></button>}<div><h1>{search ? t('board.searchWordsTitle') : foldersVisible ? t('board.categories') : category === 'core' ? t('board.wordBoardTitle') : activeCategory?.label}</h1><p>{search ? t('board.searchResults', { count: tiles.length, query }) : foldersVisible ? t('board.foldersSubtitle') : t('board.tilesSubtitle')}</p></div></div>
            <details className="aac-tone-legend">
              <summary><Palette size={18} aria-hidden="true" /><span>{t('board.legendSummary')}</span></summary>
              <ul aria-label={t('board.legendAria')}>
                {TONE_LEGEND.map(tone => <li key={tone} className={'tone-' + tone}><span className="aac-tone-swatch" aria-hidden="true" />{t('board.legend.' + tone)}</li>)}
              </ul>
            </details>
          </div>
          {category === 'core' && !search && !foldersVisible && <button className="aac-tool aac-connectors-link" onClick={() => openCategory('connectors')}>{t('board.connectorsLink')}</button>}
          {category !== 'core' && !search && !foldersVisible && <div className="aac-core-strip" role="group" aria-label={t('board.coreStripAria')}>{coreStrip.map(adapt).map(tile => <button key={tile.text} className={'tone-' + (tile.connector ? 'connector' : tile.category)} onClick={() => append(tile)} aria-label={settings.speakTiles !== false ? t('board.addAndSpeak', { text: tile.text }) : t('board.addOnly', { text: tile.text })}><Picto id={tile.pictogram} /><span>{tile.text}</span></button>)}</div>}
          {category === 'saved' && !search && !foldersVisible && <div className="aac-saved-controls">{!saved.length ? <p>{t('board.savedHint')}</p> : <span />}<button className="aac-tool" aria-pressed={manageSaved} onClick={() => setManageSaved(value => !value)}>{manageSaved ? t('board.finishOrganizing') : t('board.organizePhrases')}</button></div>}
          <div hidden={!!foldersVisible} className="aac-tile-grid" role="group" aria-label={search ? t('board.resultsAria') : t('board.wordsAria')}>
            {tiles.map(tile => <div className="aac-tile-wrap" key={tile.text}>
              <button className={'aac-tile tone-' + (tile.connector ? 'connector' : tile.category)} onClick={() => append(tile)} aria-label={settings.speakTiles !== false ? t('board.addAndSpeak', { text: tile.text }) : t('board.addOnly', { text: tile.text })}>
                {tile.pictogram ? <Picto id={tile.pictogram} /> : <span className="aac-word-symbol" aria-hidden="true">{tile.text}</span>}<span>{tile.text}</span>
              </button>
              {category === 'saved' && !search && !foldersVisible && manageSaved && <button className="aac-remove-saved" aria-label={t('board.deletePhraseAria', { text: tile.text })} onClick={() => removePhrase(tile.text)}><Trash2 size={18} aria-hidden="true" /></button>}
            </div>)}
          </div>
          {!foldersVisible && !tiles.length && <div className="aac-empty"><MessageSquare size={36} /><h2>{search ? t('board.noMatchesTitle') : t('board.yourOwnWordsTitle')}</h2><p>{search ? t('board.noMatchesDesc') : t('board.yourOwnWordsDesc')}</p><button className="aac-tool" onClick={() => input.current?.focus()}><Pencil aria-hidden="true" />{t('board.typeInMessage')}</button></div>}
          {foldersVisible && <nav className="aac-folders" aria-label={t('board.categories')}>
            {boardCategories.map(item => <button key={item.id} className={'aac-folder tone-' + item.category} onClick={() => openCategory(item.id)} aria-label={t('board.openCategoryAria', { label: item.label })}>
              <Folder className="aac-folder-mark" size={17} aria-hidden="true" /><Picto id={item.pictogram} /><span>{item.label}</span><ChevronRight size={18} aria-hidden="true" />
            </button>)}
          </nav>}
          {category === 'saved' && !search && !foldersVisible && <details className="aac-quick-editor">
            <summary>{t('board.quickEditorSummary')}</summary>
            <p>{t('board.quickEditorDesc')}</p>
            <form onSubmit={submitQuick}><label htmlFor="quick-text">{editingQuick === null ? t('board.newQuickPhrase') : t('board.editQuickPhrase')}</label><input id="quick-text" value={quickText} maxLength={200} onChange={event => setQuickText(event.target.value)} required /><button className="aac-tool">{editingQuick === null ? t('board.addBtn') : t('board.saveChangeBtn')}</button>{editingQuick !== null && <button type="button" className="aac-tool" onClick={() => { setEditingQuick(null); setQuickText(''); }}>{t('common.cancel')}</button>}</form>
            <button className="aac-tool" disabled={!draft.trim()} onClick={() => { setQuickText(draft); setEditingQuick(null); }}>{t('board.addMyMessage')}</button>
            <ol>{quick.map((tile, index) => <li key={index}><span>{tile.text}</span><button className="aac-tool" onClick={() => { setEditingQuick(index); setQuickText(tile.text); }}>{t('common.edit')}<span className="sr-only">: {tile.text}</span></button><button className="aac-tool" disabled={index === 0} aria-label={t('board.moveEarlierAria', { text: tile.text })} onClick={() => { const next = [...quick]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; if (saveQuick(next)) { setEditingQuick(null); setQuickText(''); } }}>↑</button><button className="aac-tool" aria-label={t('board.removeQuickAria', { text: tile.text })} onClick={() => { if (saveQuick(quick.filter((_, i) => i !== index))) { setEditingQuick(null); setQuickText(''); } }}>{t('board.removeBtn')}</button></li>)}</ol>
            <p>{t('board.addCommonPhrase')}</p><div className="aac-phrase-presets">{(vocabulary.social || []).slice(0, 5).map(tile => <button key={tile.text} className="aac-tool" disabled={quick.some(item => item.text === tile.text)} onClick={() => saveQuick([...quick, tile])}>{tile.text}</button>)}</div>
          </details>}
          <Credits prefix={t('board.creditsPrefix')} />
        </>}

        {view === 'conversation' && <div className="aac-conversation">
          {/* Sí / No / repeat live in one fixed place: they never move when replies arrive. */}
          <div
            className="aac-reply-quick-actions"
            role="group"
            aria-label={t('board.directRepliesAria')}
            onMouseEnter={onRepliesMouseEnter}
            onMouseLeave={onRepliesMouseLeave}
            onFocus={onRepliesFocusIn}
            onBlur={onRepliesFocusOut}
          >
            <button
              type="button"
              id="conversation-quick-yes"
              className="aac-quick-reply-btn aac-quick-yes"
              onClick={() => { input.current?.blur(); setIsComposing(false); onSpeak(resolvedDirectYes, { prepared: true, fromAutoProtectedSurface: true }); }}
              title={resolvedDirectYes !== t('common.yes') ? t('board.sayPrefix', { text: `"${resolvedDirectYes}"` }) : t('board.sayYesImmediately')}
            >
              <Picto id={5584} />
              <span>{t('common.yes')}<span className="sr-only">{resolvedDirectYes !== t('common.yes') ? ` («${resolvedDirectYes}»)` : t('board.sayNowSr')}</span></span>
              <Volume2 size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              id="conversation-quick-no"
              className="aac-quick-reply-btn aac-quick-no"
              onClick={() => { input.current?.blur(); setIsComposing(false); onSpeak(resolvedDirectNo, { prepared: true, fromAutoProtectedSurface: true }); }}
              title={resolvedDirectNo !== t('common.no') ? t('board.sayPrefix', { text: `"${resolvedDirectNo}"` }) : t('board.sayNoImmediately')}
            >
              <Picto id={5526} />
              <span>{t('common.no')}<span className="sr-only">{resolvedDirectNo !== t('common.no') ? ` («${resolvedDirectNo}»)` : t('board.sayNowSr')}</span></span>
              <Volume2 size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              id="conversation-quick-repeat"
              className="aac-quick-reply-btn aac-quick-repeat"
              onClick={() => { input.current?.blur(); setIsComposing(false); onSpeak(t('board.repeatPhrase'), { prepared: true }); }}
              aria-label={t('board.repeatBtn') + t('board.sayNowSr')}
              title={t('board.repeatTitle')}
            >
              <Picto id={11752} />
              <span>{t('board.repeatBtn')}</span>
              <Volume2 size={16} aria-hidden="true" />
            </button>
          </div>
          {topicStrip}
          {stt.error && <p className="aac-error aac-conversation-error" role="alert">{stt.error}</p>}
          {!showTranscript && !tutorialStep && <div className="aac-hearing-collapsed">
            <button type="button" className="aac-tool aac-show-hearing-btn" onClick={toggleTranscript} aria-label={t('board.showTranscriptAria')}>
              <Eye size={18} aria-hidden="true" />
              <span>{t('board.showTranscriptAria')}</span>
              {stt.turns?.length > 0 && (
                <span className="aac-hearing-badge">
                  {stt.turns.length === 1
                    ? t('board.turnCountSingular', { count: stt.turns.length })
                    : t('board.turnCountPlural', { count: stt.turns.length })}
                </span>
              )}
            </button>
            {(stt.interimTranscript || stt.isSpeechDetected || stt.isTranscribing) && (
              <div className="aac-hearing-live-mini" onClick={toggleTranscript} role="button" tabIndex={0} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleTranscript(); } }} title={t('board.expandLiveTitle')}>
                <VoiceWaveBars level={stt.audioLevel} active={stt.isSpeechDetected} pulse={stt.isTranscribing && !stt.isSpeechDetected} />
                <span className="aac-hearing-live-mini-text">
                  {stt.interimTranscript || (stt.isSpeechDetected ? t('board.liveCapturingShort') : t('board.liveConfirming'))}
                </span>
              </div>
            )}
            <button
              type="button"
              className="aac-tool aac-show-hearing-btn"
              onClick={openPartnerInput}
              aria-label={t('board.writeOrCorrectAria')}
            >
              <Pencil size={18} aria-hidden="true" />
              <span>{t('board.writeOrCorrect')}</span>
            </button>
          </div>}
          <section
            id="conversation-hearing"
            className={
              'aac-hearing' +
              (isPartnerOpen ? ' has-partner-open' : '') +
              (stt.isSpeechDetected || stt.interimTranscript ? ' is-streaming-live' : '')
            }
            aria-label={t('board.hearingSectionAria')}
            hidden={!showTranscript && !tutorialStep}
          >
            <div className="aac-hearing-header">
              <span className="aac-hearing-title"><MessageSquare size={16} aria-hidden="true" />{t('board.whatYouHear')}</span>
              <span className={'aac-transcript-label' + ((stt.isSpeechDetected || stt.interimTranscript || stt.isTranscribing) ? ' is-live' : '')}>
                {(stt.isSpeechDetected || stt.interimTranscript || stt.isTranscribing) && (
                  <VoiceWaveBars
                    level={stt.audioLevel}
                    active={stt.isSpeechDetected}
                    pulse={stt.isTranscribing && !stt.isSpeechDetected}
                  />
                )}
                <span>
                  {stt.interimTranscript && stt.isSpeechDetected
                    ? t('board.liveWordByWord')
                    : stt.isSpeechDetected
                      ? t('board.capturingVoice')
                      : stt.isTranscribing
                        ? t('board.confirmingTurn')
                        : t('board.transcriptionLabel')}
                </span>
              </span>
            </div>
            {speakerLabels && stt.turns?.length ? (
              <ol className="aac-speaker-turns" aria-label={t('board.latestTurnsAria')}>
                {stt.turns.map((turn, index) => {
                  const isLatest = index === stt.turns.length - 1;
                  return (
                    <li key={index}>
                      <strong>{speakerName(turn.speaker_label)}</strong>
                      <span>
                        <StaggeredTurnWords
                          text={turn.text}
                          animate={isLatest && (stt.turnReveal?.seq || 0) > 0}
                          revealSeq={stt.turnReveal?.seq || 0}
                          preRevealedWords={isLatest ? (stt.turnReveal?.preRevealedWords || 0) : 9999}
                        />
                      </span>
                    </li>
                  );
                })}
              </ol>
            ) : stt.transcript ? (
              <p className="aac-heard">
                <StaggeredTurnWords
                  text={stt.transcript}
                  animate={(stt.turnReveal?.seq || 0) > 0}
                  revealSeq={stt.turnReveal?.seq || 0}
                  preRevealedWords={stt.turnReveal?.preRevealedWords || 0}
                />
              </p>
            ) : !(stt.interimTranscript || stt.isSpeechDetected || stt.isTranscribing) ? (
              <p className="aac-heard">
                {speakerLabels ? t('board.emptyHearingSpeakers') : t('board.emptyHearingSimple')}
              </p>
            ) : null}
            <LiveStreamingCaption
              streamingWords={stt.streamingWords}
              interimTranscript={stt.interimTranscript}
              isSpeechDetected={stt.isSpeechDetected}
              isTranscribing={stt.isTranscribing}
              audioLevel={stt.audioLevel}
              capturingLabel={t('board.liveCapturing')}
              confirmingLabel={t('board.liveConfirming')}
            />
            {speakerLabels && stt.turns?.length > 0 && !latestTurnIsTyped && <p className="aac-conversation-note">{stt.diarization === 'estimated' ? t('board.diarizationEstimated') : t('board.diarizationUnavailable')}</p>}
            <details
              ref={partnerDetailsRef}
              className="aac-partner-input"
              open={isPartnerOpen}
              onToggle={event => {
                const isOpen = event.currentTarget.open;
                setIsPartnerOpen(isOpen);
                if (isOpen) openPartnerInput();
              }}
            >
              <summary><span>{t('board.writeOrCorrectSummary')}</span><Pencil size={18} aria-hidden="true" /></summary>
              <form onSubmit={submitPartnerText}>
                <label htmlFor="partner-text" className="sr-only">{t('board.partnerMessageLabel')}</label>
                <input
                  ref={partnerInputRef}
                  id="partner-text"
                  value={partnerText}
                  onChange={event => setPartnerText(event.target.value)}
                  placeholder={heard || t('board.partnerPlaceholder')}
                  maxLength={2000}
                />
                <button type="submit" className="aac-tool" disabled={!partnerText.trim()}>{t('board.generateReplies')}</button>
              </form>
              {partnerOriginal && partnerText.trim() && partnerText.trim() !== partnerOriginal.trim() && <p className="aac-conversation-note">{t('board.correctionNote')}</p>}
            </details>
          </section>
          <div className="aac-reply-heading">
            <div className="aac-reply-heading-title">
              <h2>
                {activeTopic
                  ? t('board.returningToTopic', { topic: activeTopic })
                  : speakMode
                    ? t('board.speakModeHeading')
                    : editReplyMode ? t('board.editReplyHeading') : t('board.defaultReplyHeading')}
              </h2>
              {speakMode && !activeTopic && (
                <button
                  type="button"
                  className="aac-speak-mode-badge"
                  onClick={onToggleSpeakMode}
                  title={t('board.speakModeBadgeTitle')}
                  aria-label={t('board.speakModeBadgeAria')}
                >
                  <Sparkles size={13} aria-hidden="true" />
                  <span>{t('board.speakMode')}</span>
                  <X size={12} aria-hidden="true" />
                </button>
              )}
              {activeTopic && (
                <div className="aac-active-topic-wrap">
                  <button
                    type="button"
                    className="aac-active-topic-badge"
                    onClick={() => onSelectTopic(activeTopic)}
                    title={t('board.clearTopicTitle')}
                    aria-label={t('board.clearTopicAria', { topic: activeTopic })}
                  >
                    <span>{t('board.clearTopicBtn')}</span>
                    <X size={12} aria-hidden="true" />
                  </button>
                  {activeTopicContext && (
                    <span className="aac-topic-context-hint" title={activeTopicContext}>
                      {t('board.topicContextPrefix', { text: activeTopicContext.length > 55 ? activeTopicContext.slice(0, 55) + '…' : activeTopicContext })}
                    </span>
                  )}
                </div>
              )}
            </div>
            <div className="aac-reply-heading-actions">
              <button type="button" className="aac-icon-tool aac-reply-edit-mode" aria-label={editReplyMode ? t('board.backToSpeakReplies') : t('board.pickReplyToEdit')} aria-pressed={editReplyMode} title={editReplyMode ? t('board.backToSpeakReplies') : t('board.editAReply')} onClick={() => setEditReplyMode(value => !value)}><Pencil size={18} aria-hidden="true" /></button>
              {settings.userContext?.trim() && (
                <button
                  type="button"
                  id="conversation-context-chip"
                  className="aac-context-chip"
                  onClick={onOpenContext}
                  title={t('board.contextChipTitle')}
                >
                  <User size={16} aria-hidden="true" />
                  <span className="aac-context-chip-text">
                    {settings.userContext.trim().length > 26
                      ? settings.userContext.trim().slice(0, 26) + '…'
                      : settings.userContext.trim()}
                  </span>
                  <span className="sr-only"> ({t('board.contextBtn')})</span>
                </button>
              )}
              {hasPreviousSuggestions && (
                <button
                  type="button"
                  id="conversation-undo-replies"
                  className="aac-undo-replies-btn"
                  onClick={onRestorePreviousSuggestions}
                  title={t('board.previousRepliesTitle')}
                >
                  <History size={16} aria-hidden="true" />
                  <span>{t('board.previousRepliesBtn')}</span>
                </button>
              )}
              {hasPendingUpdate && (
                <button
                  type="button"
                  id="conversation-apply-pending"
                  className="aac-pending-replies-btn"
                  onClick={onApplyPendingUpdate}
                  title={t('board.pendingRepliesTitle')}
                >
                  <span className="aac-pending-dot" aria-hidden="true" />
                  <span>{t('board.pendingRepliesBtn')}</span>
                </button>
              )}
              <div className="aac-generate-control-group" role="group" aria-label={t('board.generationGroupAria')}>
                <button
                  type="button"
                  className={`aac-auto-toggle-btn ${!isManualMode ? 'is-active' : ''} ${backgroundRefreshing ? 'is-refreshing' : ''}`}
                  onClick={handleToggleAutoMode}
                  role="switch"
                  aria-checked={!isManualMode}
                  title={!isManualMode ? t('board.autoOnTitle') : t('board.autoOffTitle')}
                  aria-label={t('board.autoAria')}
                >
                  <span className="aac-auto-toggle-switch" aria-hidden="true">
                    <span className="aac-auto-toggle-knob" />
                  </span>
                  <span className="aac-auto-toggle-label">{t('board.autoLabel')}</span>
                </button>

                <button
                  type="button"
                  id="conversation-generate-btn"
                  className={`aac-regenerate-btn aac-generate-prominent ${canGenerate ? 'is-ready' : ''} ${loading ? 'is-loading' : ''}`}
                  aria-label={t('board.generateReplies') + ' ' + t('board.generateAiSuffix')}
                  aria-busy={loading}
                  disabled={loading || !canGenerate}
                  onClick={() => onRegenerate(targetText)}
                  title={suggestions.length ? t('board.otherRepliesTitle') : t('board.generateAiAria')}
                >
                  {loading ? (
                    <Loader2 size={16} className="aac-spin" aria-hidden="true" />
                  ) : suggestions.length ? (
                    <RefreshCw size={16} aria-hidden="true" />
                  ) : (
                    <Sparkles size={16} aria-hidden="true" />
                  )}
                  <span className="aac-regenerate-text">{t('board.generateReplies')}</span>
                  <span className="aac-regenerate-short">{t('board.generateShort')}</span>
                </button>
              </div>
            </div>
          </div>
          {loading && !suggestions.length && <p className="aac-loading" role="status"><span className="aac-loading-dot" />{t('board.preparingReplies')}</p>}
          {!isComposing && tts.error && <p className="aac-error" role="alert">{tts.error}</p>}
          {!loading && !suggestions.length && (
            <div className="aac-empty-replies" role="status">
              <span className="aac-empty-mark"><MessageSquare size={28} aria-hidden="true" /></span>
              <h2>{stt.isListening ? t('board.emptyListeningTitle') : t('board.emptyIdleTitle')}</h2>
              <p>
                {conversationStatus || (
                  isManualMode
                    ? (lastPartnerMessage ? t('board.emptyManualReceived') : t('board.emptyManualIdle'))
                    : (stt.isListening ? t('board.emptyAutoListening') : t('board.emptyAutoIdle'))
                )}
              </p>
              <span className="aac-empty-hint">{t('board.emptyRepliesHint')}</span>
            </div>
          )}
          {AGENT_ENABLED && lastAgentAction && (
            <button type="button"
              className="aac-agent-action-banner"
              role="status"
              onClick={() => changeView('agent')}
              title={t('board.agentBannerTitle')}
            >
              <Sparkles size={14} className="text-emerald-700" aria-hidden="true" />
              <span className="aac-agent-action-text">{lastAgentAction.result?.message || t('board.agentActionCompleted')}</span>
              <span className="aac-agent-action-link">{t('board.viewAgent')}</span>
            </button>
          )}
          <div className={'aac-replies' + (suggestions.length ? ' aac-count-' + suggestions.length : '') + (justAutoUpdated ? ' is-just-updated' : '') + (repliesSpent ? ' is-spent' : '')} style={{ '--aac-reply-rows': Math.max(1, Math.ceil(suggestions.length / 3)), '--aac-reply-rows-mobile': Math.max(1, Math.ceil(suggestions.length / 2)) }} aria-busy={loading} onMouseEnter={onRepliesMouseEnter} onMouseLeave={onRepliesMouseLeave} onFocus={onRepliesFocusIn} onBlur={onRepliesFocusOut}>{suggestions.map((text, index) => { const wasSpoken = repliesSpent && spokenReplies.includes(text); return <article key={index} className={'aac-reply' + (wasSpoken ? ' is-spoken' : '')}><button className="aac-reply-speak" onClick={() => { if (editReplyMode) { updateMessage([{ text }]); startComposing(); } else { input.current?.blur(); setIsComposing(false); onSpeak(text, { fromAutoProtectedSurface: true }); } }} aria-label={(editReplyMode ? t('board.editReplyAria', { index: index + 1, text }) : t('board.speakReplyAria', { index: index + 1, text })) + (wasSpoken ? ` (${t('board.replySpoken')})` : '')}><span className="aac-reply-number">{index + 1}</span><span className="aac-reply-text">{text}</span>{wasSpoken && <span className="aac-reply-spoken-badge" aria-hidden="true"><Check size={16} aria-hidden="true" />{t('board.replySpoken')}</span>}<Volume2 size={20} aria-hidden="true" /></button><button className="aac-reply-edit" onClick={() => { updateMessage([{ text }]); startComposing(); }} aria-label={t('board.editReplyShortAria', { index: index + 1 })}><Pencil size={18} aria-hidden="true" /><span>{t('board.editInMyMessage')}</span></button></article>; })}</div>
          <p className="sr-only" role="status">{!loading && suggestions.length ? (suggestions.length === 1 ? t('board.repliesReadyOne') : t('board.repliesReadyMany', { count: suggestions.length })) : ''}</p>
          {conversationStatus && suggestions.length > 0 && !isNaturalOpeningStatus && <p className="aac-conversation-note" role="status">{conversationStatus}</p>}
          {suggestions.length > 0 && <p className="aac-conversation-note aac-reply-instructions">{repliesSpent ? t('board.repliesSpentNote') : t('board.replyInstructions')}{engine === 'heuristic' || engine === 'client-offline' ? t('board.replyInstructionsOffline') : ''}</p>}
        </div>}

        {AGENT_ENABLED && view === 'agent' && (
          <AgentPanel
            agentLight={agentLight}
            onToggleLight={onToggleLight}
            calendarEvents={calendarEvents}
            onAddCalendarEvent={onAddCalendarEvent}
            onDeleteCalendarEvent={onDeleteCalendarEvent}
            userContext={settings.userContext}
            onOpenContextModal={onOpenContext}
            actionLog={agentActionLog}
            onProcessCommand={onProcessCommand}
          />
        )}

        {view === 'planner-visual' && (
          <VisualPlanner
            recipient={plannedRecipient}
            onSelectRecipient={handleSelectPlannedRecipient}
            plannedPhrases={plannedPhrases}
            onAddPlannedPhrase={handleAddPlannedPhrase}
            onRemovePlannedPhrase={handleRemovePlannedPhrase}
            onReorderPlannedPhrases={handleReorderPlannedPhrases}
            onClearPlannedPhrases={handleClearPlannedPhrases}
            onSpeak={onSpeak}
            onInsertIntoComposer={handleInsertIntoComposer}
            settings={settings}
            tts={tts}
          />
        )}

        {view === 'planner-guided' && (
          <GuidedPlanner
            recipient={plannedRecipient}
            onSelectRecipient={handleSelectPlannedRecipient}
            plannedPhrases={plannedPhrases}
            onAddPlannedPhrase={handleAddPlannedPhrase}
            onRemovePlannedPhrase={handleRemovePlannedPhrase}
            onClearPlannedPhrases={handleClearPlannedPhrases}
            onSpeak={onSpeak}
            onInsertIntoComposer={handleInsertIntoComposer}
            settings={settings}
            tts={tts}
          />
        )}

        {view === 'history' && <div className="aac-history">
          <div className="aac-section-heading">
            <div><h1>{t('board.historyTitle')}</h1><p>{t('board.historySubtitle')}</p></div>
            {history.length > 0 && <div className="aac-history-heading-actions">
              <button
                type="button"
                id="history-new-conversation-btn"
                className="aac-tool"
                onClick={handleResetConversation}
                title={t('board.saveAndNewTitle')}
              >
                <MessageSquarePlus size={18} aria-hidden="true" />
                <span>{t('board.saveAndNewBtn')}</span>
              </button>
              <button
                type="button"
                className="aac-tool"
                onClick={() => { if (window.confirm(t('board.clearHistoryConfirm'))) onClearHistory(); }}
              >
                <Trash2 size={18} aria-hidden="true" />
                <span>{t('board.clearHistoryBtn')}</span>
              </button>
            </div>}
          </div>
          {!history.length && !(stt.isTranscribing || stt.interimTranscript) && <div className="aac-empty"><History size={36} /><h2>{t('board.historyEmptyTitle')}</h2><p>{t('board.historyEmptyDesc')}</p></div>}
          <ol>
            {(stt.isTranscribing || stt.interimTranscript) && (
              <li className="aac-history-pending" role="status">
                <div>
                  <small>{t('board.historyPendingLabel')}</small>
                  <p>{stt.interimTranscript || t('board.historyTranscribingFallback')}</p>
                </div>
              </li>
            )}
            {[...history].reverse().map((item, index) => <li key={index} className={item.sender === 'user' ? 'aac-history-self' : ''}><div><small>{item.sender === 'user' ? t('common.you') : speakerLabels ? speakerName(item.speaker_label) : t('common.partner')} · {item.time}</small><p>{item.text}</p></div><button className="aac-icon-tool" aria-label={t('board.editMessageAria', { text: item.text })} onClick={() => { updateMessage([{ text: item.text }]); onChangeView('conversation'); startComposing(); }}><Pencil size={20} aria-hidden="true" /></button><button className="aac-icon-tool" aria-label={t('board.repeatMessageAria', { text: item.text })} onClick={() => onSpeak(item.text)}><Volume2 size={22} aria-hidden="true" /></button></li>)}
          </ol>

          <section id="saved-conversations-panel" className="aac-saved-conversations-panel" aria-label={t('board.savedConvAria')}>
            <div className="aac-saved-conv-header">
              <div>
                <h2>{t('board.savedConvTitle')}</h2>
                <p>
                  {t('board.savedConvDesc')}
                  {savedConversations.length > 0 && <>
                    {' '}
                    <span className="aac-storage-badge">
                      {savedConversations.length} {savedConversations.length === 1 ? t('board.convSingular') : t('board.convPlural')}
                      {' · '}
                      {savedConversations.reduce((acc, c) => acc + (c.messages?.length || 0), 0)} {t('board.msgsShort')}
                    </span>
                  </>}
                </p>
              </div>
              {savedConversations.length > 0 && (
                <button
                  type="button"
                  id="clear-saved-conversations-btn"
                  className="aac-tool aac-clear-storage-btn"
                  onClick={() => {
                    if (window.confirm(t('board.clearSavedConfirm'))) {
                      onClearSavedConversations();
                    }
                  }}
                >
                  <Trash2 size={18} aria-hidden="true" />
                  <span>{t('board.clearStorageBtn', { count: savedConversations.length })}</span>
                </button>
              )}
            </div>
            {!savedConversations.length ? (
              <div className="aac-saved-conv-empty">
                <p>{t('board.savedConvEmpty')}</p>
              </div>
            ) : (
              <div className="aac-saved-conv-grid">
                {savedConversations.map(conv => (
                  <article key={conv.id} className={'aac-saved-conversation-card' + (activeConversationId === conv.id ? ' is-active' : '')}>
                    <div className="aac-saved-conv-card-top">
                      <div className="aac-saved-conv-meta">
                        <h3>{conv.title}</h3>
                        <small>{conv.dateLabel || ''} · {conv.messages?.length || 0} {conv.messages?.length === 1 ? t('board.msgSingular') : t('board.msgPlural')}</small>
                        {Array.isArray(conv.topics) && conv.topics.length > 0 && (
                          <div className="aac-saved-conv-topics">
                            {conv.topics.map(tp => (
                              <span key={tp.name} className="aac-saved-conv-topic-chip">{tp.name}</span>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="aac-saved-conv-actions">
                        <button
                          type="button"
                          className="aac-tool aac-saved-conv-load"
                          onClick={() => {
                            onLoadConversation(conv.id);
                            changeView('conversation');
                          }}
                          aria-label={t('board.resumeConvAria', { title: conv.title })}
                        >
                          <ArchiveRestore size={16} aria-hidden="true" />
                          <span>{t('board.resumeConvBtn')}</span>
                        </button>
                        <button
                          type="button"
                          className="aac-tool aac-saved-conv-delete"
                          onClick={() => deleteSavedConversation(conv)}
                          aria-label={t('board.deleteSavedConvAria', { title: conv.title })}
                        >
                          <Trash2 size={16} aria-hidden="true" />
                          <span>{t('common.delete')}</span>
                        </button>
                      </div>
                    </div>
                    <details className="aac-saved-conv-messages">
                      <summary>{t('board.viewMessages', { count: conv.messages?.length || 0 })}</summary>
                      <div className="aac-saved-conv-msg-list">
                        {(conv.messages || []).map((msg, idx) => (
                          <div key={idx} className={'aac-saved-conv-msg-item' + (msg.sender === 'user' ? ' is-self' : '')}>
                            <div className="aac-saved-conv-msg-body">
                              <small>{msg.sender === 'user' ? t('common.you') : speakerLabels ? speakerName(msg.speaker_label) : t('common.partner')} · {msg.time}</small>
                              <p>{msg.text}</p>
                            </div>
                            <div className="aac-saved-conv-msg-tools">
                              <button
                                type="button"
                                className="aac-icon-tool"
                                aria-label={t('board.editSavedMsgAria', { text: msg.text })}
                                onClick={() => {
                                  updateMessage([{ text: msg.text }]);
                                  onChangeView('conversation');
                                  startComposing();
                                }}
                              >
                                <Pencil size={18} aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                className="aac-icon-tool"
                                aria-label={t('board.repeatSavedMsgAria', { text: msg.text })}
                                onClick={() => onSpeak(msg.text)}
                              >
                                <Volume2 size={18} aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </details>
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>}
      </section>
    </main>
    {view === 'conversation' && (
      <ConversationSidebar
        history={history}
        speakerLabels={speakerLabels}
        isOpen={showMessagePanel}
        liveInterimText={stt.interimTranscript}
        liveStreamingWords={stt.streamingWords}
        isSpeechDetected={stt.isSpeechDetected}
        isTranscribing={stt.isTranscribing}
        onResetConversation={handleResetConversation}
        savedConversations={savedConversations}
        activeConversationId={activeConversationId}
        onLoadConversation={onLoadConversation}
        onDeleteSavedConversation={id => { const conv = savedConversations.find(item => item.id === id); if (conv) deleteSavedConversation(conv); }}
        onClearSavedConversations={onClearSavedConversations}
        onClose={() => { flushSync(() => setShowMessagePanel(false)); document.getElementById('conversation-toggle-messages')?.focus(); }}
      />
    )}
    {deletedConv && onRestoreSavedConversation && <div className="aac-undo-toast" role="status">
      <span>{t('board.convDeleted', { title: deletedConv.title })}</span>
      <button type="button" className="aac-tool" onClick={() => { onRestoreSavedConversation(deletedConv); setDeletedConv(null); }}><Undo2 size={18} aria-hidden="true" />{t('board.undoDelete')}</button>
      <button type="button" className="aac-icon-tool" aria-label={t('common.close')} onClick={() => setDeletedConv(null)}><X size={18} aria-hidden="true" /></button>
    </div>}
  </div>;
}
