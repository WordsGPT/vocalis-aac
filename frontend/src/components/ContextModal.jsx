import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X, User, Trash2 } from 'lucide-react';
import { useI18n } from '../i18n';

function ContextModalDialog({ onClose, contextValue = '', onSaveContext }) {
  const { t } = useI18n();
  const dialogRef = useRef(null);
  const textareaRef = useRef(null);
  const [text, setText] = useState(contextValue || '');
  const textRef = useRef(text);
  const previousFocusRef = useRef(null);

  useEffect(() => {
    textRef.current = text;
  }, [text]);

  // Ask before throwing away unsaved edits (Escape, backdrop, close and cancel).
  const requestClose = useCallback(() => {
    const dirty = textRef.current.trim() !== (contextValue || '').trim();
    if (dirty && typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(t('context.discardConfirm'))) {
      textareaRef.current?.focus();
      return;
    }
    onClose();
  }, [contextValue, onClose, t]);

  useEffect(() => {
    const timer = setTimeout(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.selectionStart = textareaRef.current.value.length;
        textareaRef.current.selectionEnd = textareaRef.current.value.length;
      }
    }, 50);
    return () => clearTimeout(timer);
  }, []);

  // Focus trap & escape key
  useEffect(() => {
    previousFocusRef.current = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        requestClose();
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        onSaveContext(textRef.current.trim());
        onClose();
      }
      if (e.key === 'Tab') {
        const nodes = [...dialogRef.current.querySelectorAll('button:not(:disabled), textarea:not(:disabled)')];
        const first = nodes[0];
        const last = nodes[nodes.length - 1];
        if (e.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('keydown', handleKey);
      document.body.style.overflow = overflow;
      previousFocusRef.current?.focus();
    };
  }, [onClose, onSaveContext, requestClose]);

  const handleSave = () => {
    onSaveContext(text.trim());
    onClose();
  };

  const handleClear = () => {
    setText('');
    textareaRef.current?.focus();
  };

  const insertTemplate = (snippet) => {
    const offset = text.trim() ? text.trim().length + 1 : 0;
    setText((prev) => {
      const trimmed = prev.trim();
      return (trimmed ? `${trimmed} ${snippet}` : snippet).slice(0, 2000);
    });
    requestAnimationFrame(() => {
      const input = textareaRef.current;
      input?.focus();
      const placeholder = snippet.match(/\[[^\]]+\]|\.\.\./);
      if (placeholder) input?.setSelectionRange(offset + placeholder.index, offset + placeholder.index + placeholder[0].length);
    });
  };

  const templates = [
    { label: t('context.tplNameLabel'), text: t('context.tplNameText') },
    { label: t('context.tplCityLabel'), text: t('context.tplCityText') },
    { label: t('context.tplPetLabel'), text: t('context.tplPetText') },
    { label: t('context.tplLikesLabel'), text: t('context.tplLikesText') },
    { label: t('context.tplDoctorLabel'), text: t('context.tplDoctorText') },
  ];

  return (
    <div
      className="settings-backdrop fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-5 animate-fade-in"
      onClick={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="context-modal-title"
        tabIndex={-1}
        className="settings-dialog rounded-t-2xl sm:rounded-2xl w-full max-w-lg max-h-[94dvh] sm:max-h-[92dvh] h-[94dvh] sm:h-auto flex flex-col overflow-hidden text-left shadow-2xl border border-[#e1e5ee]"
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#e1e5ee] bg-white">
          <div className="flex items-center gap-2.5">
            <User className="w-5 h-5 text-[#5146bd]" aria-hidden="true" />
            <h2 id="context-modal-title" className="text-lg font-bold text-[#242b40] m-0">
              {t('context.title')}
            </h2>
          </div>
          <button
            type="button"
            onClick={requestClose}
            className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center p-2 rounded-xl text-[#606b80] hover:text-[#242b40] hover:bg-[#f1f0fa] border border-transparent hover:border-[#d6dce7] transition-colors cursor-pointer"
            title={t('context.closeTitle')}
            aria-label={t('context.closeAria')}
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="settings-body flex-1 min-h-0 p-5 sm:p-6 overflow-y-auto space-y-4 text-sm">
          <p className="text-sm text-[#555f73] m-0 leading-relaxed">
            {t('context.description')}
          </p>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label htmlFor="user-context-textarea" className="block text-sm font-semibold text-[#242b40]">
                {t('context.textareaLabel')}
              </label>
              {text && (
                <button
                  type="button"
                  onClick={handleClear}
                  className="text-sm min-h-[44px] px-3 py-1 rounded-lg text-[#9c3944] hover:bg-[#fff3f3] flex items-center gap-1 cursor-pointer bg-transparent border border-transparent font-medium"
                >
                  <Trash2 className="w-4 h-4" aria-hidden="true" /> {t('common.clear')}
                </button>
              )}
            </div>
            <textarea
              id="user-context-textarea"
              ref={textareaRef}
              rows={5}
              maxLength={2000}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={t('context.placeholder')}
              className="w-full bg-white text-[#242b40] rounded-xl p-3 border border-[#8a94a8] text-base focus:border-[#5146bd] font-medium resize-y placeholder:text-[#5f6980] leading-relaxed"
            />
            <p className="text-xs text-[#555f73] mt-1.5">{t('context.charCount', { count: text.length })}</p>
          </div>

          {/* Quick Starter Templates */}
          <div>
            <span className="text-sm font-bold text-[#555f73] block mb-1.5">
              {t('context.quickIdeasTitle')}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {templates.map((tpl) => (
                <button
                  key={tpl.label}
                  type="button"
                  onClick={() => insertTemplate(tpl.text)}
                  className="text-sm min-h-[44px] px-3 py-1.5 rounded-xl bg-[#fafbfe] hover:bg-[#eeecfa] text-[#454e64] hover:text-[#5146bd] border border-[#8a94a8] hover:border-[#5146bd] font-medium transition-colors cursor-pointer"
                >
                  {tpl.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Modal Footer */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-3 border-t border-[#e1e5ee] bg-[#fafbfe]" style={{ paddingBottom: 'max(12px, env(safe-area-inset-bottom, 12px))' }}>
          <span className="text-xs text-[#555f73]">{t('context.shortcutHint')}</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={requestClose}
              className="min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold text-[#454e64] hover:text-[#242b40] bg-white hover:bg-[#f1f0fa] transition-colors cursor-pointer border border-[#8a94a8]"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold text-white bg-[#5146bd] hover:bg-[#40359e] transition-colors flex items-center gap-1.5 cursor-pointer"
            >
              {t('context.saveBtn')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function ContextModal({ isOpen, onClose, contextValue = '', onSaveContext }) {
  if (!isOpen) return null;
  return (
    <ContextModalDialog
      key={contextValue}
      onClose={onClose}
      contextValue={contextValue}
      onSaveContext={onSaveContext}
    />
  );
}
