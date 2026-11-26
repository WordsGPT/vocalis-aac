import React, { useEffect, useRef, useState } from 'react';
import { micErrorKey, toWav, translateOr } from './VoiceCloner';
import { clearPocketVoice, loadPocketVoice, savePocketVoice } from '../services/pocketVoice';
import { useI18n } from '../i18n';

export function PocketCloner({ available, onSelected, onRemoved }) {
  const { t, isEnglish } = useI18n();
  const [ready, setReady] = useState(false);
  const [recording, setRecording] = useState(false);
  const [status, setStatus] = useState('');
  const [consent, setConsent] = useState(false);
  // Read consent through a ref so async callbacks (recorder.onstop) see the latest value.
  const consentRef = useRef(false);
  const startingRef = useRef(false);
  const recorder = useRef(null);
  const streamRef = useRef(null);
  const timerRef = useRef(null);
  const unmountedRef = useRef(false);

  useEffect(() => {
    unmountedRef.current = false;
    loadPocketVoice().then((blob) => { if (!unmountedRef.current) setReady(!!blob); }).catch(() => {});
    return () => {
      unmountedRef.current = true;
      clearTimeout(timerRef.current);
      if (recorder.current?.state === 'recording') recorder.current.stop();
      streamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  const choose = async (file) => {
    if (!file || !consentRef.current || unmountedRef.current) return;
    try {
      const sample = await toWav(file, t('voiceCloner.maxDurationError'));
      if (unmountedRef.current) return;
      if (sample.duration < 5 || sample.duration > 30) {
        const invalid = new Error(t('pocketCloner.durationError'));
        invalid.translated = true;
        throw invalid;
      }
      // Re-check right before persisting: consent may have been withdrawn while decoding.
      if (!consentRef.current) {
        setStatus(t('pocketCloner.consentRequired'));
        return;
      }
      await savePocketVoice(sample.wav);
      if (unmountedRef.current) return;
      setReady(true);
      setStatus(available ? t('pocketCloner.savedAvailable') : t('pocketCloner.notSupported'));
      onSelected?.();
    } catch (error) {
      console.warn('Pocket voice sample could not be saved:', error);
      if (!unmountedRef.current) {
        setStatus(error?.translated ? error.message : translateOr(t, 'voiceCloner.decodeError', 'pocketCloner.saveError'));
      }
    }
  };

  const record = async () => {
    if (recording) { clearTimeout(timerRef.current); recorder.current?.stop(); return; }
    if (!consentRef.current) { setStatus(t('pocketCloner.consentRequired')); return; }
    if (startingRef.current) return;
    startingRef.current = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (unmountedRef.current || !consentRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      const parts = [];
      const current = new MediaRecorder(stream);
      recorder.current = current;
      current.ondataavailable = (event) => { if (event.data.size) parts.push(event.data); };
      current.onstop = async () => {
        clearTimeout(timerRef.current);
        stream.getTracks().forEach((track) => track.stop());
        if (unmountedRef.current) return;
        setRecording(false);
        if (!consentRef.current) return;
        await choose(new Blob(parts, { type: current.mimeType }));
      };
      current.start();
      setRecording(true);
      timerRef.current = setTimeout(() => { if (current.state === 'recording') current.stop(); }, 30000);
    } catch (error) {
      console.warn('Pocket voice recording failed:', error);
      if (!unmountedRef.current) setStatus(t(micErrorKey(error)));
    } finally {
      startingRef.current = false;
    }
  };

  const handleConsentChange = (checked) => {
    consentRef.current = checked;
    setConsent(checked);
    // Withdrawing consent mid-recording stops and discards the sample.
    if (!checked && recorder.current?.state === 'recording') {
      clearTimeout(timerRef.current);
      recorder.current.stop();
    }
  };

  const remove = async () => {
    await clearPocketVoice();
    setReady(false);
    setStatus(t('pocketCloner.removed'));
    onRemoved?.();
  };

  return (
    <div className="voice-cloner">
      {isEnglish && t('pocketCloner.englishWarning') && (
        <p role="note" className="voice-cloner-warning">{t('pocketCloner.englishWarning')}</p>
      )}
      <p>{t('pocketCloner.desc')}</p>
      <p>{t('pocketCloner.example')}</p>
      <label className="settings-check">
        <input
          type="checkbox"
          checked={consent}
          onChange={(event) => handleConsentChange(event.target.checked)}
          className="settings-checkbox"
        />
        <span>{t('pocketCloner.consentLabel')}</span>
      </label>
      <div className="voice-cloner-row">
        <button
          type="button"
          onClick={record}
          className={`settings-btn ${recording ? 'settings-btn-recording' : 'settings-btn-primary'}`}
          disabled={!consent && !recording}
        >
          {recording ? t('common.stop') : t('pocketCloner.recordSample')}
        </button>
        <label className="settings-btn settings-file-label">
          {t('pocketCloner.uploadAudio')}
          <input
            type="file"
            accept="audio/*"
            className="settings-file-input"
            disabled={!consent || recording}
            onChange={(event) => { choose(event.target.files?.[0]); event.target.value = ''; }}
          />
        </label>
        {ready && (
          <button type="button" onClick={remove} className="settings-btn settings-btn-danger">
            {t('pocketCloner.deleteSample')}
          </button>
        )}
      </div>
      {ready && <p className="voice-cloner-ready">{t('pocketCloner.sampleReady')}</p>}
      {status && <p role="status" className="settings-status">{status}</p>}
    </div>
  );
}
