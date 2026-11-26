import React, { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { cloneVoiceFromAudio } from '../services/api';
import { useI18n } from '../i18n';

// oxlint-disable-next-line react/only-export-components
export async function toWav(file, maxDurationError = 'Cada grabación debe durar menos de 30 segundos.') {
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(await file.arrayBuffer());
    const duration = decoded.duration;
    if (duration > 30) {
      const tooLong = new Error(maxDurationError);
      tooLong.translated = true;
      throw tooLong;
    }
    const sampleRate = 24000;
    const frames = Math.round(duration * sampleRate);
    const offline = new OfflineAudioContext(1, frames, sampleRate);
    const mono = offline.createBuffer(1, decoded.length, decoded.sampleRate);
    const target = mono.getChannelData(0);
    for (let channel = 0; channel < decoded.numberOfChannels; channel += 1) {
      const input = decoded.getChannelData(channel);
      for (let i = 0; i < input.length; i += 1) target[i] += input[i] / decoded.numberOfChannels;
    }
    const source = offline.createBufferSource();
    source.buffer = mono;
    source.connect(offline.destination);
    source.start();
    const pcm = (await offline.startRendering()).getChannelData(0);
    const buffer = new ArrayBuffer(44 + pcm.length * 2);
    const view = new DataView(buffer);
    const label = (offset, text) => { for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i)); };
    label(0, 'RIFF'); view.setUint32(4, 36 + pcm.length * 2, true); label(8, 'WAVE');
    label(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
    view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true);
    view.setUint16(34, 16, true); label(36, 'data'); view.setUint32(40, pcm.length * 2, true);
    pcm.forEach((value, i) => view.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(value * 32767))), true));
    return { wav: new Blob([buffer], { type: 'audio/wav' }), duration };
  } finally { await context.close(); }
}

// Maps getUserMedia/MediaRecorder failures to existing translated microphone messages.
// oxlint-disable-next-line react/only-export-components
export function micErrorKey(error) {
  if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') return 'stt.error.micDenied';
  if (error?.name === 'NotFoundError') return 'stt.error.micNotFound';
  if (error?.name === 'NotReadableError') return 'stt.error.micBusy';
  return 'stt.error.micGeneric';
}

// t() returns the key itself when a translation is missing; fall back to an existing key.
// oxlint-disable-next-line react/only-export-components
export function translateOr(t, key, fallbackKey, params) {
  const value = t(key, params);
  return value === key ? t(fallbackKey, params) : value;
}

export function VoiceCloner({ onCloned, authenticated = true, authRequired = false, isQwen = true }) {
  const { t } = useI18n();
  const [files, setFiles] = useState({ reference: null, consent: null });
  const [active, setActive] = useState(null);
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);
  const recorder = useRef(null);
  const stream = useRef(null);
  // Guards the async getUserMedia window so a double tap cannot open two streams.
  const startingRef = useRef(false);
  const timerRef = useRef(null);
  const unmountedRef = useRef(false);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      clearTimeout(timerRef.current);
      if (recorder.current?.state === 'recording') recorder.current.stop();
      stream.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  const choose = async (kind, file) => {
    if (!file || unmountedRef.current) return;
    try {
      const converted = await toWav(file, t('voiceCloner.maxDurationError'));
      if (unmountedRef.current) return;
      setFiles((previous) => ({ ...previous, [kind]: converted }));
      setStatus(t('voiceCloner.recordingReady'));
    } catch (error) {
      console.warn('Voice sample could not be processed:', error);
      if (!unmountedRef.current) {
        setStatus(error?.translated ? error.message : translateOr(t, 'voiceCloner.decodeError', 'pocketCloner.saveError'));
      }
    }
  };

  const record = async (kind) => {
    if (active) { clearTimeout(timerRef.current); recorder.current?.stop(); return; }
    if (startingRef.current) return;
    startingRef.current = true;
    try {
      const media = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (unmountedRef.current) {
        media.getTracks().forEach((track) => track.stop());
        return;
      }
      stream.current = media;
      const parts = [];
      const current = new MediaRecorder(media);
      recorder.current = current;
      current.ondataavailable = (event) => { if (event.data.size) parts.push(event.data); };
      current.onstop = async () => {
        clearTimeout(timerRef.current);
        media.getTracks().forEach((track) => track.stop());
        if (unmountedRef.current) return;
        setActive(null);
        await choose(kind, new Blob(parts, { type: current.mimeType }));
      };
      current.start();
      setActive(kind);
      timerRef.current = setTimeout(() => { if (current.state === 'recording') current.stop(); }, 30000);
    } catch (error) {
      console.warn('Voice sample recording failed:', error);
      if (!unmountedRef.current) setStatus(t(micErrorKey(error)));
    } finally {
      startingRef.current = false;
    }
  };

  const create = async () => {
    if (!files.reference) return;
    if (isQwen) {
      if (files.reference.duration < 6 || files.reference.duration > 30) {
        setStatus(t('voiceCloner.qwenDurationError'));
        return;
      }
    } else {
      if (!files.consent) return;
      if (files.reference.duration < 10 || files.reference.duration > 30 || files.consent.duration < 2) {
        setStatus(t('voiceCloner.geminiDurationError'));
        return;
      }
    }
    setSaving(true);
    setStatus(t('voiceCloner.creatingStatus'));
    try {
      const result = await cloneVoiceFromAudio(files.reference.wav, files.consent?.wav);
      onCloned?.(result.voice_id || 'qwen-clone');
      setStatus(isQwen
        ? t('voiceCloner.qwenSuccess')
        : t('voiceCloner.geminiSuccess', { voiceId: result.voice_id }));
    } catch (error) {
      console.warn('Voice cloning failed:', error);
      setStatus(translateOr(t, 'voiceCloner.cloneError', 'pocketCloner.saveError'));
    } finally {
      setSaving(false);
    }
  };

  const fileButton = (kind) => (
    <label className="settings-btn settings-file-label">
      {t('voiceCloner.uploadAudio')}
      <input
        type="file"
        accept="audio/*"
        className="settings-file-input"
        disabled={saving || !!active}
        onChange={(event) => { choose(kind, event.target.files?.[0]); event.target.value = ''; }}
      />
    </label>
  );

  if (!isQwen && authRequired && !authenticated) {
    return (
      <div className="voice-cloner">
        <p>{t('voiceCloner.loginRequired')}</p>
      </div>
    );
  }

  if (isQwen) {
    return (
      <div className="voice-cloner">
        <p>{t('voiceCloner.qwenDesc')}</p>
        <div className="voice-cloner-row">
          <button
            type="button"
            disabled={saving || (active && active !== 'reference')}
            onClick={() => record('reference')}
            className={`settings-btn ${active === 'reference' ? 'settings-btn-recording' : 'settings-btn-primary'}`}
          >
            {active === 'reference' ? t('voiceCloner.stopRecording') : t('voiceCloner.recordSample')}
          </button>
          {fileButton('reference')}
          {files.reference && (
            <span className="voice-cloner-ready">
              <Check aria-hidden="true" />
              <span>{t('voiceCloner.sampleReady', { seconds: Math.round(files.reference.duration) })}</span>
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={create}
          disabled={saving || !!active || !files.reference}
          className="settings-btn settings-btn-primary settings-btn-block"
        >
          {saving ? t('voiceCloner.savingGpu') : t('voiceCloner.createQwenBtn')}
        </button>
        {status && <p role="status" className="settings-status">{status}</p>}
      </div>
    );
  }

  return (
    <div className="voice-cloner">
      <p className="voice-cloner-title">{t('voiceCloner.geminiTitle')}</p>
      <p>{t('voiceCloner.geminiDesc')}</p>
      {[
        ['reference', t('voiceCloner.geminiRefLabel')],
        ['consent', t('voiceCloner.geminiConsentLabel', { consent: t('voiceCloner.consentPhrase') })],
      ].map(([kind, label]) => (
        <div key={kind} className="voice-cloner-step-block">
          <p className="voice-cloner-step">{label}</p>
          <div className="voice-cloner-row">
            <button
              type="button"
              disabled={saving || (active && active !== kind)}
              onClick={() => record(kind)}
              className={`settings-btn ${active === kind ? 'settings-btn-recording' : 'settings-btn-primary'}`}
            >
              {active === kind ? t('common.stop') : t('voiceCloner.record')}
            </button>
            {fileButton(kind)}
            {files[kind] && (
              <span className="voice-cloner-ready">
                <Check aria-hidden="true" />
                <span>{t('voiceCloner.readySeconds', { seconds: Math.round(files[kind].duration) })}</span>
              </span>
            )}
          </div>
        </div>
      ))}
      <button
        type="button"
        onClick={create}
        disabled={saving || !!active || !files.reference || !files.consent}
        className="settings-btn settings-btn-primary settings-btn-block"
      >
        {saving ? t('voiceCloner.creating') : t('voiceCloner.createGeminiBtn')}
      </button>
      {status && <p role="status" className="settings-status">{status}</p>}
    </div>
  );
}
