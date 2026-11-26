import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  X,
  Volume2,
  Sparkles,
  Mic,
  Sliders,
  Globe,
  FileText,
  Download,
  Trash2,
  DollarSign,
  RefreshCw,
  Layers,
  LayoutGrid,
  MessageSquareText,
  Ear,
  CircleHelp,
  Wrench,
  Check,
} from 'lucide-react';
import { VoiceCloner } from './VoiceCloner';
import { PocketCloner } from './PocketCloner';
import { AccessPanel } from './AccessPanel';
import { pictogramPath } from './vocabulary';
import { exportAuditTranscript, clearAuditLogs, fetchMeteringSummary, resetMeteringStats } from '../services/api';
import { sortBrowserVoicesCastilianFirst } from '../hooks/useTTS';
import { useI18n } from '../i18n';
import './settings.css';

function sortBrowserVoicesEnglishFirst(browserVoices = []) {
  if (!Array.isArray(browserVoices)) return [];
  const rank = (voice) => {
    const lang = String(voice?.lang || '').trim();
    if (/^en[-_]us$/i.test(lang)) return voice?.default ? 0 : 1;
    if (/^en[-_]/i.test(lang) || /^en$/i.test(lang)) return 2;
    return 3;
  };
  return [...browserVoices].sort((a, b) => rank(a) - rank(b));
}

// Everyday sections first; "advanced" (developer/maintainer options) always last.
// The onboarding tour opens Settings in `guided` mode and expects its targets in this
// top-to-bottom order, so guided mode stacks the everyday sections in this order.
const SECTIONS = [
  { id: 'general', Icon: Globe },
  { id: 'voice', Icon: Volume2 },
  { id: 'board', Icon: LayoutGrid },
  { id: 'replies', Icon: MessageSquareText },
  { id: 'listening', Icon: Ear },
  { id: 'help', Icon: CircleHelp, guided: false },
  { id: 'advanced', Icon: Wrench, guided: false },
];
const SECTION_IDS = SECTIONS.map((section) => section.id);
const SECTION_STORAGE_KEY = 'vocalis_settings_section';
const PHONE_QUERY = '(max-width: 639px)';

function readStoredSection() {
  try {
    const stored = sessionStorage.getItem(SECTION_STORAGE_KEY);
    return SECTION_IDS.includes(stored) ? stored : SECTION_IDS[0];
  } catch {
    return SECTION_IDS[0];
  }
}

function useIsPhone() {
  const [isPhone, setIsPhone] = useState(() => typeof window !== 'undefined' && Boolean(window.matchMedia?.(PHONE_QUERY).matches));
  useEffect(() => {
    const query = window.matchMedia?.(PHONE_QUERY);
    if (!query) return undefined;
    const update = () => setIsPhone(query.matches);
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, []);
  return isPhone;
}

function VoiceChoice({ id, selected, disabled, title, desc, note, selectedLabel, onClick }) {
  return (
    <button
      type="button"
      id={id}
      aria-pressed={selected}
      disabled={disabled}
      onClick={onClick}
      className="settings-choice"
    >
      <span className="settings-choice-title">
        <span>{title}</span>
        {selected && (
          <span className="settings-choice-tag"><Check aria-hidden="true" />{selectedLabel}</span>
        )}
      </span>
      <span className="settings-choice-desc">{desc}</span>
      {note && <span className="settings-choice-note">{note}</span>}
    </button>
  );
}

export function SettingsModal({
  speakerLabels = true,
  isOpen,
  onClose,
  onOpenTutorial,
  onOpenWelcomeVideo,
  guided = false,
  initialSection,
  onLogout,
  voiceAuthenticated,
  authRequired = false,
  pocketReady,
  onVoiceLogin,
  settings,
  onUpdateSettings,
  browserVoices = [],
  edgeVoices = [],
  onTestVoice,
  preparationCounts = { frequent: 0, all: 0 },
  onPreparePhrases,
  onCancelPreparation,
  onVoiceCloned,
  onPocketSelected,
  onPocketRemoved,
}) {
  const { lang, isEnglish, setAppLang, t } = useI18n();
  const dialogRef = useRef(null);
  const bodyRef = useRef(null);
  const tabRefs = useRef({});
  const isPhone = useIsPhone();
  // The component stays mounted while closed, so this remembers the last section for the session.
  const [activeSection, setActiveSection] = useState(readStoredSection);
  const [preparing, setPreparing] = useState(false);
  const [preparingScope, setPreparingScope] = useState(null);
  const [preparationStatus, setPreparationStatus] = useState('');
  const [auditMessage, setAuditMessage] = useState('');
  const [isAuditActionLoading, setIsAuditActionLoading] = useState(false);
  const [meteringData, setMeteringData] = useState(null);
  const [isMeteringLoading, setIsMeteringLoading] = useState(false);
  const [meteringError, setMeteringError] = useState(false);
  const [personalVoiceInputDraft, setPersonalVoiceInputDraft] = useState(null);

  const formatCalls = (count = 0) => {
    const n = Number(count) || 0;
    return n === 1
      ? t('settings.meteringCallSingular', { count: n })
      : t('settings.meteringCallPlural', { count: n });
  };

  const committedPersonalVoice = settings.edgeVoiceId?.startsWith('voice_') ? settings.edgeVoiceId : '';
  const personalVoiceDraft = personalVoiceInputDraft !== null ? personalVoiceInputDraft : committedPersonalVoice;

  const selectSection = useCallback((id, { focus = false } = {}) => {
    if (!SECTION_IDS.includes(id)) return;
    setActiveSection(id);
    try { sessionStorage.setItem(SECTION_STORAGE_KEY, id); } catch { /* storage unavailable */ }
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
    const tab = tabRefs.current[id];
    if (tab) {
      if (focus) tab.focus();
      tab.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }
  }, []);

  // Deep link: callers may open Settings at a specific section.
  useEffect(() => {
    if (!isOpen || !initialSection || !SECTION_IDS.includes(initialSection)) return undefined;
    const timer = setTimeout(() => selectSection(initialSection), 0);
    return () => clearTimeout(timer);
  }, [isOpen, initialSection, selectSection]);

  const fetchMetering = useCallback(async () => {
    try {
      const data = await fetchMeteringSummary();
      if (data && typeof data.total_spend_usd === 'number') {
        setMeteringData(data);
        setMeteringError(false);
      } else {
        setMeteringError(true);
      }
    } catch {
      setMeteringError(true);
    } finally {
      setIsMeteringLoading(false);
    }
  }, []);

  const loadMetering = async () => {
    setIsMeteringLoading(true);
    await fetchMetering();
  };

  const handleResetMetering = async () => {
    if (!window.confirm(t('settings.meteringResetConfirm'))) return;
    setIsMeteringLoading(true);
    try {
      const result = await resetMeteringStats();
      if (!result) setMeteringError(true);
      await fetchMetering();
    } catch {
      setMeteringError(true);
      setIsMeteringLoading(false);
    }
  };

  // Usage metering is only shown in "Avanzado"; fetch it when that section is opened.
  const advancedVisible = isOpen && !guided && activeSection === 'advanced';
  useEffect(() => {
    if (!advancedVisible) return undefined;
    const timer = setTimeout(() => {
      setIsMeteringLoading(true);
      fetchMetering();
    }, 0);
    return () => clearTimeout(timer);
  }, [advancedVisible, fetchMetering]);

  const handleDownloadAudit = async () => {
    setIsAuditActionLoading(true);
    setAuditMessage(t('settings.auditFetching'));
    try {
      const text = await exportAuditTranscript();
      const trimmed = (text || '').trim();
      if (!trimmed || /^no hay registros de auditor[ií]a/i.test(trimmed)) {
        setAuditMessage(t('settings.auditEmpty'));
        return;
      }
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `vocalis_audit_${new Date().toISOString().slice(0, 10)}.txt`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      // Revoking synchronously can cancel the download in some browsers.
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      setAuditMessage(t('settings.auditDownloaded'));
    } catch {
      setAuditMessage(t('settings.auditDownloadError'));
    } finally {
      setIsAuditActionLoading(false);
    }
  };

  const handleClearAudit = async () => {
    if (!window.confirm(t('settings.auditClearConfirm'))) {
      return;
    }
    setIsAuditActionLoading(true);
    setAuditMessage(t('settings.auditClearing'));
    try {
      await clearAuditLogs();
      setAuditMessage(t('settings.auditCleared'));
    } catch {
      setAuditMessage(t('settings.auditClearError'));
    } finally {
      setIsAuditActionLoading(false);
    }
  };

  const pictogramSize = Math.min(160, Math.max(70, Number(settings.pictogramSize) || 100));
  const isQwen = edgeVoices.some((v) => v.id === 'qwen-clone') || (!authRequired && !edgeVoices.some((v) => v.id === 'Puck'));
  const hasClonedQwen = edgeVoices.some((v) => v.id === 'qwen-clone' && v.ready === true) || Boolean(settings.voiceCloned);
  const preferredNeuralId = isEnglish
    ? (settings.grammaticalForm === 'feminine' ? 'en-US-JennyNeural' : 'en-US-GuyNeural')
    : (settings.grammaticalForm === 'feminine' ? 'es-ES-ElviraNeural' : 'es-ES-AlvaroNeural');
  const defaultFastVoiceId = hasClonedQwen
    ? 'qwen-clone'
    : (edgeVoices.find((v) => v.id === preferredNeuralId)?.id
      || edgeVoices.find((v) => v.id === (settings.grammaticalForm === 'feminine' ? 'Aoede' : 'Puck'))?.id
      || edgeVoices.find((v) => v.id === (settings.grammaticalForm === 'feminine' ? 'Kore' : 'Charon'))?.id
      || edgeVoices.find((v) => v.id !== 'qwen-clone' && v.id !== 'gemini-personal' && (isEnglish ? /^en[-_]/i : /^es[-_]es$/i).test(String(v.lang || '').trim()))?.id
      || edgeVoices.find((v) => v.id !== 'qwen-clone' && v.id !== 'gemini-personal')?.id
      || preferredNeuralId);
  const sortedBrowserVoices = isEnglish
    ? sortBrowserVoicesEnglishFirst(browserVoices)
    : sortBrowserVoicesCastilianFirst(browserVoices);
  const isServerMode = settings.ttsMode === 'edge-tts' || settings.ttsMode === 'qwen';
  const serverEngineName = isQwen
    ? `${t('settings.voiceEngineQwen')} · ${t('settings.badgeGpuServer')}`
    : `${t('settings.voiceEngineGemini')} · ${t('settings.badgeGeminiServer')}`;

  const preparePhrases = async (scope) => {
    setPreparing(true);
    setPreparingScope(scope);
    setPreparationStatus(scope === 'all' ? t('settings.prepStatusAll') : t('settings.prepStatusFrequent'));
    try {
      const result = await onPreparePhrases(scope, (completed, total) => setPreparationStatus(t('settings.prepProgress', { completed, total })));
      setPreparationStatus(result.cancelled
        ? t('settings.prepCancelled', { completed: result.completed })
        : result.failed
          ? t('settings.prepFailed', { completed: result.completed, total: result.total })
          : t('settings.prepDone', { completed: result.completed, total: result.total }));
    } catch {
      setPreparationStatus(t('settings.prepError'));
    } finally {
      setPreparing(false);
      setPreparingScope(null);
    }
  };

  useEffect(() => {
    if (!isOpen || guided) return undefined;
    const previous = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialogRef.current?.focus();
    const handleKey = (event) => {
      if (event.key === 'Escape') { event.stopPropagation(); onClose(); }
      if (event.key !== 'Tab') return;
      // Inactive tabs use a roving tabindex of -1 and are not Tab stops.
      const nodes = [...dialogRef.current.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], summary, [tabindex="0"]')]
        .filter((node) => node.getClientRects().length && node.tabIndex >= 0);
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    const dialog = dialogRef.current;
    dialog?.addEventListener('keydown', handleKey);
    return () => {
      dialog?.removeEventListener('keydown', handleKey);
      document.body.style.overflow = overflow;
      previous?.focus();
    };
  }, [isOpen, onClose, guided]);

  if (!isOpen) return null;

  const handleTabKeyDown = (event) => {
    const focusedId = String(event.target?.id || '').replace('settings-tab-', '');
    const index = SECTION_IDS.includes(focusedId) ? SECTION_IDS.indexOf(focusedId) : SECTION_IDS.indexOf(activeSection);
    let next = null;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (index + 1) % SECTION_IDS.length;
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (index - 1 + SECTION_IDS.length) % SECTION_IDS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = SECTION_IDS.length - 1;
    if (next === null) return;
    event.preventDefault();
    selectSection(SECTION_IDS[next], { focus: true });
  };

  const sectionContent = {
    general: (
      <>
        <div id="app-language-section" className="settings-group">
          <h4 className="settings-group-title">{t('settings.appLanguageTitle')}</h4>
          <p className="settings-help">{t('settings.appLanguageDesc')}</p>
          <div className="settings-choice-grid settings-choice-grid-2" role="group" aria-label={t('settings.appLanguageTitle')}>
            <VoiceChoice
              id="settings-lang-es"
              selected={lang === 'es'}
              onClick={() => setAppLang('es')}
              title={<span lang="es">{t('settings.appLanguageEs')}</span>}
              desc="es-ES"
              selectedLabel={t('settings.selectedTag')}
            />
            <VoiceChoice
              id="settings-lang-en"
              selected={lang === 'en'}
              onClick={() => setAppLang('en')}
              title={<span lang="en">{t('settings.appLanguageEn')}</span>}
              desc="en-US"
              selectedLabel={t('settings.selectedTag')}
            />
          </div>
        </div>

        {!isEnglish && (
          <div className="settings-group">
            <label htmlFor="grammatical-form" className="settings-label">{t('settings.grammaticalFormLabel')}</label>
            <select
              id="grammatical-form"
              className="settings-input"
              value={settings.grammaticalForm || 'masculine'}
              onChange={(event) => onUpdateSettings({ grammaticalForm: event.target.value })}
              aria-describedby="grammatical-form-help"
            >
              <option value="masculine">{t('settings.grammaticalFormMasculine')}</option>
              <option value="feminine">{t('settings.grammaticalFormFeminine')}</option>
            </select>
            <p id="grammatical-form-help" className="settings-help settings-help-after">{t('settings.grammaticalFormHelp')}</p>
          </div>
        )}

        {authRequired && (
          <div className="settings-group settings-group-plain">
            <AccessPanel authenticated={voiceAuthenticated} onLogin={onVoiceLogin} onLogout={onLogout} />
          </div>
        )}
      </>
    ),

    voice: (
      <>
        <div className="settings-test-row">
          <button type="button" data-tour="voice-test" onClick={onTestVoice} className="settings-btn settings-btn-primary">
            <Volume2 aria-hidden="true" />
            {t('settings.testVoice')}
          </button>
        </div>

        <div className="settings-group">
          <h4 className="settings-group-title" id="voice-choice-title">{t('settings.voiceChoiceTitle')}</h4>
          <div data-tour="voice-type" className="settings-choice-grid" role="group" aria-labelledby="voice-choice-title">
            <VoiceChoice
              id="tts-mode-qwen"
              selected={isServerMode}
              onClick={() => onUpdateSettings({ ttsMode: 'edge-tts', edgeVoiceId: settings.edgeVoiceId || defaultFastVoiceId })}
              title={hasClonedQwen ? t('settings.voiceOptionMineTitle') : t('settings.voiceOptionServerTitle')}
              desc={hasClonedQwen ? t('settings.voiceOptionMineDesc') : t('settings.voiceOptionServerDesc')}
              selectedLabel={t('settings.selectedTag')}
            />
            <VoiceChoice
              id="tts-mode-pocket"
              selected={settings.ttsMode === 'pocket'}
              disabled={!pocketReady}
              onClick={() => onUpdateSettings({ ttsMode: 'pocket' })}
              title={t('settings.voiceOptionDeviceTitle')}
              desc={t('settings.voiceOptionDeviceDesc')}
              note={!pocketReady ? t('settings.voiceOptionDeviceUnavailable') : null}
              selectedLabel={t('settings.selectedTag')}
            />
            <VoiceChoice
              id="tts-mode-browser"
              selected={settings.ttsMode === 'browser'}
              onClick={() => onUpdateSettings({ ttsMode: 'browser' })}
              title={t('settings.voiceOptionSystemTitle')}
              desc={t('settings.voiceOptionSystemDesc')}
              selectedLabel={t('settings.selectedTag')}
            />
          </div>

          {isServerMode && (
            <div className="settings-field">
              <label htmlFor="server-voice" className="settings-label">{t('settings.chooseVoiceLabel')}</label>
              <select
                id="server-voice"
                value={settings.edgeVoiceId || defaultFastVoiceId}
                onChange={(e) => onUpdateSettings({ edgeVoiceId: e.target.value, userSelectedVoice: true })}
                className="settings-input"
              >
                {isQwen && (
                  <option value="qwen-clone" disabled={!hasClonedQwen && settings.edgeVoiceId !== 'qwen-clone'}>
                    {hasClonedQwen
                      ? t('settings.qwenCloneReady')
                      : t('settings.qwenClonePrompt')}
                  </option>
                )}
                {settings.edgeVoiceId?.startsWith('voice_') && (
                  <option value={settings.edgeVoiceId}>{t('settings.geminiPersonalVoice')}</option>
                )}
                {edgeVoices.filter((v) => (isQwen ? v.id !== 'qwen-clone' : true)).map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name} ({v.lang})
                  </option>
                ))}
              </select>
            </div>
          )}

          {settings.ttsMode === 'browser' && (
            <div className="settings-field">
              <label htmlFor="browser-voice" className="settings-label">{t('settings.chooseVoiceLabel')}</label>
              <select
                id="browser-voice"
                value={settings.browserVoiceURI || ''}
                onChange={(e) => onUpdateSettings({ browserVoiceURI: e.target.value })}
                className="settings-input"
              >
                <option value="">{isEnglish ? t('settings.browserVoiceAutoEn') : 'Automática · Español de España (es-ES)'}</option>
                {sortedBrowserVoices.map((v) => (
                  <option key={v.voiceURI} value={v.voiceURI}>
                    {v.name} ({v.lang}) {v.default ? t('settings.defaultTag') : ''}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        <div className="settings-group">
          <h4 className="settings-group-title">{t('settings.voiceSoundTitle')}</h4>
          {settings.ttsMode === 'pocket' ? (
            <p className="settings-help" role="note">{t('settings.pocketNoRatePitch')}</p>
          ) : (
            <div data-tour="voice-speed" className="settings-range-grid">
              <div className="settings-range">
                <div className="settings-range-head">
                  <label htmlFor="speech-rate" className="settings-label">{t('settings.speechRate')}</label>
                  <output htmlFor="speech-rate" className="settings-value">{settings.speechRate || 1.0}x</output>
                </div>
                <input
                  id="speech-rate"
                  type="range"
                  min="0.6"
                  max="1.5"
                  step="0.05"
                  value={settings.speechRate || 1.0}
                  onChange={(e) => onUpdateSettings({ speechRate: parseFloat(e.target.value) })}
                />
              </div>
              <div className="settings-range">
                <div className="settings-range-head">
                  <label htmlFor="speech-pitch" className="settings-label">{t('settings.speechPitch')}</label>
                  <output htmlFor="speech-pitch" className="settings-value">{settings.speechPitch || 1.0}x</output>
                </div>
                <input
                  id="speech-pitch"
                  type="range"
                  min="0.7"
                  max="1.3"
                  step="0.05"
                  value={settings.speechPitch || 1.0}
                  onChange={(e) => onUpdateSettings({ speechPitch: parseFloat(e.target.value) })}
                />
              </div>
            </div>
          )}
        </div>

        <div className="settings-group" id="settings-clone-voice">
          <h4 className="settings-group-title">{t('settings.cloneTitle')}</h4>
          {isServerMode && (
            <VoiceCloner
              onCloned={(voiceId) => {
                const newId = voiceId || (isQwen ? 'qwen-clone' : 'Puck');
                onUpdateSettings({ edgeVoiceId: newId });
                onVoiceCloned?.(newId);
              }}
              authenticated={voiceAuthenticated}
              authRequired={authRequired}
              isQwen={isQwen}
            />
          )}
          {settings.ttsMode === 'pocket' && (
            <PocketCloner available={pocketReady} onSelected={onPocketSelected} onRemoved={onPocketRemoved} />
          )}
          {!isServerMode && settings.ttsMode !== 'pocket' && (
            <p className="settings-help">{t('settings.cloneBrowserHint')}</p>
          )}
        </div>
      </>
    ),

    board: (
      <>
        <div data-tour="tile-size" className="settings-group">
          <div className="settings-range-head">
            <label htmlFor="pictogram-size" className="settings-label">{t('settings.tileSizeLabel')}</label>
            <output htmlFor="pictogram-size" className="settings-value">{pictogramSize}%</output>
          </div>
          <div className="settings-size-row">
            <input
              id="pictogram-size"
              type="range"
              min="70"
              max="160"
              step="10"
              value={pictogramSize}
              onChange={(event) => onUpdateSettings({ pictogramSize: Number(event.target.value) })}
              aria-describedby="pictogram-size-help"
            />
            <div
              className="settings-size-preview"
              style={{ width: Math.round((75 * pictogramSize) / 100), height: Math.round((85 * pictogramSize) / 100) }}
              aria-hidden="true"
            >
              <img src={pictogramPath(5441)} alt="" draggable="false" width={Math.round((48 * pictogramSize) / 100)} height={Math.round((48 * pictogramSize) / 100)} />
              <span style={{ fontSize: Math.max(10, Math.round((12 * pictogramSize) / 100)) }}>{t('settings.tileSizePreviewWord')}</span>
            </div>
          </div>
          <p id="pictogram-size-help" className="settings-help settings-help-after">{t('settings.tileSizeHelp')}</p>
        </div>

        <div className="settings-group">
          <label data-tour="tile-speech" className="settings-check">
            <input
              type="checkbox"
              checked={settings.speakTiles !== false}
              onChange={(event) => onUpdateSettings({ speakTiles: event.target.checked })}
              className="settings-checkbox"
            />
            <span><strong>{t('settings.speakTilesTitle')}</strong><span className="settings-help">{t('settings.speakTilesDesc')}</span></span>
          </label>
        </div>

        <div className="settings-group">
          <h4 className="settings-group-title">{t('settings.prepareTitle')}</h4>
          <p className="settings-help">{t('settings.prepareHelp')}</p>
          {settings.ttsMode === 'browser' && <p className="settings-help" role="note">{t('settings.prepareBrowserNote')}</p>}
          <div className="settings-actions">
            <button
              type="button"
              onClick={() => preparePhrases('frequent')}
              disabled={preparing || settings.ttsMode === 'browser'}
              className="settings-btn settings-btn-primary"
            >
              {preparingScope === 'frequent' ? t('settings.preparing') : t('settings.prepareFrequent', { count: preparationCounts.frequent })}
            </button>
            <button
              type="button"
              onClick={() => preparePhrases('all')}
              disabled={preparing || settings.ttsMode === 'browser'}
              className="settings-btn"
            >
              {preparingScope === 'all' ? t('settings.preparingAll') : t('settings.prepareAll', { count: preparationCounts.all })}
            </button>
            {preparing && (
              <button type="button" onClick={() => onCancelPreparation?.()} className="settings-btn">
                {t('common.stop')}
              </button>
            )}
          </div>
          {preparationStatus && <p className="settings-status" role="status">{preparationStatus}</p>}
        </div>
      </>
    ),

    replies: (
      <>
        <div className="settings-group">
          <div className="settings-field settings-field-first">
            <label htmlFor="response-tone" className="settings-label">{t('settings.toneLabel')}</label>
            <select
              id="response-tone"
              value={settings.tone || 'natural'}
              onChange={(e) => onUpdateSettings({ tone: e.target.value })}
              className="settings-input"
            >
              <option value="natural">{t('settings.toneNatural')}</option>
              <option value="casual">{t('settings.toneCasual')}</option>
              <option value="professional">{t('settings.toneProfessional')}</option>
              <option value="concise">{t('settings.toneConcise')}</option>
              <option value="warm">{t('settings.toneWarm')}</option>
            </select>
          </div>
          <div className="settings-field">
            <label htmlFor="response-count" className="settings-label">{t('settings.countLabel')}</label>
            <select
              id="response-count"
              value={settings.suggestionCount || 6}
              onChange={(e) => onUpdateSettings({ suggestionCount: parseInt(e.target.value, 10) })}
              className="settings-input"
            >
              {[3, 4, 5, 6].map((n) => (
                <option key={n} value={n}>{t('settings.countOption', { count: n })}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="settings-group" id="settings-about-me">
          <h4 className="settings-group-title">{t('settings.aboutMeTitle')}</h4>
          <label htmlFor="user-context" className="settings-label">
            {t('settings.userContextLabel')} <span className="settings-optional">({t('common.optional')})</span>
          </label>
          <textarea
            id="user-context"
            rows={5}
            maxLength={2000}
            value={settings.userContext || ''}
            onChange={(e) => onUpdateSettings({ userContext: e.target.value })}
            placeholder={t('settings.userContextPlaceholder')}
            aria-describedby="user-context-help"
            className="settings-input settings-textarea"
          />
          <p id="user-context-help" className="settings-help settings-help-after">{t('settings.userContextHelp')}</p>
        </div>
      </>
    ),

    listening: (
      <>
        <div className="settings-group">
          <label htmlFor="listening-language" className="settings-label">{t('settings.listeningLangLabel')}</label>
          <select
            id="listening-language"
            value={settings.sttLang || 'es-ES'}
            onChange={(e) => onUpdateSettings({ sttLang: e.target.value })}
            className="settings-input"
          >
            {/* Endonyms (each language named in itself) read correctly in either UI language. */}
            <option value="es-ES" lang="es">Español (España) · es-ES</option>
            <option value="es-MX" lang="es">Español (México) · es-MX</option>
            <option value="es-US" lang="es">Español (Estados Unidos) · es-US</option>
            <option value="en-US" lang="en">English (United States) · en-US</option>
            <option value="en-GB" lang="en">English (United Kingdom) · en-GB</option>
          </select>
        </div>

        <div className="settings-group">
          <h4 className="settings-group-title" id="recognition-title">{t('settings.recognitionTitle')}</h4>
          <div data-tour="recognition" className="settings-choice-grid settings-choice-grid-2" role="group" aria-labelledby="recognition-title">
            <VoiceChoice
              selected={settings.sttMode !== 'browser'}
              onClick={() => onUpdateSettings({ sttMode: 'whisper' })}
              title={t('settings.sttConversationTitle')}
              desc={speakerLabels ? t('settings.sttConversationDescSpeakers') : t('settings.sttConversationDescSimple')}
              selectedLabel={t('settings.selectedTag')}
            />
            <VoiceChoice
              selected={settings.sttMode === 'browser'}
              onClick={() => onUpdateSettings({ sttMode: 'browser' })}
              title={t('settings.sttBrowserTitle')}
              desc={speakerLabels ? t('settings.sttBrowserDescSpeakers') : t('settings.sttBrowserDescSimple')}
              selectedLabel={t('settings.selectedTag')}
            />
          </div>
        </div>

        <div className="settings-group">
          <div className="settings-field settings-field-first">
            <label htmlFor="response-generation-mode" className="settings-label">{t('settings.genModeLabel')}</label>
            <select
              id="response-generation-mode"
              value={settings.responseGenerationMode || 'manual'}
              onChange={(e) => onUpdateSettings({ responseGenerationMode: e.target.value, responseGenerationMode_v2: e.target.value })}
              aria-describedby="response-generation-mode-help"
              className="settings-input"
            >
              <option value="manual">{t('settings.genModeManual')}</option>
              <option value="auto">{t('settings.genModeAuto')}</option>
            </select>
            <p id="response-generation-mode-help" className="settings-help settings-help-after">
              {(settings.responseGenerationMode || 'manual') === 'manual'
                ? t('settings.genModeManualHelp')
                : t('settings.genModeAutoHelp')}
            </p>
          </div>
          <div data-tour="listening-pause" className="settings-field settings-range">
            <div className="settings-range-head">
              <label htmlFor="listening-pause" className="settings-label">{t('settings.silencePauseLabel')}</label>
              <output htmlFor="listening-pause" className="settings-value">{((settings.autoTriggerDelay || 1000) / 1000).toFixed(1)} s</output>
            </div>
            <input
              id="listening-pause"
              type="range"
              min="600"
              max="3000"
              step="100"
              value={settings.autoTriggerDelay || 1000}
              onChange={(e) => onUpdateSettings({ autoTriggerDelay: parseInt(e.target.value, 10) })}
            />
          </div>
        </div>
      </>
    ),

    help: (
      <div className="settings-group">
        <h4 className="settings-group-title">{t('settings.gettingStartedTitle')}</h4>
        <p className="settings-help">{t('settings.gettingStartedDesc')}</p>
        <div className="settings-actions">
          <button type="button" className="settings-btn settings-btn-primary" onClick={onOpenTutorial}>
            {t('settings.openTutorial')}
          </button>
          {onOpenWelcomeVideo && (
            <button type="button" className="settings-btn" onClick={onOpenWelcomeVideo}>
              {t('settings.watchGuideVideo')}
            </button>
          )}
        </div>
      </div>
    ),

    advanced: (
      <>
        <div className="settings-group">
          <h4 className="settings-group-title">{t('settings.voiceTechTitle')}</h4>
          <p className="settings-help">{t('settings.voiceTechDesc')}</p>
          <dl className="settings-tech-list">
            {[
              { key: 'server', label: hasClonedQwen ? t('settings.voiceOptionMineTitle') : t('settings.voiceOptionServerTitle'), engine: serverEngineName, active: isServerMode },
              { key: 'pocket', label: t('settings.voiceOptionDeviceTitle'), engine: 'Pocket TTS · WASM · Local', active: settings.ttsMode === 'pocket' },
              { key: 'browser', label: t('settings.voiceOptionSystemTitle'), engine: t('settings.voiceTechSystem'), active: settings.ttsMode === 'browser' },
            ].map((row) => (
              <div key={row.key} className="settings-tech-row">
                <dt>{row.label}</dt>
                <dd>
                  <span lang="en">{row.engine}</span>
                  {row.active && <span className="settings-choice-tag"><Check aria-hidden="true" />{t('settings.voiceTechInUse')}</span>}
                </dd>
              </div>
            ))}
          </dl>
        </div>

        <div className="settings-group">
          <h4 className="settings-group-title" id="response-engine-title">{t('settings.responseEngineTitle')}</h4>
          <div className="settings-choice-grid" role="group" aria-labelledby="response-engine-title">
            {[
              { id: 'gemini', label: 'Gemini', desc: t('settings.engineGeminiDesc') },
              { id: 'groq', label: 'Groq', desc: t('settings.engineGroqDesc') },
              { id: 'heuristic', label: t('settings.engineHeuristicLabel'), desc: t('settings.engineHeuristicDesc') },
            ].map((eng) => (
              <VoiceChoice
                key={eng.id}
                selected={settings.preferredEngine === eng.id}
                onClick={() => onUpdateSettings({ preferredEngine: eng.id })}
                title={eng.label}
                desc={eng.desc}
                selectedLabel={t('settings.selectedTag')}
              />
            ))}
          </div>
          <p className="settings-help settings-help-after">{t('settings.advancedNote')}</p>
        </div>

        <div className="settings-group">
          <h4 className="settings-group-title">{t('settings.personalVoiceTitle')}</h4>
          {settings.edgeVoiceId?.startsWith('voice_') && (
            <p className="settings-help">{t('settings.personalVoiceIdCurrent')} <code className="settings-code">{settings.edgeVoiceId}</code></p>
          )}
          <label htmlFor="personal-voice-id" className="settings-label">{t('settings.personalVoiceIdLabel')}</label>
          <input
            id="personal-voice-id"
            type="text"
            placeholder="voice_..."
            value={personalVoiceDraft}
            onBlur={() => setPersonalVoiceInputDraft(null)}
            onChange={(e) => {
              const raw = e.target.value;
              const val = raw.trim();
              setPersonalVoiceInputDraft(raw);
              if (!val) {
                onUpdateSettings({ edgeVoiceId: defaultFastVoiceId });
              } else if (/^voice_[A-Za-z0-9_-]+$/.test(val)) {
                onUpdateSettings({ edgeVoiceId: val });
              }
            }}
            className="settings-input"
          />
        </div>

        {/* Conversation audit & privacy */}
        <div className="settings-group" id="audit-settings-section">
          <div className="settings-group-head">
            <h4 className="settings-group-title">
              <FileText aria-hidden="true" />
              {t('settings.auditTitle')}
            </h4>
            <span className={`settings-pill ${settings.auditLogging ? 'is-on' : ''}`}>
              {settings.auditLogging ? t('settings.auditActive') : t('settings.auditOff')}
            </span>
          </div>
          <p className="settings-help">
            {t('settings.auditDescBefore')}
            <strong>{t('settings.auditDescStrong')}</strong>
            {t('settings.auditDescAfter')}
          </p>
          <label htmlFor="audit-logging-toggle" className="settings-check settings-check-boxed">
            <input
              id="audit-logging-toggle"
              type="checkbox"
              checked={Boolean(settings.auditLogging)}
              onChange={(e) => onUpdateSettings({ auditLogging: e.target.checked })}
              className="settings-checkbox"
            />
            <span><strong>{t('settings.auditToggleTitle')}</strong><span className="settings-help">{t('settings.auditToggleDesc')}</span></span>
          </label>
          {!settings.auditLogging && (
            <p className="settings-help" role="note">{t('settings.auditOffNote')}</p>
          )}
          <div className="settings-actions">
            <button
              type="button"
              id="audit-download-btn"
              onClick={handleDownloadAudit}
              disabled={isAuditActionLoading}
              className="settings-btn"
            >
              <Download aria-hidden="true" />
              {t('settings.auditDownloadBtn')}
            </button>
            <button
              type="button"
              id="audit-clear-btn"
              onClick={handleClearAudit}
              disabled={isAuditActionLoading}
              className="settings-btn settings-btn-danger"
            >
              <Trash2 aria-hidden="true" />
              {t('settings.auditClearBtn')}
            </button>
          </div>
          {auditMessage && <p className="settings-status" role="status">{auditMessage}</p>}
        </div>

        {/* API usage metering & cost tracking */}
        <div className="settings-group" id="gemini-metering-section">
          <div className="settings-group-head">
            <h4 className="settings-group-title">
              <DollarSign aria-hidden="true" />
              {t('settings.meteringTitle')}
            </h4>
            <div className="settings-metering-total">
              <span className="settings-pill is-on">
                {meteringData && typeof meteringData.total_spend_usd === 'number'
                  ? `$${meteringData.total_spend_usd.toFixed(4)} USD`
                  : meteringError && !isMeteringLoading
                    ? t('settings.meteringUnavailable')
                    : t('settings.meteringCalculating')}
              </span>
              <button
                type="button"
                onClick={loadMetering}
                disabled={isMeteringLoading}
                className="settings-btn settings-btn-icon"
                title={t('settings.meteringRefreshTitle')}
                aria-label={t('settings.meteringRefreshTitle')}
              >
                <RefreshCw aria-hidden="true" className={isMeteringLoading ? 'animate-spin' : ''} />
              </button>
            </div>
          </div>
          <p className="settings-help">{t('settings.meteringDesc')}</p>
          {meteringError && !isMeteringLoading && (
            <p className="settings-status settings-status-error" role="status">{t('settings.meteringError')}</p>
          )}
          {meteringData && (
            <div className="settings-metering-grid">
              {[
                { key: 'stt_diarization', Icon: Mic, label: t('settings.meteringStt') },
                { key: 'tts', Icon: Volume2, label: t('settings.meteringTts') },
                { key: 'suggestions', Icon: Sparkles, label: t('settings.meteringSuggestions') },
                { key: 'planning', Icon: Layers, label: t('settings.meteringPlanning') },
              ].map(({ key, Icon, label }) => (
                <div key={key} className="settings-metering-card">
                  <span className="settings-metering-label"><Icon aria-hidden="true" />{label}</span>
                  <strong>${meteringData.by_operation?.[key]?.spend_usd?.toFixed(4) || '0.0000'}</strong>
                  <span>{formatCalls(meteringData.by_operation?.[key]?.calls)}</span>
                </div>
              ))}
            </div>
          )}
          <div className="settings-metering-foot">
            <span>
              {t('settings.meteringTotalCalls')} <strong>{meteringData?.total_calls || 0}</strong> · {t('settings.meteringTotalTokens')} <strong>{meteringData?.total_tokens || 0}</strong>
            </span>
            <button
              type="button"
              onClick={handleResetMetering}
              disabled={isMeteringLoading || !meteringData?.total_calls}
              className="settings-btn settings-btn-danger"
            >
              {t('settings.meteringResetBtn')}
            </button>
          </div>
        </div>
      </>
    ),
  };

  const visibleSections = guided ? SECTIONS.filter((section) => section.guided !== false) : SECTIONS;

  return (
    <div className="settings-backdrop is-sectioned animate-fade-in">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal={guided ? false : true}
        aria-labelledby="voice-settings-title"
        tabIndex={-1}
        className={`settings-dialog is-sectioned ${guided ? 'is-guided' : ''}`}
      >
        <div className="settings-header">
          <div className="settings-header-title">
            <Sliders aria-hidden="true" />
            <h2 id="voice-settings-title">{t('settings.title')}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="settings-btn settings-btn-icon settings-close"
            title={t('common.close')}
            aria-label={t('settings.closeAria')}
          >
            <X aria-hidden="true" />
          </button>
        </div>

        <div className="settings-layout">
          {!guided && (
            <nav className="settings-nav" aria-label={t('settings.navLabel')}>
              <div
                role="tablist"
                aria-label={t('settings.navLabel')}
                aria-orientation={isPhone ? 'horizontal' : 'vertical'}
                className="settings-tablist"
                onKeyDown={handleTabKeyDown}
              >
                {SECTIONS.map(({ id, Icon }) => {
                  const selected = activeSection === id;
                  return (
                    <button
                      key={id}
                      ref={(node) => { tabRefs.current[id] = node; }}
                      type="button"
                      role="tab"
                      id={`settings-tab-${id}`}
                      aria-selected={selected}
                      aria-controls={`settings-panel-${id}`}
                      tabIndex={selected ? 0 : -1}
                      className={`settings-tab ${id === 'advanced' ? 'settings-tab-advanced' : ''}`}
                      onClick={() => selectSection(id)}
                    >
                      <Icon aria-hidden="true" />
                      <span className="settings-tab-text">
                        <span className="settings-tab-label">{t(`settings.section.${id}.label`)}</span>
                        <span className="settings-tab-hint">{t(`settings.section.${id}.hint`)}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </nav>
          )}

          <div ref={bodyRef} className="settings-body">
            {visibleSections.map(({ id }) => {
              const hidden = !guided && activeSection !== id;
              return (
                <section
                  key={id}
                  id={`settings-panel-${id}`}
                  role={guided ? undefined : 'tabpanel'}
                  aria-labelledby={guided ? `settings-heading-${id}` : `settings-tab-${id}`}
                  hidden={hidden}
                  className={`settings-panel settings-panel-${id}`}
                >
                  <h3 id={`settings-heading-${id}`} className="settings-panel-title">{t(`settings.section.${id}.label`)}</h3>
                  <p className="settings-panel-intro">{t(`settings.section.${id}.intro`)}</p>
                  {sectionContent[id]}
                </section>
              );
            })}
          </div>
        </div>

        <div className="settings-footer">
          <span className="settings-autosave"><Check aria-hidden="true" />{t('settings.autosaveNote')}</span>
          <button type="button" onClick={onClose} className="settings-btn settings-btn-primary settings-done">
            {t('common.done')}
          </button>
        </div>
      </div>
    </div>
  );
}
