import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  advanceWordStream,
  createAdaptiveVad,
  isHallucinatedSpeech,
  reconcileLiveAndFinalResult,
  stripHallucinatedSpeech,
} from '../src/hooks/useSpeechRecognition.js';
import {
  buildAudioCacheKey,
  ensurePlayableAudioBlob,
  pcmToWav,
  stripWavHeaderIfPresent,
} from '../src/hooks/useTTS.js';

test('Speech recognition preserves real "Gracias" / "Muchas gracias" and filters silence/subtitle hallucinations', () => {
  for (const phrase of [
    'Gracias',
    'Muchas gracias',
    'Sí, gracias',
    'Vale, gracias, hasta luego',
    'Gracias.',
  ]) {
    assert.equal(isHallucinatedSpeech(phrase), false, `Must preserve real spoken: ${phrase}`);
    assert.equal(stripHallucinatedSpeech(phrase), phrase, `Must not strip real spoken: ${phrase}`);
    assert.equal(
      stripHallucinatedSpeech(phrase, { noSpeechProb: 0.05, avgLogprob: -0.2 }),
      phrase,
      `Must preserve confident acoustic speech: ${phrase}`,
    );
  }

  // Silence-confirmed Whisper hallucinations are dropped
  assert.equal(stripHallucinatedSpeech('Gracias.', { noSpeechProb: 0.48, avgLogprob: -0.88 }), '');
  assert.equal(stripHallucinatedSpeech('Muchas gracias.', { silenceConfirmed: true }), '');

  // Classic subtitle boilerplate is always dropped
  assert.equal(stripHallucinatedSpeech('Subtítulos realizados por la comunidad de Amara.org'), '');
  assert.equal(stripHallucinatedSpeech('Gracias por ver el vídeo, suscríbete'), '');
  assert.equal(stripHallucinatedSpeech('Gracias por escuchar', { silenceConfirmed: true }), '');
  assert.equal(stripHallucinatedSpeech('¿Quieres agua?, gracias.'), '¿Quieres agua?');

  // Real medical/personal sentences with 'gracias por escucharme' or two-sentence polite thanks are preserved
  for (const naturalPhrase of [
    'Hola doctora, gracias por escucharme hoy, me duele bastante la cabeza.',
    'Bueno familia, gracias por su atención.',
    '¿Me puedes traer un vaso de agua? Muchas gracias.',
  ]) {
    assert.equal(
      stripHallucinatedSpeech(naturalPhrase, { noSpeechProb: 0.03, avgLogprob: -0.18 }),
      naturalPhrase,
    );
  }

  // Adaptive VAD calibrates to steady café noise (level ~22) so pauses still trigger cleanly
  const vad = createAdaptiveVad();
  let state;
  for (let i = 0; i < 20; i += 1) {
    state = vad.update(21 + (i % 3), false);
  }
  assert.equal(state.isVoice, false, 'Steady -24dBFS café noise must not lock VAD active');
  assert.ok(state.voiceThreshold >= 35, `Expected raised voice threshold, got ${state.voiceThreshold}`);
  const speechState = vad.update(64, false);
  assert.equal(speechState.isVoice, true, 'Foreground speech above café noise must trigger voice');
  const pauseState = vad.update(22, true);
  assert.equal(pauseState.isVoice, false, 'Returning to café floor during pause must register non-voice');

  // Immediate speech onset after 1-2 silent startup frames ([0, 0, 34 x 12]) must NEVER lock speech as noise floor
  const onsetVad = createAdaptiveVad();
  assert.equal(onsetVad.update(0, false).isVoice, false);
  assert.equal(onsetVad.update(0, false).isVoice, false);
  for (let i = 0; i < 12; i += 1) {
    const step = onsetVad.update(34, i > 0);
    assert.equal(step.isVoice, true, `Immediate speech frame ${i + 1} must remain detected as voice`);
    assert.ok(step.voiceThreshold < 20, `Voice threshold must not jump to speech level (got ${step.voiceThreshold})`);
  }

  // Verify simulateSpeech bypasses hallucination stripping in useSpeechRecognition.js
  const hookSrc = fs.readFileSync(path.resolve('src/hooks/useSpeechRecognition.js'), 'utf8');
  assert.match(hookSrc, /simulateSpeech:\s*text\s*=>\s*deliver\(\{\s*text\s*\},\s*\{\s*automatic:\s*false,\s*manual:\s*true\s*\}\)/);
  assert.match(hookSrc, /const isManual = Boolean\(metadata\.manual \|\| metadata\.automatic === false\)/);
});

test('TTS cache keys align across prewarmPhrases, preparePhrases, and speak (prepared: true/false) for qwen-clone', () => {
  const keyStreaming = buildAudioCacheKey({
    clientId: 'client-1',
    voiceRevision: 'rev-1',
    ttsMode: 'edge-tts',
    text: 'Sí, me parece bien.',
    edgeVoiceId: 'qwen-clone',
    speechRate: 1,
    speechPitch: 1,
    grammaticalForm: 'feminine',
  });
  const keyPrepared = buildAudioCacheKey({
    clientId: 'client-1',
    voiceRevision: 'rev-1',
    ttsMode: 'edge-tts',
    text: 'Sí, me parece bien.',
    edgeVoiceId: 'qwen-clone',
    speechRate: 1,
    speechPitch: 1,
    grammaticalForm: 'feminine',
  });
  assert.equal(keyStreaming, keyPrepared);

  const ttsSrc = fs.readFileSync(path.resolve('src/hooks/useTTS.js'), 'utf8');
  // Neither prewarmPhrases nor speak should diverge on qwenEngine in audioKey
  assert.doesNotMatch(ttsSrc, /audioKey\(text,\s*qwenEngine\)/);
});

test('TTS RIFF WAV vs raw PCM handling avoids double WAV headers and wraps headerless PCM cleanly', async () => {
  const rawPcm = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const wavBlob = pcmToWav([rawPcm], 24000);
  assert.equal(wavBlob.size, 44 + rawPcm.byteLength);

  // Passing an already-complete RIFF WAV (e.g. gemini-3.8-flash-tts) must NOT prepend a second 44-byte WAV header
  const preservedWav = await ensurePlayableAudioBlob(wavBlob, 24000);
  assert.equal(preservedWav.size, 44 + rawPcm.byteLength);
  const wavBytes = new Uint8Array(await preservedWav.arrayBuffer());
  assert.equal(String.fromCharCode(...wavBytes.slice(0, 4)), 'RIFF');
  assert.notEqual(String.fromCharCode(...wavBytes.slice(44, 48)), 'RIFF');

  // Passing raw PCM (audio/L16;codec=pcm;rate=24000) wraps it in a valid 44-byte RIFF WAV header
  const pcmBlob = new Blob([rawPcm], { type: 'audio/L16;codec=pcm;rate=24000' });
  const wrappedBlob = await ensurePlayableAudioBlob(pcmBlob, 24000);
  assert.equal(wrappedBlob.size, 44 + rawPcm.byteLength);
  const wrappedBytes = new Uint8Array(await wrappedBlob.arrayBuffer());
  assert.equal(String.fromCharCode(...wrappedBytes.slice(0, 4)), 'RIFF');

  // Streamed WAV responses unwrap cleanly to raw PCM frames + sampleRate
  const unwrapped = stripWavHeaderIfPresent(wrappedBytes, 16000);
  assert.equal(unwrapped.stripped, true);
  assert.equal(unwrapped.sampleRate, 24000);
  assert.deepEqual([...unwrapped.pcm], [...rawPcm]);
});

test('CommunicationBoard and App include chronological script order, WCAG speak label, single generate group, and planner tour sync', () => {
  const boardSrc = fs.readFileSync(path.resolve('src/components/CommunicationBoard.jsx'), 'utf8');
  const appSrc = fs.readFileSync(path.resolve('src/App.jsx'), 'utf8');

  // Chronological append in handleAddPlannedPhrase
  assert.match(boardSrc, /const updated = \[\.\.\.prev,\s*phrase\];/);
  assert.doesNotMatch(boardSrc, /const updated = \[phrase,\s*\.\.\.prev\];/);

  // Accessible aria-label on .aac-speak
  assert.match(boardSrc, /className=\{'aac-speak '[\s\S]{0,120}aria-label=\{tts\.isSpeaking \? t\('common\.stop'\) : t\('common\.speak'\)\}/);

  // Duplicate empty-state generate row removed
  assert.doesNotMatch(boardSrc, /aac-empty-generate-row/);

  // Tour sync keeps mock suggestions across all conversation view steps and maps visual-planner / guided-planner
  assert.match(appSrc, /view === 'conversation' \? \[t\('app\.onboarding\.sampleReply1'\)/);
  assert.match(appSrc, /visual-planner/);
  assert.match(appSrc, /guided-planner/);
  assert.match(appSrc, /nextView = 'planner-visual'/);
  assert.match(appSrc, /nextView = 'planner-guided'/);
});

test('Live word-by-word streaming pacer and visual components advance words smoothly', () => {
  let visible = [];
  visible = advanceWordStream(visible, 'Hola buenos días cómo estás');
  assert.deepEqual(visible, ['Hola']);
  visible = advanceWordStream(visible, 'Hola buenos días cómo estás');
  assert.deepEqual(visible, ['Hola', 'buenos']);
  visible = advanceWordStream(visible, 'Hola, buenos días, ¿cómo estás?');
  assert.deepEqual(visible, ['Hola,', 'buenos', 'días,']);

  const boardSrc = fs.readFileSync(path.resolve('src/components/CommunicationBoard.jsx'), 'utf8');
  const uiMsgSrc = fs.readFileSync(path.resolve('src/i18n/uiMessages.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.resolve('src/components/communication.css'), 'utf8');
  const apiSrc = fs.readFileSync(path.resolve('src/services/api.js'), 'utf8');
  assert.match(boardSrc, /LiveStreamingCaption/);
  assert.match(boardSrc, /StaggeredTurnWords/);
  assert.match(uiMsgSrc, /En directo · palabra a palabra/);
  assert.match(cssSrc, /\.aac-stream-word/);
  assert.match(cssSrc, /\.aac-word\.is-settling/);
  assert.match(apiSrc, /\/transcribe-live/);
});

test('reconcileLiveAndFinalResult guarantees live-viewed sentences commit to conversation history', () => {
  // 1. Empty final STT falls back cleanly to the live-streamed sentence
  const rescuedEmpty = reconcileLiveAndFinalResult(
    { text: '', turns: [], diarization: 'unavailable' },
    '¿Quieres que salgamos a dar una vuelta?',
  );
  assert.equal(rescuedEmpty.text, '¿Quieres que salgamos a dar una vuelta?');
  assert.equal(rescuedEmpty.turns.length, 1);
  assert.equal(rescuedEmpty.turns[0].text, '¿Quieres que salgamos a dar una vuelta?');
  assert.equal(rescuedEmpty.recoveredFromLive, true);

  // 2. Multi-sentence live view where final STT dropped the leading sentence restores it without losing speaker label
  const rescuedLeading = reconcileLiveAndFinalResult(
    {
      text: '¿Te apetece tomar un caldo caliente?',
      turns: [{ text: '¿Te apetece tomar un caldo caliente?', speaker: 'speaker_1', speaker_label: 'Persona 1' }],
      diarization: 'estimated',
    },
    'Hoy hace muchísimo frío en la calle. ¿Te apetece tomar un caldo caliente?',
  );
  assert.equal(
    rescuedLeading.text,
    'Hoy hace muchísimo frío en la calle. ¿Te apetece tomar un caldo caliente?',
  );
  assert.equal(rescuedLeading.turns[0].speaker_label, 'Persona 1');
  assert.equal(
    rescuedLeading.turns[0].text,
    'Hoy hace muchísimo frío en la calle. ¿Te apetece tomar un caldo caliente?',
  );

  // 3. Normal case where final STT refines punctuation/casing keeps final STT untouched without duplication
  const normalFinal = {
    text: '¡Hola, buenos días! ¿Cómo te encuentras hoy?',
    turns: [{ text: '¡Hola, buenos días! ¿Cómo te encuentras hoy?', speaker: 'speaker_1', speaker_label: 'Persona 1' }],
    diarization: 'estimated',
  };
  const untouched = reconcileLiveAndFinalResult(normalFinal, 'Hola buenos dias como te encuentras hoy');
  assert.equal(untouched, normalFinal);

  // 4. Hook & App wire up flush-on-pause and background-tab-safe setInterval metering
  const sttSrc = fs.readFileSync(path.resolve('src/hooks/useSpeechRecognition.js'), 'utf8');
  const appSrc = fs.readFileSync(path.resolve('src/App.jsx'), 'utf8');
  assert.match(sttSrc, /setInterval\(meter,\s*50\)/);
  assert.match(sttSrc, /flushedLive:\s*true/);
  assert.match(appSrc, /if\s*\(metadata\.suppressSuggestions\)\s*\{\s*return;\s*\}/);
});
