import { useEffect, useRef, useState } from 'react';
import { Play, RotateCcw, Sparkles, X } from 'lucide-react';
import { useI18n } from '../i18n';
import './welcome-video.css';

const VIDEO_SRC = './tutorials/03_indepth_onboarding.mp4?v=2';
const VIDEO_POSTER = './tutorials/03_indepth_onboarding_poster.jpg';
const VIDEO_SUBTITLES = './tutorials/03_indepth_onboarding.vtt';

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), video[controls], [tabindex]:not([tabindex="-1"])';

export function WelcomeVideoModal({ onClose, onStartInteractiveTour }) {
  const { t, isEnglish } = useI18n();
  const videoRef = useRef(null);
  const dialogRef = useRef(null);
  // The video never autoplays: people start it themselves (sudden sound can be distressing).
  const [needsManualPlay, setNeedsManualPlay] = useState(true);
  const [isEnded, setIsEnded] = useState(false);

  // Remember what had focus before the dialog opened and restore it on close.
  useEffect(() => {
    const previouslyFocused = document.activeElement;
    dialogRef.current?.focus({ preventScroll: true });
    const video = videoRef.current;
    return () => {
      video?.pause();
      if (previouslyFocused && typeof previouslyFocused.focus === 'function' && document.contains(previouslyFocused)) {
        previouslyFocused.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose({ completed: isEnded });
        return;
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const nodes = [...dialogRef.current.querySelectorAll(FOCUSABLE)].filter(node => node.getClientRects().length);
      if (!nodes.length) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement;
      if (!dialogRef.current.contains(active)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && (active === first || active === dialogRef.current)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, isEnded]);

  const handleManualPlay = () => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = false;
    setNeedsManualPlay(false);
    setIsEnded(false);
    video.play().catch(() => setNeedsManualPlay(true));
    video.focus({ preventScroll: true });
  };

  const handleReplay = () => {
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = 0;
    setIsEnded(false);
    setNeedsManualPlay(false);
    video.play().catch(() => setNeedsManualPlay(true));
  };

  const handleClose = () => {
    videoRef.current?.pause();
    onClose({ completed: isEnded });
  };

  const handleStartTour = () => {
    videoRef.current?.pause();
    onStartInteractiveTour();
  };

  return (
    <div className="welcome-video-backdrop" role="presentation">
      <div
        ref={dialogRef}
        className="welcome-video-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="welcome-video-title"
        tabIndex={-1}
      >
        <div className="welcome-video-header">
          <div className="welcome-video-title-group">
            <span className="welcome-video-badge">{t('welcome.badge')}</span>
            <h2 id="welcome-video-title">{t('welcome.title')}</h2>
          </div>
          <button
            type="button"
            className="welcome-video-close"
            onClick={handleClose}
            aria-label={t('welcome.closeAria')}
            title={t('common.close')}
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {isEnglish && (
          <div role="note" className="welcome-video-lang-note">
            {t('welcome.spanishAudioNote')}
          </div>
        )}

        <div className="welcome-video-stage">
          <video
            ref={videoRef}
            className="welcome-video-player"
            controls
            playsInline
            preload="metadata"
            poster={VIDEO_POSTER}
            lang="es"
            onPlay={() => {
              setNeedsManualPlay(false);
              setIsEnded(false);
            }}
            onEnded={() => setIsEnded(true)}
          >
            <source src={VIDEO_SRC} type="video/mp4" />
            <track kind="captions" srcLang="es" label="Español" src={VIDEO_SUBTITLES} default />
            {t('welcome.unsupportedVideo')}
          </video>

          {needsManualPlay && (
            <button
              type="button"
              className="welcome-video-play-overlay"
              onClick={handleManualPlay}
            >
              <span className="welcome-video-play-circle">
                <Play className="w-8 h-8 fill-current" aria-hidden="true" />
              </span>
              <span>{t('welcome.playGuide')}</span>
            </button>
          )}
        </div>

        <div className="welcome-video-footer">
          <p className="welcome-video-caption">
            {t('welcome.caption')}
          </p>
          <div className="welcome-video-actions">
            {isEnded && (
              <button
                type="button"
                className="welcome-video-btn welcome-video-btn-secondary"
                onClick={handleReplay}
              >
                <RotateCcw className="w-4 h-4" aria-hidden="true" />
                <span>{t('welcome.replay')}</span>
              </button>
            )}
            <button
              type="button"
              className="welcome-video-btn welcome-video-btn-secondary"
              onClick={handleStartTour}
            >
              <Sparkles className="w-4 h-4" aria-hidden="true" />
              <span>{t('welcome.interactiveTour')}</span>
            </button>
            <button
              type="button"
              className="welcome-video-btn welcome-video-btn-primary"
              onClick={handleClose}
            >
              {isEnded ? t('welcome.startUsing') : t('welcome.skipAndEnter')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
