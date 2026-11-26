import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Sparkles,
  Volume2,
  Plus,
  Play,
  CheckCircle2,
  ChevronRight,
  ChevronLeft,
  Loader2,
  X,
  Check,
  Send,
  Trash2,
  Stethoscope,
  Pill,
  ClipboardList,
  Moon,
  HeartHandshake,
  MessageCircle,
  Car,
  Sun,
  Coffee,
  Smile,
  Ear,
  PartyPopper,
  Tag,
  RefreshCw,
  Utensils,
  HelpCircle,
  BarChart3,
  Calendar,
  FileText,
  Clock,
  MapPin,
  Heart,
  MessageSquare,
  ShieldAlert,
  Hand,
  ThumbsUp,
  ThumbsDown,
} from 'lucide-react';
import { pictogramPath } from './vocabulary';
import { getRecipients, handleRovingKeyDown } from './VisualPlanner';
import { fetchGuidedStoryboard } from '../services/api';
import { useI18n } from '../i18n';

const GOAL_PRESETS_ES = {
  medico: [
    { id: 'sintoma', label: 'Describir un dolor o síntoma que me preocupa', Icon: Stethoscope },
    { id: 'medicacion', label: 'Consultar dudas sobre la medicación o dosis', Icon: Pill },
    { id: 'pruebas', label: 'Preguntar por resultados de pruebas médicas', Icon: ClipboardList },
    { id: 'habitos', label: 'Explicar cómo estoy durmiendo o comiendo', Icon: Moon },
  ],
  familia: [
    { id: 'ayuda', label: 'Pedir ayuda con una tarea o gestión de casa', Icon: HeartHandshake },
    { id: 'hablar', label: 'Hablar de algo personal que me preocupa', Icon: MessageCircle },
    { id: 'plan', label: 'Proponer un plan o paseo juntos este fin de semana', Icon: Car },
    { id: 'dia', label: 'Contarles cómo ha ido mi día y cómo me siento', Icon: Sun },
  ],
  amigo: [
    { id: 'quedar', label: 'Proponer quedar a tomar algo y charlar', Icon: Coffee },
    { id: 'anecdota', label: 'Contar una anécdota divertida o curiosa', Icon: Smile },
    { id: 'apoyo', label: 'Desahogarme y pedir su opinión de amigo/a', Icon: Ear },
    { id: 'planes', label: 'Hacer planes para ir al cine, parque o evento', Icon: PartyPopper },
  ],
  tienda: [
    { id: 'precio', label: 'Preguntar el precio y si tienen más tallas/modelos', Icon: Tag },
    { id: 'devolucion', label: 'Hacer una devolución o cambio de producto', Icon: RefreshCw },
    { id: 'pedir', label: 'Pedir algo específico en un mostrador o restaurante', Icon: Utensils },
    { id: 'duda', label: 'Preguntar cómo funciona un servicio o garantía', Icon: HelpCircle },
  ],
  trabajo: [
    { id: 'coordinar', label: 'Coordinar una tarea y consultar dudas al equipo', Icon: BarChart3 },
    { id: 'reunion', label: 'Pedir una breve reunión de seguimiento', Icon: Calendar },
    { id: 'avance', label: 'Presentar el avance de lo que he estado haciendo', Icon: FileText },
    { id: 'plazo', label: 'Avisar sobre tiempos o pedir una adaptación', Icon: Clock },
  ],
  general: [
    { id: 'consulta', label: 'Hacer una consulta o pedir una indicación', Icon: MapPin },
    { id: 'agradecer', label: 'Agradecer una atención y despedirme cordialmente', Icon: Heart },
    { id: 'explicar', label: 'Explicar que uso comunicador y necesito paciencia', Icon: MessageSquare },
    { id: 'limite', label: 'Decir que no con educación y poner un límite', Icon: ShieldAlert },
  ],
};

const GOAL_PRESETS_EN = {
  medico: [
    { id: 'sintoma', label: 'Describe pain or a symptom that worries me', Icon: Stethoscope },
    { id: 'medicacion', label: 'Ask questions about medication or dosage', Icon: Pill },
    { id: 'pruebas', label: 'Ask about medical test results', Icon: ClipboardList },
    { id: 'habitos', label: 'Explain how I have been sleeping or eating', Icon: Moon },
  ],
  familia: [
    { id: 'ayuda', label: 'Ask for help with a home task or errand', Icon: HeartHandshake },
    { id: 'hablar', label: 'Talk about something personal on my mind', Icon: MessageCircle },
    { id: 'plan', label: 'Suggest a weekend plan or outing together', Icon: Car },
    { id: 'dia', label: 'Share how my day went and how I feel', Icon: Sun },
  ],
  amigo: [
    { id: 'quedar', label: 'Suggest meeting up for a drink and chat', Icon: Coffee },
    { id: 'anecdota', label: 'Share a fun or interesting story', Icon: Smile },
    { id: 'apoyo', label: 'Open up and ask for a friend’s advice', Icon: Ear },
    { id: 'planes', label: 'Make plans for a movie, park, or event', Icon: PartyPopper },
  ],
  tienda: [
    { id: 'precio', label: 'Ask the price and if other sizes/models are available', Icon: Tag },
    { id: 'devolucion', label: 'Make a return or exchange an item', Icon: RefreshCw },
    { id: 'pedir', label: 'Order something specific at a counter or restaurant', Icon: Utensils },
    { id: 'duda', label: 'Ask how a service or warranty works', Icon: HelpCircle },
  ],
  trabajo: [
    { id: 'coordinar', label: 'Coordinate a task and ask the team questions', Icon: BarChart3 },
    { id: 'reunion', label: 'Request a short follow-up meeting', Icon: Calendar },
    { id: 'avance', label: 'Present progress on what I have been working on', Icon: FileText },
    { id: 'plazo', label: 'Update on timing or request an accommodation', Icon: Clock },
  ],
  general: [
    { id: 'consulta', label: 'Ask a question or request directions', Icon: MapPin },
    { id: 'agradecer', label: 'Thank someone warmly and say goodbye', Icon: Heart },
    { id: 'explicar', label: 'Explain that I use a communicator and need patience', Icon: MessageSquare },
    { id: 'limite', label: 'Politely say no and set a boundary', Icon: ShieldAlert },
  ],
};

export function GuidedPlanner({
  recipient = 'medico',
  onSelectRecipient,
  plannedPhrases = [],
  onAddPlannedPhrase,
  onRemovePlannedPhrase,
  onClearPlannedPhrases,
  onSpeak,
  onInsertIntoComposer,
  settings = {},
  tts = {},
}) {
  const { lang, locale, isEnglish, t } = useI18n();
  const recipients = getRecipients(lang);
  const presetsByRecipient = isEnglish ? GOAL_PRESETS_EN : GOAL_PRESETS_ES;

  const [goalByRecipient, setGoalByRecipient] = useState({});
  const [customGoal, setCustomGoal] = useState('');
  const [storyboard, setStoryboard] = useState(null);
  const [storyboardOffline, setStoryboardOffline] = useState(false);
  // Which recipient/goal the current storyboard was generated for.
  const [storyboardFor, setStoryboardFor] = useState(null);
  const [selectedOptions, setSelectedOptions] = useState({});
  const [isLoading, setIsLoading] = useState(false);
  const [isLiveMode, setIsLiveMode] = useState(false);
  const [currentLiveStep, setCurrentLiveStep] = useState(0);
  const [completedSteps, setCompletedSteps] = useState({});
  const [toastMessage, setToastMessage] = useState(null);
  const abortControllerRef = useRef(null);

  const [prevLang, setPrevLang] = useState(lang);
  if (lang !== prevLang) {
    setPrevLang(lang);
    setGoalByRecipient({});
    setCustomGoal('');
    setStoryboard(null);
    setStoryboardFor(null);
  }

  const presets = presetsByRecipient[recipient] || presetsByRecipient.general;
  const activeRecipientData = recipients.find((r) => r.id === recipient) || recipients[0];
  // No goal is preselected: opening this tab (including during the guided tour)
  // must not start a paid AI request. Generation only happens on a button press.
  const selectedGoal = goalByRecipient[recipient] || '';
  const goalToGenerate = customGoal.trim() || selectedGoal;
  const storyboardRecipientData = recipients.find((r) => r.id === storyboardFor?.recipient) || activeRecipientData;

  useEffect(() => () => {
    abortControllerRef.current?.abort();
  }, []);

  const runStoryboardFetch = useCallback(async (goalToUse, controller, recipientToUse) => {
    try {
      const res = await fetchGuidedStoryboard({
        recipient: recipientToUse,
        goal: goalToUse,
        tone: settings.tone || 'natural',
        grammaticalForm: settings.grammaticalForm || 'masculine',
        userContext: settings.userContext || '',
        language: locale,
        signal: controller.signal,
      });

      if (!controller.signal.aborted && res?.stages) {
        setStoryboard(res.stages);
        setStoryboardOffline(res.offline === true || res.engine === 'client-offline');
        setStoryboardFor({ recipient: recipientToUse, goal: goalToUse });
        const initialSelections = {};
        res.stages.forEach((st) => { initialSelections[st.id] = 0; });
        setSelectedOptions(initialSelections);
        setCompletedSteps({});
        setCurrentLiveStep(0);
      }
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.error('Error generating storyboard:', err);
      }
    } finally {
      if (!controller.signal.aborted) {
        setIsLoading(false);
      }
    }
  }, [settings.tone, settings.grammaticalForm, settings.userContext, locale]);

  const handleGenerateStoryboard = useCallback(async (goalText, recipientToUse = recipient) => {
    const goalToUse = (goalText || '').trim();
    if (!goalToUse) return;
    setIsLoading(true);
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    await runStoryboardFetch(goalToUse, controller, recipientToUse);
  }, [recipient, runStoryboardFetch]);

  const handleGenerateForSelection = () => {
    if (!goalToGenerate || isLoading) return;
    if (customGoal.trim()) {
      setGoalByRecipient((prev) => ({ ...prev, [recipient]: customGoal.trim() }));
    }
    handleGenerateStoryboard(goalToGenerate);
  };

  const handleSelectOptionForStage = (stageId, optionIndex) => {
    setSelectedOptions((prev) => ({ ...prev, [stageId]: optionIndex }));
  };

  const handleAddAllToPlan = () => {
    if (!storyboard || !onAddPlannedPhrase) return;
    const nowStamp = Date.now();
    const timeLabel = new Date().toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
    storyboard.forEach((stage, idx) => {
      const optIdx = selectedOptions[stage.id] ?? 0;
      const text = stage.options[optIdx];
      if (text) {
        onAddPlannedPhrase({
          id: `guided-${nowStamp}-${idx}`,
          text,
          recipient,
          stage: stage.title,
          time: timeLabel,
        });
      }
    });
    setToastMessage(t('guidedPlanner.addedAllToast'));
    setTimeout(() => setToastMessage(null), 3000);
  };

  const startLiveMode = () => {
    setIsLiveMode(true);
    setCurrentLiveStep(0);
  };

  const handleLiveSpeakCurrent = () => {
    if (!storyboard) return;
    const stage = storyboard[currentLiveStep];
    if (!stage) return;
    const optIdx = selectedOptions[stage.id] ?? 0;
    const text = stage.options[optIdx];
    if (text && onSpeak) {
      onSpeak(text);
      setCompletedSteps((prev) => ({ ...prev, [currentLiveStep]: true }));
    }
  };

  const currentStage = storyboard ? storyboard[currentLiveStep] : null;
  const currentStageText = currentStage ? currentStage.options[selectedOptions[currentStage.id] ?? 0] : '';
  const currentStageCleanTitle = currentStage?.title ? currentStage.title.replace(/^\d+\.\s*/, '') : '';

  return (
    <div className="aac-planner aac-guided-planner">
      {/* Header */}
      <div className="aac-planner-hero aac-guided-hero">
        <div className="aac-planner-hero-info">
          <h1>{t('guidedPlanner.title')}</h1>
          <p>{t('guidedPlanner.subtitle')}</p>
        </div>
      </div>

      {toastMessage && (
        <div className="aac-script-toast aac-guided-toast" role="status">
          <Check size={16} />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Recipient Selection */}
      <section className="aac-planner-section aac-recipient-section" aria-label={t('guidedPlanner.recipientSectionAria')}>
        <div className="aac-section-title-row">
          <h2>{t('guidedPlanner.whoHeading')}</h2>
          <span className="aac-section-hint">{t('guidedPlanner.whoHint')}</span>
        </div>
        <div className="aac-recipient-grid" role="radiogroup" aria-label={t('guidedPlanner.recipientSectionAria')}>
          {recipients.map((rec, recIdx) => {
            const isSelected = recipient === rec.id;
            const isFocusable = isSelected || (!recipients.some((r) => r.id === recipient) && recIdx === 0);
            const RecIcon = rec.Icon;
            return (
              <button
                key={rec.id}
                type="button"
                role="radio"
                aria-checked={isSelected}
                tabIndex={isFocusable ? 0 : -1}
                className={`aac-recipient-card ${isSelected ? 'is-selected' : ''}`}
                onClick={() => onSelectRecipient && onSelectRecipient(rec.id)}
                onKeyDown={(event) => handleRovingKeyDown(event, recIdx, recipients.length, (i) => onSelectRecipient && onSelectRecipient(recipients[i].id))}
              >
                <span className="aac-recipient-picto-wrap">
                  <img src={pictogramPath(rec.picto)} alt="" className="aac-recipient-picto" />
                  {RecIcon && (
                    <span className="aac-recipient-emoji" aria-hidden="true">
                      <RecIcon size={12} strokeWidth={2.4} />
                    </span>
                  )}
                </span>
                <span className="aac-recipient-text">
                  <strong>{rec.label}</strong>
                  <span>{rec.desc}</span>
                </span>
                {isSelected && <span className="aac-recipient-check" aria-hidden="true"><Check size={16} /></span>}
              </button>
            );
          })}
        </div>
      </section>

      {/* Goal Selector */}
      <section className="aac-planner-section aac-goal-section" aria-label={t('guidedPlanner.goalSectionAria')}>
        <div className="aac-section-title-row">
          <h2>{t('guidedPlanner.goalHeading')}</h2>
          <span className="aac-section-hint">{t('guidedPlanner.goalHint')}</span>
        </div>
        <div className="aac-goal-chips" role="group" aria-label={t('guidedPlanner.goalChipsAria')}>
          {presets.map((p) => {
            const isSelected = !customGoal.trim() && selectedGoal === p.label;
            const PresetIcon = p.Icon;
            return (
              <button
                key={p.id}
                type="button"
                className={`aac-goal-chip ${isSelected ? 'is-active' : ''}`}
                onClick={() => {
                  setGoalByRecipient((prev) => ({ ...prev, [recipient]: p.label }));
                  setCustomGoal('');
                }}
                aria-pressed={isSelected}
              >
                {PresetIcon && (
                  <span className="aac-goal-chip-icon" aria-hidden="true">
                    <PresetIcon size={16} />
                  </span>
                )}
                <span>{p.label}</span>
              </button>
            );
          })}
        </div>

        {/* Custom goal input */}
        <div className="aac-custom-goal-row">
          <input
            type="text"
            className="aac-custom-goal-input"
            value={customGoal}
            onChange={(e) => setCustomGoal(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && customGoal.trim()) {
                e.preventDefault();
                handleGenerateForSelection();
              }
            }}
            maxLength={300}
            placeholder={t('guidedPlanner.customGoalPlaceholder')}
            aria-label={t('guidedPlanner.customGoalAria')}
          />
          <button
            type="button"
            className="aac-tool aac-goal-apply-btn"
            disabled={!goalToGenerate || isLoading}
            onClick={handleGenerateForSelection}
          >
            {isLoading ? <Loader2 size={16} className="aac-spin" aria-hidden="true" /> : <Sparkles size={16} aria-hidden="true" />}
            <span>{isLoading ? t('visualPlanner.generating') : t('guidedPlanner.generateScriptBtn')}</span>
          </button>
        </div>
      </section>

      {/* Saved Script Drawer */}
      {!isLiveMode && plannedPhrases.length > 0 && (
        <section className="aac-planner-section aac-guided-saved-script" aria-label={t('guidedPlanner.savedScriptAria')}>
          <div className="aac-guided-saved-header">
            <div>
              <h2>
                {t('guidedPlanner.savedScriptTitle', {
                  count: plannedPhrases.length,
                  unit: plannedPhrases.length === 1 ? t('guidedPlanner.phraseUnitSingular') : t('guidedPlanner.phraseUnitPlural'),
                })}
              </h2>
              <p className="aac-section-subtitle">{t('guidedPlanner.savedScriptSubtitle')}</p>
            </div>
            <div className="aac-guided-saved-actions">
              <button
                type="button"
                className="aac-tool aac-speak-all-btn aac-guided-speak-all"
                onClick={() => {
                  const fullText = plannedPhrases.map((p) => p.text).join(' ');
                  if (onSpeak) onSpeak(fullText);
                }}
                title={t('guidedPlanner.speakAllTitle')}
              >
                <Volume2 size={17} />
                <span>{t('visualPlanner.speakAllBtn')}</span>
              </button>
              {onClearPlannedPhrases && (
                <button
                  type="button"
                  className="aac-icon-tool"
                  onClick={onClearPlannedPhrases}
                  title={t('visualPlanner.clearScriptTitle')}
                  aria-label={t('visualPlanner.clearScriptAria')}
                >
                  <Trash2 size={16} />
                </button>
              )}
            </div>
          </div>
          <ol className="aac-guided-saved-list">
            {plannedPhrases.map((phrase, idx) => {
              const recLabel = recipients.find((r) => r.id === phrase.recipient)?.label || recipients[recipients.length - 1].label;
              return (
                <li key={phrase.id || idx} className="aac-guided-saved-pill">
                  <div className="aac-guided-saved-meta">
                    <span className="aac-script-num">{idx + 1}</span>
                    <span className="aac-script-rec-tag">{t('visualPlanner.forRecipient', { label: recLabel })}</span>
                    {phrase.stage && <span className="aac-guided-stage-tag">{phrase.stage.replace(/^\d+\.\s*/, '')}</span>}
                  </div>
                  <p className="aac-guided-saved-text">{phrase.text}</p>
                  <div className="aac-guided-saved-item-tools">
                    <button
                      type="button"
                      className="aac-script-speak-btn"
                      onClick={() => onSpeak && onSpeak(phrase.text)}
                      title={t('guidedPlanner.speakPhraseTitle')}
                    >
                      <Volume2 size={15} />
                      <span>{t('common.speak')}</span>
                    </button>
                    {onInsertIntoComposer && (
                      <button
                        type="button"
                        className="aac-script-copy-btn"
                        onClick={() => onInsertIntoComposer(phrase.text)}
                        title={t('guidedPlanner.toComposerTitle')}
                      >
                        <Send size={14} />
                        <span>{t('visualPlanner.toMessageBtn')}</span>
                      </button>
                    )}
                    {onRemovePlannedPhrase && (
                      <button
                        type="button"
                        className="aac-script-remove-btn"
                        onClick={() => onRemovePlannedPhrase(phrase.id, idx)}
                        title={t('guidedPlanner.removePhraseTitle')}
                        aria-label={t('guidedPlanner.removePhraseAria')}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      )}

      {/* NORMAL VIEW: 4-STAGE STORYBOARD CARDS */}
      {!isLiveMode && (
        <section className="aac-planner-section aac-storyboard-section" aria-label={t('guidedPlanner.storyboardAria')}>
          <div className="aac-storyboard-header-bar">
            <div>
              <h2>{t('guidedPlanner.storyboardTitle', { recipient: storyboardRecipientData.label })}</h2>
              {storyboardOffline && <p className="aac-conversation-note" role="status">{t('planner.offlineNote')}</p>}
              {storyboardFor?.goal ? (
                <p className="aac-section-subtitle">
                  {t('guidedPlanner.goalLabel')} <em>«{storyboardFor.goal}»</em> · {t('guidedPlanner.storyboardSubtitle')}
                </p>
              ) : (
                <p className="aac-section-subtitle">{t('guidedPlanner.emptyStoryboard')}</p>
              )}
            </div>
            <div className="aac-storyboard-actions">
              <button
                type="button"
                className="aac-tool aac-add-all-plan-btn"
                disabled={!storyboard || isLoading}
                onClick={handleAddAllToPlan}
                title={t('guidedPlanner.saveAllTitle')}
              >
                <Plus size={16} />
                <span>{t('guidedPlanner.saveAllBtn')}</span>
              </button>
              <button
                type="button"
                className="aac-tool aac-live-mode-trigger"
                disabled={!storyboard || isLoading}
                onClick={startLiveMode}
                title={t('guidedPlanner.liveModeTitle')}
              >
                <Play size={17} />
                <span>{t('guidedPlanner.liveModeBtn')}</span>
              </button>
            </div>
          </div>

          {isLoading && (
            <div className="aac-planner-loading aac-guided-loading">
              <span className="aac-loading-dot" />
              <span>{t('guidedPlanner.loadingText', { recipient: activeRecipientData.label })}</span>
            </div>
          )}

          {!isLoading && storyboard && (
            <div className="aac-storyboard-stages">
              {storyboard.map((stage, sIdx) => {
                const chosenIdx = selectedOptions[stage.id] ?? 0;
                return (
                  <div key={stage.id} className="aac-stage-block">
                    <div className="aac-stage-title-row">
                      <span className="aac-stage-pill">{t('guidedPlanner.stagePill', { num: sIdx + 1 })}</span>
                      <h3>{stage.title}</h3>
                      <button
                        type="button"
                        className="aac-stage-refresh-btn"
                        onClick={() => handleGenerateStoryboard(storyboardFor?.goal, storyboardFor?.recipient)}
                        title={t('guidedPlanner.varyTitle')}
                      >
                        <RefreshCw size={14} aria-hidden="true" />
                        <span>{t('guidedPlanner.varyBtn')}</span>
                      </button>
                    </div>

                    <div className="aac-stage-options-grid" role="radiogroup" aria-label={stage.title}>
                      {stage.options.map((optText, oIdx) => {
                        const chosenExists = chosenIdx >= 0 && chosenIdx < stage.options.length;
                        const isChosen = chosenIdx === oIdx;
                        const toneTag = oIdx === 0 ? t('guidedPlanner.toneDirect') : oIdx === 1 ? t('guidedPlanner.toneGentle') : t('guidedPlanner.toneDetailed');
                        return (
                          <div
                            key={oIdx}
                            className={`aac-stage-option-card ${isChosen ? 'is-chosen' : ''}`}
                          >
                            <button
                              type="button"
                              role="radio"
                              aria-checked={isChosen}
                              tabIndex={isChosen || (!chosenExists && oIdx === 0) ? 0 : -1}
                              className="aac-stage-option-select"
                              onClick={() => handleSelectOptionForStage(stage.id, oIdx)}
                              onKeyDown={(event) => handleRovingKeyDown(event, oIdx, stage.options.length, (i) => handleSelectOptionForStage(stage.id, i))}
                            >
                              <span className="aac-stage-option-header">
                                <span className="aac-stage-tone-badge">{toneTag}</span>
                                {isChosen && (
                                  <span className="aac-stage-chosen-icon" aria-hidden="true">
                                    <CheckCircle2 size={18} />
                                  </span>
                                )}
                              </span>
                              <span className="aac-stage-option-text">{optText}</span>
                              <span className="aac-stage-option-footer">
                                <span className="aac-stage-pick-label">
                                  {isChosen ? (
                                    <>
                                      <Check size={13} aria-hidden="true" />
                                      <span>{t('guidedPlanner.selectedForScript')}</span>
                                    </>
                                  ) : (
                                    t('guidedPlanner.tapToSelect')
                                  )}
                                </span>
                              </span>
                            </button>
                            <button
                              type="button"
                              className="aac-stage-listen-tool"
                              onClick={() => {
                                if (tts?.speak) tts.speak(optText);
                                else if (onSpeak) onSpeak(optText);
                              }}
                              title={t('visualPlanner.listenTitle')}
                              aria-label={t('guidedPlanner.listenPhraseAria', { text: optText })}
                            >
                              <Volume2 size={16} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* LIVE PRESENTATION RUNNER */}
      {isLiveMode && storyboard && (
        <section className="aac-live-presentation-overlay" aria-label={t('guidedPlanner.liveOverlayAria')}>
          <div className="aac-live-topbar">
            <div className="aac-live-title">
              <span className="aac-live-pulse-dot" />
              <strong>{t('guidedPlanner.liveActive')}</strong>
              <span>{t('guidedPlanner.talkingWith', { recipient: activeRecipientData.label })}</span>
            </div>
            <button
              type="button"
              className="aac-tool aac-live-exit-btn"
              onClick={() => setIsLiveMode(false)}
            >
              <X size={18} aria-hidden="true" />
              <span>{t('guidedPlanner.exitLiveBtn')}</span>
            </button>
          </div>

          <nav className="aac-live-stepper" aria-label={t('guidedPlanner.stepperAria')}>
            {storyboard.map((st, idx) => {
              const isCurrent = idx === currentLiveStep;
              const isDone = completedSteps[idx];
              const shortLabel = (st.title.split('.')[1] || st.title).trim();
              return (
                <button
                  key={st.id}
                  type="button"
                  aria-current={isCurrent ? 'step' : undefined}
                  className={`aac-live-step-node ${isCurrent ? 'is-current' : ''} ${isDone ? 'is-done' : ''}`}
                  onClick={() => setCurrentLiveStep(idx)}
                >
                  <span className="aac-live-step-num">
                    {isDone ? <Check size={14} /> : idx + 1}
                  </span>
                  <span className="aac-live-step-label">{shortLabel}</span>
                </button>
              );
            })}
          </nav>

          <div className="aac-live-card-container">
            <span className="aac-live-card-step-badge">
              {t('guidedPlanner.stepBadge', { current: currentLiveStep + 1, total: storyboard.length, title: currentStageCleanTitle })}
            </span>
            <div className="aac-live-card-speech-bubble">
              <p className="aac-live-speech-text">{currentStageText}</p>
            </div>

            <button
              type="button"
              className="aac-live-giant-speak-btn"
              onClick={handleLiveSpeakCurrent}
            >
              <Volume2 size={32} aria-hidden="true" />
              <span>{t('guidedPlanner.giantSpeakBtn')}</span>
              {tts.isSpeaking && <span className="aac-live-speaking-wave">{t('guidedPlanner.speakingWave')}</span>}
            </button>

            <div className="aac-live-nav-row">
              <button
                type="button"
                className="aac-tool aac-live-nav-prev"
                disabled={currentLiveStep === 0}
                onClick={() => setCurrentLiveStep((prev) => Math.max(0, prev - 1))}
              >
                <ChevronLeft size={20} />
                <span>{t('guidedPlanner.prevStep')}</span>
              </button>

              <button
                type="button"
                className="aac-tool aac-live-nav-next"
                disabled={currentLiveStep === storyboard.length - 1}
                onClick={() => {
                  setCompletedSteps((prev) => ({ ...prev, [currentLiveStep]: true }));
                  setCurrentLiveStep((prev) => Math.min(storyboard.length - 1, prev + 1));
                }}
              >
                <span>{t('guidedPlanner.nextStep')}</span>
                <ChevronRight size={20} />
              </button>
            </div>
          </div>

          <div className="aac-live-emergency-bar" role="toolbar" aria-label={t('guidedPlanner.emergencyBarAria')}>
            <span className="aac-emergency-label">{t('guidedPlanner.emergencyLabel')}</span>
            <div className="aac-emergency-buttons">
              <button
                type="button"
                className="aac-emergency-btn aac-em-wait"
                onClick={() => onSpeak && onSpeak(t('guidedPlanner.emWaitPhrase'))}
              >
                <Hand size={16} aria-hidden="true" />
                <span>{t('guidedPlanner.emWaitBtn')}</span>
              </button>
              <button
                type="button"
                className="aac-emergency-btn aac-em-repeat"
                onClick={() => onSpeak && onSpeak(t('guidedPlanner.emRepeatPhrase'))}
              >
                <RefreshCw size={16} aria-hidden="true" />
                <span>{t('guidedPlanner.emRepeatBtn')}</span>
              </button>
              <button
                type="button"
                className="aac-emergency-btn aac-em-yes"
                onClick={() => onSpeak && onSpeak(t('guidedPlanner.emYesPhrase'))}
              >
                <ThumbsUp size={16} aria-hidden="true" />
                <span>{t('guidedPlanner.emYesBtn')}</span>
              </button>
              <button
                type="button"
                className="aac-emergency-btn aac-em-no"
                onClick={() => onSpeak && onSpeak(t('guidedPlanner.emNoPhrase'))}
              >
                <ThumbsDown size={16} aria-hidden="true" />
                <span>{t('guidedPlanner.emNoBtn')}</span>
              </button>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
