import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  getClientId,
  getOfflineSuggestions,
  fetchPlanContinuations,
  ttsTimeoutMs,
} from '../src/services/api.js';
import { estimateSpeechMs } from '../src/hooks/useTTS.js';

test('getClientId falls back to an in-memory id when localStorage throws', () => {
  const original = globalThis.localStorage;
  globalThis.localStorage = {
    getItem() { throw new Error('SecurityError'); },
    setItem() { throw new Error('QuotaExceededError'); },
  };
  try {
    const first = getClientId();
    assert.ok(first && typeof first === 'string');
    assert.equal(getClientId(), first, 'id stays stable for the session');
  } finally {
    globalThis.localStorage = original;
  }
});

test('TTS timeouts and playback watchdog estimates are bounded and scale with text', () => {
  assert.ok(ttsTimeoutMs('hola') >= 20000);
  assert.ok(ttsTimeoutMs('x'.repeat(5000)) <= 60000);
  assert.ok(ttsTimeoutMs('x'.repeat(400)) > ttsTimeoutMs('x'));
  assert.ok(estimateSpeechMs('Hola', 1) >= 3000);
  assert.ok(estimateSpeechMs('x'.repeat(300), 0.5) > estimateSpeechMs('x'.repeat(300), 1));
});

test('offline fallbacks are flagged so the UI can say they are not AI suggestions', async () => {
  assert.equal(getOfflineSuggestions(3, 'masculine', 'reply', 'es-ES').offline, true);
  assert.equal(getOfflineSuggestions(3, 'masculine', 'speak', 'en-US').offline, true);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('offline'); };
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    const es = await fetchPlanContinuations({ recipient: 'medico', pictograms: ['Dolor'], language: 'es-ES' });
    assert.equal(es.offline, true);
    assert.ok(!es.suggestions.some(text => /relacionada con Dolor/.test(text)));
    assert.ok(es.suggestions.some(text => text.includes('dolor')), 'pictogram label is lowercased inside the sentence');
    const en = await fetchPlanContinuations({ recipient: 'medico', pictograms: ['Pain'], language: 'en-US' });
    assert.equal(en.offline, true);
    assert.ok(!en.suggestions.some(text => /related to Pain/.test(text)));
  } finally {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
  }
});

test('pauseForPlayback keeps queued partner segments and history orders late turns by capture time', () => {
  const sttSrc = fs.readFileSync(path.resolve('src/hooks/useSpeechRecognition.js'), 'utf8');
  const pause = sttSrc.slice(sttSrc.indexOf('const pauseForPlayback'), sttSrc.indexOf('useEffect(', sttSrc.indexOf('const pauseForPlayback')));
  assert.doesNotMatch(pause, /invalidate\(\)/, 'must not abort queued transcriptions');
  assert.doesNotMatch(pause, /dispose\(true\)/, 'must not discard the in-progress recording');
  assert.match(pause, /suppressUpToSeqRef\.current = segmentSeqRef\.current/);
  assert.match(sttSrc, /capturedAt: segment\.capturedAt/);

  const appSrc = fs.readFileSync(path.resolve('src/App.jsx'), 'utf8');
  assert.match(appSrc, /metadata\?\.capturedAt/);
  assert.match(appSrc, /historyRef\.current\[insertAt - 1\]\?\.sender === 'user'/);
});

test('mic listens by default and an explicit stop is respected for the session', () => {
  const sttSrc = fs.readFileSync(path.resolve('src/hooks/useSpeechRecognition.js'), 'utf8');
  assert.match(sttSrc, /let sessionListenIntent = true;/);
  assert.match(sttSrc, /useState\(\(\) => Boolean\(autoListen\) && sessionListenIntent\)/);
  assert.match(sttSrc, /if \(!sessionListenIntent\) return undefined;/);
  assert.match(sttSrc, /stopListening\(\{ explicit: true \}\)/);
  // AudioContext.resume() must not gate MediaRecorder start.
  assert.doesNotMatch(sttSrc, /await current\.context\.resume\(\)/);
});
