import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Sparkles,
  Volume2,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  Send,
  Check,
  X,
  Loader2,
  MessageSquare,
  Layers,
  Stethoscope,
  Home,
  Smile,
  ShoppingCart,
  Briefcase,
  Users,
} from 'lucide-react';
import { pictogramPath } from './vocabulary';
import { fetchPlanContinuations } from '../services/api';
import { personalForm } from '../utils/spanish';
import { useI18n } from '../i18n';

// oxlint-disable-next-line react/only-export-components
export const RECIPIENTS = [
  { id: 'medico', label: 'Médico / Salud', picto: 6561, Icon: Stethoscope, desc: 'Clínica, síntomas, dolor y tratamientos' },
  { id: 'familia', label: 'Familia / Casa', picto: 38351, Icon: Home, desc: 'Convivencia, afecto, tareas y necesidades del día a día' },
  { id: 'amigo', label: 'Amigo / Social', picto: 25790, Icon: Smile, desc: 'Planes, charla distendida, compartir anécdotas y humor' },
  { id: 'tienda', label: 'Tienda / Trámites', picto: 8986, Icon: ShoppingCart, desc: 'Compras, servicios, precios y peticiones directas' },
  { id: 'trabajo', label: 'Profesor / Trabajo', picto: 6556, Icon: Briefcase, desc: 'Entorno formal, consultas académicas o laborales' },
  { id: 'general', label: 'Cualquier persona', picto: 34560, Icon: Users, desc: 'Conversaciones cotidianas y temas generales' },
];

const RECIPIENTS_EN = [
  { id: 'medico', label: 'Doctor / Health', picto: 6561, Icon: Stethoscope, desc: 'Clinic, symptoms, pain, and treatments' },
  { id: 'familia', label: 'Family / Home', picto: 38351, Icon: Home, desc: 'Daily life, care, chores, and home needs' },
  { id: 'amigo', label: 'Friend / Social', picto: 25790, Icon: Smile, desc: 'Plans, casual chat, stories, and humor' },
  { id: 'tienda', label: 'Shop / Errands', picto: 8986, Icon: ShoppingCart, desc: 'Shopping, services, prices, and direct requests' },
  { id: 'trabajo', label: 'Teacher / Work', picto: 6556, Icon: Briefcase, desc: 'Formal setting, academic or work questions' },
  { id: 'general', label: 'Anyone', picto: 34560, Icon: Users, desc: 'Everyday conversations and general topics' },
];

// oxlint-disable-next-line react/only-export-components
export function getRecipients(lang = 'es') {
  return String(lang || '').toLowerCase().startsWith('en') ? RECIPIENTS_EN : RECIPIENTS;
}

/**
 * Arrow-key navigation for single-select groups (radiogroup / tablist) that use
 * a roving tabindex: Left/Up = previous, Right/Down = next, Home/End = ends.
 * Selection follows focus. `itemSelector` finds the sibling items inside the
 * closest element matching `groupSelector`.
 */
// oxlint-disable-next-line react/only-export-components
export function handleRovingKeyDown(event, index, count, onSelect, groupSelector = '[role="radiogroup"]', itemSelector = '[role="radio"]') {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
  let next;
  if (step) next = (index + step + count) % count;
  else if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = count - 1;
  else return;
  event.preventDefault();
  onSelect(next);
  const items = event.currentTarget.closest(groupSelector)?.querySelectorAll(itemSelector);
  items?.[next]?.focus();
}

const PICTO_CATEGORIES_ES = [
  {
    id: 'health',
    label: 'Salud y bienestar',
    items: [
      { text: 'Dolor', picto: 2367 },
      { text: 'Cabeza', picto: 2673 },
      { text: 'Estómago', picto: 3309 },
      { text: 'Espalda', picto: 2748 },
      { text: 'Cansado', picto: 2314 },
      { text: 'Descansar', picto: 3299 },
      { text: 'Medicina', picto: 8163 },
      { text: 'Médico', picto: 6561 },
      { text: 'Ayuda', picto: 4570 },
      { text: 'Malestar', picto: 35573 },
    ],
  },
  {
    id: 'needs',
    label: 'Necesidades y peticiones',
    items: [
      { text: 'Necesito', picto: 37160 },
      { text: 'Quiero', picto: 5441 },
      { text: 'Por favor', picto: 8195 },
      { text: 'Gracias', picto: 8129 },
      { text: 'Espera un momento', picto: 8109 },
      { text: 'Ir al baño', picto: 6929 },
      { text: 'Agua', picto: 2248 },
      { text: 'Comida', picto: 4610 },
      { text: 'Parar', picto: 7196 },
      { text: 'Silencio y calma', picto: 5936 },
    ],
  },
  {
    id: 'questions',
    label: 'Preguntas y dudas',
    items: [
      { text: '¿Qué?', picto: 22620 },
      { text: '¿Por qué?', picto: 36719 },
      { text: '¿Cuándo?', picto: 32874 },
      { text: '¿Dónde?', picto: 7764 },
      { text: '¿Quién?', picto: 9853 },
      { text: 'Tengo una pregunta', picto: 9847 },
      { text: '¿Cuánto cuesta?', picto: 7071 },
      { text: '¿Podemos hablar?', picto: 6517 },
    ],
  },
  {
    id: 'feelings',
    label: 'Sentimientos y estados',
    items: [
      { text: 'Estoy contento', picto: 35547 },
      { text: 'Estoy preocupado', picto: 26985 },
      { text: 'Estoy nervioso', picto: 30391 },
      { text: 'Estoy tranquilo', picto: 31310 },
      { text: 'Estoy triste', picto: 35545 },
      { text: 'Me gusta', picto: 7124 },
      { text: 'No me gusta', picto: 38890 },
      { text: 'De acuerdo', picto: 5584 },
      { text: 'No estoy de acuerdo', picto: 5526 },
    ],
  },
  {
    id: 'actions',
    label: 'Planes y actividades',
    items: [
      { text: 'Salir y pasear', picto: 8649 },
      { text: 'Ir a casa', picto: 32940 },
      { text: 'Comprar', picto: 8986 },
      { text: 'Comer juntos', picto: 6456 },
      { text: 'Charlar con calma', picto: 6517 },
      { text: 'Ahora', picto: 32747 },
      { text: 'Más tarde', picto: 32749 },
    ],
  },
];

const PICTO_CATEGORIES_EN = [
  {
    id: 'health',
    label: 'Health and wellbeing',
    items: [
      { text: 'Pain', picto: 2367 },
      { text: 'Head', picto: 2673 },
      { text: 'Stomach', picto: 3309 },
      { text: 'Back', picto: 2748 },
      { text: 'Tired', picto: 2314 },
      { text: 'Rest', picto: 3299 },
      { text: 'Medicine', picto: 8163 },
      { text: 'Doctor', picto: 6561 },
      { text: 'Help', picto: 4570 },
      { text: 'Discomfort', picto: 35573 },
    ],
  },
  {
    id: 'needs',
    label: 'Needs and requests',
    items: [
      { text: 'I need', picto: 37160 },
      { text: 'I want', picto: 5441 },
      { text: 'Please', picto: 8195 },
      { text: 'Thank you', picto: 8129 },
      { text: 'Wait a moment', picto: 8109 },
      { text: 'Go to the bathroom', picto: 6929 },
      { text: 'Water', picto: 2248 },
      { text: 'Food', picto: 4610 },
      { text: 'Stop', picto: 7196 },
      { text: 'Quiet and calm', picto: 5936 },
    ],
  },
  {
    id: 'questions',
    label: 'Questions',
    items: [
      { text: 'What?', picto: 22620 },
      { text: 'Why?', picto: 36719 },
      { text: 'When?', picto: 32874 },
      { text: 'Where?', picto: 7764 },
      { text: 'Who?', picto: 9853 },
      { text: 'I have a question', picto: 9847 },
      { text: 'How much is it?', picto: 7071 },
      { text: 'Can we talk?', picto: 6517 },
    ],
  },
  {
    id: 'feelings',
    label: 'Feelings',
    items: [
      { text: 'I am happy', picto: 35547 },
      { text: 'I am worried', picto: 26985 },
      { text: 'I am nervous', picto: 30391 },
      { text: 'I am calm', picto: 31310 },
      { text: 'I am sad', picto: 35545 },
      { text: 'I like it', picto: 7124 },
      { text: 'I do not like it', picto: 38890 },
      { text: 'I agree', picto: 5584 },
      { text: 'I disagree', picto: 5526 },
    ],
  },
  {
    id: 'actions',
    label: 'Plans and activities',
    items: [
      { text: 'Go for a walk', picto: 8649 },
      { text: 'Go home', picto: 32940 },
      { text: 'Buy', picto: 8986 },
      { text: 'Eat together', picto: 6456 },
      { text: 'Chat calmly', picto: 6517 },
      { text: 'Now', picto: 32747 },
      { text: 'Later', picto: 32749 },
    ],
  },
];

export function VisualPlanner({
  recipient = 'medico',
  onSelectRecipient,
  plannedPhrases = [],
  onAddPlannedPhrase,
  onRemovePlannedPhrase,
  onReorderPlannedPhrases,
  onClearPlannedPhrases,
  onSpeak,
  onInsertIntoComposer,
  settings = {},
  tts = {},
}) {
  const { lang, locale, isEnglish, t } = useI18n();
  const recipients = getRecipients(lang);
  const pictoCategories = isEnglish ? PICTO_CATEGORIES_EN : PICTO_CATEGORIES_ES;

  const [selectedCategory, setSelectedCategory] = useState('health');
  const [selectedItems, setSelectedItems] = useState([]);
  const [continuations, setContinuations] = useState([]);
  const [continuationsOffline, setContinuationsOffline] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [copiedNotice, setCopiedNotice] = useState(null);
  const abortControllerRef = useRef(null);

  const [prevLang, setPrevLang] = useState(lang);
  if (lang !== prevLang) {
    setPrevLang(lang);
    setSelectedItems([]);
    setContinuations([]);
    setIsLoading(false);
  }
  useEffect(() => () => {
    abortControllerRef.current?.abort();
  }, [lang]);

  const handleToggleItem = (item) => {
    setSelectedItems((prev) => {
      const exists = prev.some((p) => p.text === item.text);
      const next = exists ? prev.filter((p) => p.text !== item.text) : [...prev, item];
      if (next.length === 0) {
        abortControllerRef.current?.abort();
        setContinuations([]);
        setIsLoading(false);
      }
      return next;
    });
  };

  const handleClearSelection = () => {
    abortControllerRef.current?.abort();
    setSelectedItems([]);
    setContinuations([]);
    setIsLoading(false);
  };

  useEffect(() => () => {
    abortControllerRef.current?.abort();
  }, []);

  const handleGenerateContinuations = useCallback(async () => {
    if (selectedItems.length === 0) return;
    setIsLoading(true);
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const res = await fetchPlanContinuations({
        recipient,
        pictograms: selectedItems.map((item) => personalForm(item.text, settings.grammaticalForm, lang)),
        tone: settings.tone || 'natural',
        grammaticalForm: settings.grammaticalForm || 'masculine',
        userContext: settings.userContext || '',
        count: 5,
        language: locale,
        signal: controller.signal,
      });
      if (!controller.signal.aborted && res?.suggestions) {
        setContinuations(res.suggestions);
        setContinuationsOffline(res.offline === true || res.engine === 'client-offline');
      }
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.error('Error fetching plan continuations:', err);
      }
    } finally {
      if (!controller.signal.aborted) {
        setIsLoading(false);
      }
    }
  }, [selectedItems, recipient, settings.grammaticalForm, settings.tone, settings.userContext, lang, locale]);

  // Phrases are generated only when the person presses the button: each request
  // is a paid AI call, so tapping pictograms must never trigger one by itself.

  const handleAddPhrase = (text) => {
    if (onAddPlannedPhrase) {
      onAddPlannedPhrase({
        id: `plan-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        text,
        recipient,
        time: new Date().toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }),
      });
      setCopiedNotice(text);
      setTimeout(() => setCopiedNotice(null), 2500);
    }
  };

  const activeCategoryData = pictoCategories.find((c) => c.id === selectedCategory) || pictoCategories[0];
  const activeRecipientData = recipients.find((r) => r.id === recipient) || recipients[0];
  const visibleContinuations = selectedItems.length > 0 ? continuations : [];

  return (
    <div className="aac-planner aac-visual-planner">
      {/* Header */}
      <div className="aac-planner-hero">
        <div className="aac-planner-hero-info">
          <h1>{t('visualPlanner.title')}</h1>
          <p>
            {t('visualPlanner.subtitleBefore')}<strong>{t('visualPlanner.subtitleForWhom')}</strong>{t('visualPlanner.subtitleMid')}<strong>{t('visualPlanner.subtitleIdeas')}</strong>{t('visualPlanner.subtitleAfter')}
          </p>
        </div>
      </div>

      {/* Recipient Selection Bar */}
      <section className="aac-planner-section aac-recipient-section" aria-label={t('visualPlanner.recipientSectionAria')}>
        <div className="aac-section-title-row">
          <h2>{t('visualPlanner.whoHeading')}</h2>
          <span className="aac-section-hint">{t('visualPlanner.whoHint')}</span>
        </div>
        <div className="aac-recipient-grid" role="radiogroup" aria-label={t('visualPlanner.recipientGroupAria')}>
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

      {/* Main 2-Column Workspace */}
      <div className="aac-planner-layout">
        <div className="aac-planner-main">
          {/* Pictogram Selection */}
          <section className="aac-planner-section aac-picto-section" aria-label={t('visualPlanner.pictoSectionAria')}>
            <div className="aac-section-title-row">
              <h2>{t('visualPlanner.step1Title')}</h2>
              {selectedItems.length > 0 && (
                <button
                  type="button"
                  className="aac-tool aac-tool-small"
                  onClick={handleClearSelection}
                  aria-label={t('visualPlanner.clearSelectionAria')}
                >
                  <X size={14} />
                  <span>{t('common.clear')}</span>
                </button>
              )}
            </div>

            {/* Selected ideas tray */}
            <div className="aac-selected-tray" role="region" aria-label={t('visualPlanner.selectedTrayAria')}>
              <span className="aac-tray-label">{t('visualPlanner.selectedTrayLabel')}</span>
              {selectedItems.length === 0 ? (
                <span className="aac-tray-empty">{t('visualPlanner.selectedTrayEmpty')}</span>
              ) : (
                <div className="aac-tray-chips">
                  {selectedItems.map((item, idx) => {
                    const displayLabel = personalForm(item.text, settings.grammaticalForm, lang);
                    return (
                      <span key={idx} className="aac-tray-chip">
                        <img src={pictogramPath(item.picto)} alt="" />
                        <span>{displayLabel}</span>
                        <button
                          type="button"
                          onClick={() => handleToggleItem(item)}
                          aria-label={t('visualPlanner.removeItemAria', { label: displayLabel })}
                          title={t('visualPlanner.removeItemTitle')}
                        >
                          <X size={13} />
                        </button>
                      </span>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Category tabs */}
            <div className="aac-picto-category-tabs" role="tablist" aria-label={t('visualPlanner.pictoCategoriesAria')}>
              {pictoCategories.map((cat, catIdx) => {
                const isActive = activeCategoryData.id === cat.id;
                return (
                  <button
                    key={cat.id}
                    id={`vp-tab-${cat.id}`}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    aria-controls="vp-picto-panel"
                    tabIndex={isActive ? 0 : -1}
                    className={`aac-picto-cat-btn ${isActive ? 'is-active' : ''}`}
                    onClick={() => setSelectedCategory(cat.id)}
                    onKeyDown={(event) => handleRovingKeyDown(event, catIdx, pictoCategories.length, (i) => setSelectedCategory(pictoCategories[i].id), '[role="tablist"]', '[role="tab"]')}
                  >
                    <span>{cat.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Pictogram Grid */}
            <div id="vp-picto-panel" className="aac-picto-picker-grid" role="tabpanel" aria-labelledby={`vp-tab-${activeCategoryData.id}`}>
              {activeCategoryData.items.map((item, idx) => {
                const isSelected = selectedItems.some((p) => p.text === item.text);
                const displayLabel = personalForm(item.text, settings.grammaticalForm, lang);
                return (
                  <button
                    key={idx}
                    type="button"
                    className={`aac-picto-tile ${isSelected ? 'is-picked' : ''}`}
                    onClick={() => handleToggleItem(item)}
                    aria-pressed={isSelected}
                  >
                    <img src={pictogramPath(item.picto)} alt="" className="aac-picto-img" draggable="false" />
                    <span className="aac-picto-name">{displayLabel}</span>
                    {isSelected && <span className="aac-tile-picked-dot" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          </section>

          {/* AI Continuations Section */}
          <section className="aac-planner-section aac-continuations-section" aria-label={t('visualPlanner.continuationsAria')}>
            <div className="aac-section-title-row">
              <div>
                <h2>{continuationsOffline ? t('planner.offlineNote') : t('visualPlanner.step2Title')}</h2>
                <p className="aac-section-subtitle">
                  {t('visualPlanner.generatedFor')} <strong>{activeRecipientData.label}</strong>
                  {selectedItems.length > 0 && t('visualPlanner.fromIdeas', { ideas: selectedItems.map((p) => p.text).join(', ') })}
                </p>
              </div>
              <button
                type="button"
                className="aac-tool aac-generate-prominent aac-refresh-continuations"
                disabled={isLoading || selectedItems.length === 0}
                onClick={handleGenerateContinuations}
                title={visibleContinuations.length ? t('visualPlanner.regenerateTitle') : undefined}
              >
                {isLoading ? <Loader2 size={16} className="aac-spin" aria-hidden="true" /> : <Sparkles size={16} aria-hidden="true" />}
                <span>{isLoading ? t('visualPlanner.generating') : visibleContinuations.length ? t('visualPlanner.otherPhrases') : t('visualPlanner.generateBtn')}</span>
              </button>
            </div>

            {isLoading && (
              <div className="aac-planner-loading">
                <span className="aac-loading-dot" />
                <span>{t('visualPlanner.loadingText', { recipient: activeRecipientData.label })}</span>
              </div>
            )}

            {!isLoading && visibleContinuations.length === 0 && (
              <div className="aac-planner-empty-hint">
                <Layers size={28} aria-hidden="true" />
                <p>{selectedItems.length ? t('visualPlanner.readyHint') : t('visualPlanner.emptyHint')}</p>
              </div>
            )}

            {!isLoading && visibleContinuations.length > 0 && (
              <div className="aac-continuations-grid">
                {visibleContinuations.map((text, idx) => (
                  <article key={idx} className="aac-continuation-card">
                    <div className="aac-continuation-header">
                      <span className="aac-continuation-index">{idx + 1}</span>
                      <button
                        type="button"
                        className="aac-continuation-listen-btn"
                        onClick={() => {
                          if (tts?.speak) tts.speak(text);
                          else if (onSpeak) onSpeak(text);
                        }}
                        title={t('visualPlanner.listenTitle')}
                        aria-label={t('visualPlanner.listenAria', { text })}
                      >
                        <Volume2 size={17} />
                        <span>{t('visualPlanner.listenBtn')}</span>
                      </button>
                    </div>
                    <p className="aac-continuation-text">{text}</p>
                    <div className="aac-continuation-actions">
                      <button
                        type="button"
                        className="aac-continuation-add-btn"
                        onClick={() => handleAddPhrase(text)}
                        title={t('visualPlanner.addToScriptTitle')}
                      >
                        <Plus size={16} />
                        <span>{t('visualPlanner.addToScriptBtn')}</span>
                      </button>
                      <button
                        type="button"
                        className="aac-continuation-speak-now-btn"
                        onClick={() => {
                          if (onSpeak) onSpeak(text);
                        }}
                        title={t('visualPlanner.speakNowTitle')}
                      >
                        <Send size={15} />
                        <span>{t('visualPlanner.speakNowBtn')}</span>
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Sidebar: Planned Script */}
        <aside className="aac-planned-script-panel" aria-label={t('visualPlanner.scriptPanelAria')}>
          <div className="aac-script-header">
            <div>
              <h3>{t('visualPlanner.scriptTitle')}</h3>
              <p>{plannedPhrases.length} {plannedPhrases.length === 1 ? t('visualPlanner.phraseSingular') : t('visualPlanner.phrasePlural')}</p>
            </div>
            {plannedPhrases.length > 0 && (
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

          {copiedNotice && (
            <div className="aac-script-toast" role="status">
              <Check size={14} />
              <span>{t('visualPlanner.addedToast')}</span>
            </div>
          )}

          {plannedPhrases.length === 0 ? (
            <div className="aac-script-empty">
              <MessageSquare size={32} />
              <h4>{t('visualPlanner.emptyScriptTitle')}</h4>
              <p>{t('visualPlanner.emptyScriptDesc')}</p>
            </div>
          ) : (
            <ol className="aac-script-list">
              {plannedPhrases.map((phrase, idx) => {
                const phraseRecipientLabel = recipients.find((r) => r.id === phrase.recipient)?.label || recipients[recipients.length - 1].label;
                return (
                  <li key={phrase.id || idx} className="aac-script-item">
                    <div className="aac-script-item-top">
                      <span className="aac-script-num">{idx + 1}</span>
                      <span className="aac-script-rec-tag">{t('visualPlanner.forRecipient', { label: phraseRecipientLabel })}</span>
                      <div className="aac-script-reorder-tools">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => onReorderPlannedPhrases && onReorderPlannedPhrases(idx, idx - 1)}
                          title={t('visualPlanner.moveUp')}
                          aria-label={t('visualPlanner.moveUp')}
                        >
                          <ArrowUp size={14} />
                        </button>
                        <button
                          type="button"
                          disabled={idx === plannedPhrases.length - 1}
                          onClick={() => onReorderPlannedPhrases && onReorderPlannedPhrases(idx, idx + 1)}
                          title={t('visualPlanner.moveDown')}
                          aria-label={t('visualPlanner.moveDown')}
                        >
                          <ArrowDown size={14} />
                        </button>
                      </div>
                    </div>
                    <p className="aac-script-text">{phrase.text}</p>
                    <div className="aac-script-actions">
                      <button
                        type="button"
                        className="aac-script-speak-btn"
                        onClick={() => onSpeak && onSpeak(phrase.text)}
                        title={t('visualPlanner.speakPhraseTitle')}
                      >
                        <Volume2 size={16} />
                        <span>{t('common.speak')}</span>
                      </button>
                      <button
                        type="button"
                        className="aac-script-copy-btn"
                        onClick={() => onInsertIntoComposer && onInsertIntoComposer(phrase.text)}
                        title={t('visualPlanner.toMessageTitle')}
                      >
                        <Send size={14} />
                        <span>{t('visualPlanner.toMessageBtn')}</span>
                      </button>
                      <button
                        type="button"
                        className="aac-script-remove-btn"
                        onClick={() => onRemovePlannedPhrase && onRemovePlannedPhrase(phrase.id, idx)}
                        title={t('visualPlanner.deleteFromScriptTitle')}
                        aria-label={t('visualPlanner.deletePhraseAria')}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}

          {plannedPhrases.length > 0 && (
            <div className="aac-script-footer">
              <button
                type="button"
                className="aac-tool aac-speak-all-btn"
                onClick={() => {
                  const fullText = plannedPhrases.map((p) => p.text).join(' ');
                  if (onSpeak) onSpeak(fullText);
                }}
                title={t('visualPlanner.speakAllTitle')}
              >
                <Volume2 size={18} />
                <span>{t('visualPlanner.speakAllBtn')}</span>
              </button>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
