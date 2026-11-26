import { useEffect, useRef, useState } from 'react';
import { ArrowDown, FolderOpen, MessageSquare, MessageSquarePlus, Trash2, X } from 'lucide-react';
import { useI18n } from '../i18n';

const UNIDENTIFIED_LABELS = new Set(['Voz sin identificar', 'Unidentified voice', 'Interlocutor', 'Speaker']);

function speakerTone(key) {
  let hash = 0;
  for (const character of String(key)) hash = (hash * 31 + character.charCodeAt(0)) | 0;
  return Math.abs(hash) % 3;
}

export function ConversationSidebar({
  history = [],
  speakerLabels = true,
  isOpen,
  liveInterimText = '',
  liveStreamingWords = [],
  isSpeechDetected = false,
  isTranscribing = false,
  onClose,
  onResetConversation,
  savedConversations = [],
  activeConversationId = null,
  onLoadConversation,
  onDeleteSavedConversation,
  onClearSavedConversations,
}) {
  const { t } = useI18n();
  const scroller = useRef(null);
  const following = useRef(true);
  const [atBottom, setAtBottom] = useState(true);

  function goToLatest() {
    const node = scroller.current;
    if (node) node.scrollTop = node.scrollHeight;
    following.current = true;
    setAtBottom(true);
  }

  useEffect(() => {
    if (following.current) {
      const node = scroller.current;
      if (node) node.scrollTop = node.scrollHeight;
    }
  }, [history, liveInterimText, isSpeechDetected, isOpen]);

  useEffect(() => {
    const node = scroller.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (following.current) node.scrollTop = node.scrollHeight;
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return <aside id="conversation-messages" className="aac-chat-panel" data-open={isOpen} aria-labelledby="conversation-messages-title">
    <div className="aac-chat-heading">
      <div><MessageSquare size={18} aria-hidden="true" /><h2 id="conversation-messages-title">{t('sidebar.title')}</h2></div>
      <div className="aac-chat-heading-actions">
        {onResetConversation && (
          <button
            type="button"
            id="conversation-sidebar-reset"
            className="aac-icon-tool aac-chat-reset"
            onClick={onResetConversation}
            disabled={!history.length}
            aria-label={t('sidebar.resetAria')}
            title={t('sidebar.resetTitle')}
          >
            <MessageSquarePlus size={18} aria-hidden="true" />
          </button>
        )}
        <button type="button" className="aac-icon-tool aac-chat-close" onClick={onClose} aria-label={t('sidebar.closeAria')}><X size={18} aria-hidden="true" /></button>
      </div>
    </div>
    <p className="aac-chat-caption">{t('sidebar.caption')}</p>
    <div ref={scroller} className="aac-chat-scroll" role="log" aria-label={t('sidebar.messagesAria')} aria-live="polite" aria-relevant="additions" tabIndex={0}
      onScroll={event => {
        const node = event.currentTarget;
        const next = node.scrollHeight - node.scrollTop - node.clientHeight < 32;
        following.current = next;
        setAtBottom(next);
      }}>
      {!history.length && !(liveInterimText || isSpeechDetected || isTranscribing) && <div className="aac-chat-empty"><MessageSquare size={26} aria-hidden="true" /><p>{t('sidebar.empty')}</p></div>}
      <ol className="aac-chat-messages">{history.map((message, index) => {
        const self = message.sender === 'user';
        const speaker = self ? t('common.you') : speakerLabels && message.speaker_label && !UNIDENTIFIED_LABELS.has(message.speaker_label) ? message.speaker_label : t('common.partner');
        const key = speakerLabels ? message.speaker || speaker : 'partner';
        return <li key={index} className={'aac-chat-message ' + (self ? 'is-self' : 'speaker-tone-' + speakerTone(key))}>
          <div className="aac-chat-meta"><span>{speaker}</span><span className="aac-chat-time">{message.time}</span></div>
          <p className="aac-chat-bubble">{message.text}</p>
        </li>;
      })}
      {(liveInterimText || isSpeechDetected || isTranscribing) && (
        <li className="aac-chat-message speaker-tone-0 is-live-streaming" aria-live="off">
          <div className="aac-chat-meta">
            <span className="aac-chat-live-badge"><span className="aac-chat-live-dot" aria-hidden="true" />{t('sidebar.liveBadge')}</span>
            <span className="aac-chat-time">{isSpeechDetected ? t('sidebar.listening') : t('sidebar.confirming')}</span>
          </div>
          <p className="aac-chat-bubble aac-chat-bubble-live">
            {(Array.isArray(liveStreamingWords) && liveStreamingWords.length > 0) ? (
              liveStreamingWords.map((item, idx) => (
                <span key={item.key}>
                  {idx > 0 ? ' ' : ''}
                  <span className={'aac-stream-word' + (item.isFresh ? ' is-fresh' : '')}>{item.word}</span>
                </span>
              ))
            ) : liveInterimText ? (
              liveInterimText
            ) : (
              <span className="aac-word-ghost-track" aria-hidden="true">
                <span className="aac-word-ghost w-short" />
                <span className="aac-word-ghost w-med" />
              </span>
            )}
            {liveInterimText && <span className="aac-stream-caret" aria-hidden="true" />}
          </p>
        </li>
      )}</ol>
      {savedConversations.length > 0 && (
        <details className="aac-chat-saved-drawer" open={!history.length || undefined}>
          <summary>
            <FolderOpen size={15} aria-hidden="true" />
            <span>{t('sidebar.savedDrawer', { count: savedConversations.length })}</span>
          </summary>
          <div className="aac-chat-saved-list">
            {savedConversations.map(conv => (
              <div key={conv.id} className={'aac-chat-saved-item' + (activeConversationId === conv.id ? ' is-active' : '')}>
                <button
                  type="button"
                  className="aac-chat-saved-load"
                  onClick={() => onLoadConversation?.(conv.id)}
                  aria-label={t('board.resumeConvAria', { title: conv.title })}
                  title={t('sidebar.loadTitle')}
                >
                  <strong>{conv.title}</strong>
                  <small>{conv.dateLabel || ''} · {conv.messages?.length || 0} {t('board.msgsShort')}</small>
                </button>
                {onDeleteSavedConversation && (
                  <button
                    type="button"
                    className="aac-icon-tool aac-chat-saved-delete"
                    onClick={() => onDeleteSavedConversation(conv.id)}
                    aria-label={t('board.deleteSavedConvAria', { title: conv.title })}
                    title={t('sidebar.deleteTitle')}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                )}
              </div>
            ))}
            {savedConversations.length > 1 && onClearSavedConversations && (
              <button
                type="button"
                className="aac-tool aac-chat-saved-clear"
                onClick={() => {
                  if (window.confirm(t('sidebar.clearAllConfirm'))) {
                    onClearSavedConversations();
                  }
                }}
              >
                <Trash2 size={14} aria-hidden="true" />
                <span>{t('sidebar.clearAllBtn')}</span>
              </button>
            )}
          </div>
        </details>
      )}
    </div>
    {!atBottom && <button type="button" className="aac-tool aac-chat-latest" onClick={goToLatest}><ArrowDown size={16} aria-hidden="true" />{t('sidebar.goToLatest')}</button>}
  </aside>;
}
