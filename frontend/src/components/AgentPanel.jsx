import { useRef, useState } from 'react';
import { Sparkles, Lightbulb, Calendar, User, Plus, Trash2, CheckCircle2, ArrowRight } from 'lucide-react';
import { useI18n } from '../i18n';

const colors = [
  ['green', 'agent.color.green', '#57ad7b'], ['warm white', 'agent.color.warmWhite', '#eac96b'],
  ['blue', 'agent.color.blue', '#6498e0'], ['red', 'agent.color.red', '#dc737b'],
  ['purple', 'agent.color.purple', '#aa85d4'], ['white', 'agent.color.white', '#f1f2f6'],
];
function tomorrow() {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

export function AgentPanel({
  agentLight = { state: 'off', color: 'green', brightness: 100 },
  onToggleLight = () => {}, calendarEvents = [], onAddCalendarEvent = () => {},
  onDeleteCalendarEvent = () => {}, userContext = '', onOpenContextModal = () => {},
  actionLog = [], onProcessCommand = () => {},
}) {
  const { t } = useI18n();
  const [commandInput, setCommandInput] = useState('');
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [feedback, setFeedback] = useState(null);
  const [isAddingEvent, setIsAddingEvent] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newDate, setNewDate] = useState(tomorrow);
  const [newTime, setNewTime] = useState('11:00');
  const [newDesc, setNewDesc] = useState('');
  const eventTrigger = useRef(null);
  const isLightOn = agentLight.state === 'on';
  const lightColor = agentLight.color || 'green';
  const selectedColor = colors.find(([id]) => id === lightColor) || colors[0];

  async function run(action, success, after) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setFeedback(null);
    try {
      const result = await action();
      if (!result || result.status === 'error') throw new Error('request failed');
      setFeedback({ text: success || result.message || t('agent.requestProcessed'), error: false });
      after?.();
    } catch {
      setFeedback({ text: t('agent.actionFailed'), error: true });
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  function command(text) {
    if (!text.trim()) return;
    run(() => onProcessCommand(text.trim()), '', () => setCommandInput(''));
  }
  function closeEventForm() {
    setIsAddingEvent(false);
    eventTrigger.current?.focus();
  }

  return <div className="aac-agent-panel">
    <div className="aac-section-heading"><div><h1>{t('agent.title')}</h1><p>{t('agent.subtitle')}</p></div><span className="aac-demo-label">{t('agent.demoSpace')}</span></div>
    <form className="aac-command" onSubmit={event => { event.preventDefault(); command(commandInput); }}>
      <label htmlFor="agent-command"><Sparkles size={18} aria-hidden="true" />{t('agent.commandLabel')}</label>
      <div><input id="agent-command" value={commandInput} onChange={event => setCommandInput(event.target.value)} placeholder={t('agent.commandPlaceholder')} disabled={pending} /><button className="aac-primary" disabled={pending || !commandInput.trim()}>{pending ? t('agent.processing') : t('agent.send')}<ArrowRight size={18} aria-hidden="true" /></button></div>
      <p>{t('agent.commandHint')}</p>
    </form>
    {feedback && <p className={feedback.error ? 'aac-error' : 'aac-notice'} role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
    <div className="aac-agent-grid">
      <section className="aac-agent-card" aria-labelledby="agent-light-title">
        <div className="aac-card-heading"><h2 id="agent-light-title"><Lightbulb size={20} aria-hidden="true" />{t('agent.lightTitle')}</h2><span className="aac-demo-label">{t('agent.demo')}</span></div>
        <div className="aac-light-preview">
          <button type="button" id="agent-smart-light-bulb" aria-label={isLightOn ? t('agent.lightTurnOffAria') : t('agent.lightTurnOnAria')} aria-pressed={isLightOn} disabled={pending}
            style={{ '--light-color': isLightOn ? selectedColor[2] : '#e8eaf2' }}
            onClick={() => run(() => onToggleLight(isLightOn ? 'off' : 'on', lightColor), isLightOn ? t('agent.lightOff') : t('agent.lightOn'))}><Lightbulb size={40} aria-hidden="true" /></button>
          <strong>{isLightOn ? t('agent.lightOnState', { color: t(selectedColor[1]) }) : t('agent.lightOffState')}</strong><p>{t('agent.lightDesc')}</p>
        </div>
        <div className="aac-light-colors" role="group" aria-label={t('agent.lightColorAria')}>{colors.map(([id, label, hex]) => <button key={id} className="aac-tool" type="button" aria-pressed={isLightOn && lightColor === id} disabled={pending} onClick={() => run(() => onToggleLight('on', id), t('agent.colorUpdated'))}><span style={{ background: hex }} aria-hidden="true" />{t(label)}</button>)}</div>
        <button type="button" id="agent-toggle-light-btn" className="aac-tool aac-full-width" disabled={pending} onClick={() => run(() => onToggleLight(isLightOn ? 'off' : 'on', lightColor), isLightOn ? t('agent.lightOff') : t('agent.lightOn'))}>{isLightOn ? t('agent.turnOff') : t('agent.turnOn')}</button>
      </section>
      <section className="aac-agent-card" aria-labelledby="agent-calendar-title">
        <div className="aac-card-heading"><h2 id="agent-calendar-title"><Calendar size={20} aria-hidden="true" />{t('agent.calendarTitle')}</h2><button ref={eventTrigger} className="aac-tool" type="button" aria-expanded={isAddingEvent} aria-controls="agent-event-form" onClick={() => setIsAddingEvent(value => !value)}><Plus size={16} aria-hidden="true" />{isAddingEvent ? t('common.cancel') : t('agent.newEvent')}</button></div>
        {isAddingEvent && <form id="agent-event-form" className="aac-event-form" onSubmit={event => { event.preventDefault(); if (newTitle.trim()) run(() => onAddCalendarEvent({ title: newTitle.trim(), date: newDate, time: newTime, description: newDesc.trim() }), t('agent.eventSaved'), () => { setNewTitle(''); setNewDesc(''); closeEventForm(); }); }}>
          <label htmlFor="event-title">{t('agent.eventTitle')}</label><input autoFocus id="event-title" value={newTitle} onChange={event => setNewTitle(event.target.value)} required maxLength={200} placeholder={t('agent.eventTitlePlaceholder')} />
          <div className="aac-event-date"><div><label htmlFor="event-date">{t('agent.eventDate')}</label><input id="event-date" type="date" value={newDate} onChange={event => setNewDate(event.target.value)} required /></div><div><label htmlFor="event-time">{t('agent.eventTime')}</label><input id="event-time" type="time" value={newTime} onChange={event => setNewTime(event.target.value)} /></div></div>
          <label htmlFor="event-notes">{t('agent.eventNotes')} <span>{t('agent.optional')}</span></label><input id="event-notes" value={newDesc} onChange={event => setNewDesc(event.target.value)} />
          <button className="aac-primary" disabled={pending || !newTitle.trim()}>{pending ? t('agent.saving') : t('agent.saveEvent')}</button>
        </form>}
        {!calendarEvents.length && !isAddingEvent && <div className="aac-calendar-empty"><Calendar size={32} aria-hidden="true" /><h3>{t('agent.calendarEmptyTitle')}</h3><p>{t('agent.calendarEmptyDesc')}</p></div>}
        <ol className="aac-events">{calendarEvents.map(event => <li key={event.id}><div><strong>{event.title}</strong><span>{event.date}{event.time ? ' · ' + event.time : ''}</span>{event.description && <p>{event.description}</p>}</div><button type="button" className="aac-icon-tool" disabled={pending} aria-label={t('agent.deleteEventAria', { title: event.title })} onClick={() => { if (window.confirm(t('agent.deleteEventConfirm', { title: event.title }))) run(() => onDeleteCalendarEvent(event.id), t('agent.eventDeleted')); }}><Trash2 size={18} aria-hidden="true" /></button></li>)}</ol>
        <p className="aac-card-note">{t('agent.calendarNote')}</p>
      </section>
    </div>
    <section className="aac-agent-card" aria-labelledby="agent-memory-title">
      <div className="aac-card-heading"><h2 id="agent-memory-title"><User size={20} aria-hidden="true" />{t('agent.aboutYou')}</h2><button type="button" id="agent-edit-context-btn" className="aac-tool" onClick={onOpenContextModal}>{t('agent.editContext')}</button></div>
      <p className="aac-card-note">{t('agent.aboutYouNote')}</p>
      <div className="aac-memory">{userContext?.trim() || t('agent.aboutYouEmpty')}</div>
    </section>
    {actionLog.length > 0 && <section className="aac-agent-card" aria-labelledby="agent-activity-title"><div className="aac-card-heading"><h2 id="agent-activity-title"><CheckCircle2 size={20} aria-hidden="true" />{t('agent.recentActivity')}</h2></div><ol className="aac-activity">{actionLog.slice(0, 10).map((action, index) => <li key={action.id || index}><span>{action.result?.message || (action.tool && { control_light: t('agent.log.light'), add_calendar_event: t('agent.log.event'), update_context: t('agent.log.context') }[action.tool]) || t('agent.requestProcessed')}</span><time>{action.timestamp?.slice(11, 16)}</time></li>)}</ol></section>}
  </div>;
}
