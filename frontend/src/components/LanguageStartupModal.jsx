import React, { useEffect, useRef } from 'react';
import { Globe, Volume2 } from 'lucide-react';
import './LanguageStartupModal.css';

export function LanguageStartupModal({ onSelectLanguage }) {
  const dialogRef = useRef(null);

  useEffect(() => {
    const previouslyFocused = document.activeElement;
    const dialog = dialogRef.current;
    dialog?.focus({ preventScroll: true });
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    // Keep Tab / Shift+Tab inside the dialog: it is modal and must be answered first.
    const onKeyDown = event => {
      if (event.key !== 'Tab' || !dialog) return;
      const nodes = [...dialog.querySelectorAll('button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')]
        .filter(node => node.getClientRects().length);
      if (!nodes.length) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement;
      if (!dialog.contains(active)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && (active === first || active === dialog)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = overflow;
      // Return focus to where the person was before the dialog opened.
      if (previouslyFocused && previouslyFocused !== document.body && typeof previouslyFocused.focus === 'function' && document.contains(previouslyFocused)) {
        previouslyFocused.focus({ preventScroll: true });
      }
    };
  }, []);

  return (
    <div className="lang-startup-backdrop" role="presentation">
      <div
        ref={dialogRef}
        className="lang-startup-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="lang-startup-title"
        aria-describedby="lang-startup-subtitle"
        tabIndex={-1}
      >
        <div className="lang-startup-badge" aria-hidden="true">
          <Globe className="w-5 h-5" aria-hidden="true" />
          <span>Vocalis AAC</span>
        </div>

        <h1 id="lang-startup-title" className="lang-startup-title">
          <span lang="es">Elige tu idioma</span> · <span lang="en">Choose your language</span>
        </h1>
        <p id="lang-startup-subtitle" className="lang-startup-subtitle">
          <span lang="es">Selecciona el idioma para los pictogramas, las sugerencias y la voz.</span>
          <br />
          <span lang="en">Select the language for your board, suggestions, and voice.</span>
        </p>

        <div className="lang-startup-options">
          <button
            type="button"
            className="lang-startup-card"
            data-lang="es"
            lang="es"
            onClick={() => onSelectLanguage('es')}
          >
            <span className="lang-startup-code" aria-hidden="true">ES</span>
            <span className="lang-startup-card-body">
              <strong className="lang-startup-card-title">Español</strong>
              <span className="lang-startup-card-meta">España (es-ES)</span>
              <span className="lang-startup-card-desc">
                Tablero, voz y conversación en directo, todo en español.
              </span>
            </span>
            <span className="lang-startup-card-icon" aria-hidden="true">
              <Volume2 className="w-5 h-5" />
            </span>
          </button>

          <button
            type="button"
            className="lang-startup-card"
            data-lang="en"
            lang="en"
            onClick={() => onSelectLanguage('en')}
          >
            <span className="lang-startup-code" aria-hidden="true">EN</span>
            <span className="lang-startup-card-body">
              <strong className="lang-startup-card-title">English</strong>
              <span className="lang-startup-card-meta">United States (en-US)</span>
              <span className="lang-startup-card-desc">
                Board, voice, and live conversation, all in English.
              </span>
            </span>
            <span className="lang-startup-card-icon" aria-hidden="true">
              <Volume2 className="w-5 h-5" />
            </span>
          </button>
        </div>

        <p className="lang-startup-footer">
          <span lang="es">Puedes cambiarlo en cualquier momento en Ajustes.</span> · <span lang="en">You can change this anytime in Settings.</span>
        </p>
      </div>
    </div>
  );
}
