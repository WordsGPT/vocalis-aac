// Run with PLAYWRIGHT_MODULE pointing to an installed Playwright package.
// The app must be serving its latest build at VOCALIS_TEST_URL (default :8000).
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const speakerLabels = process.env.VOCALIS_TEST_SPEAKER_LABELS !== 'false';

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
        localStorage.setItem('vocalis_onboarding_v1', JSON.stringify({ status: 'completed' })); localStorage.setItem('vocalis_language_v1', 'es'); localStorage.setItem('vocalis_welcome_video_v1', JSON.stringify({ status: 'completed' }));
      localStorage.setItem('vocalis_settings', JSON.stringify({ ttsMode: 'browser', ttsMode_v2: 'browser', autoTriggerDelay: 300, responseGenerationMode_v2: 'auto' }));
      localStorage.removeItem('vocalis_history');
      window.testStreams = [];
      window.testVolume = 0;
      const getMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async options => {
        const stream = await getMedia(options);
        window.testStreams.push(stream);
        return stream;
      };
      AnalyserNode.prototype.getByteTimeDomainData = function (data) {
        data.fill(128 + window.testVolume);
      };
      window.speechSynthesis.speak = utterance => { window.testUtterance = utterance; };
      window.speechSynthesis.cancel = () => {};
    });
    let turn = 0;
    const transcriptions = [
      { text: 'Ayer salimos y entonces…', speaker: 'speaker_1', speaker_label: 'Persona 1' },
      { text: '¿Qué te apetece hacer?', speaker: 'speaker_2', speaker_label: 'Persona 2' },
      { text: 'Espera, todavía no he terminado.', speaker: 'speaker_1', speaker_label: 'Persona 1' },
      { text: '¿Quieres venir con nosotros?', speaker: 'speaker_2', speaker_label: 'Persona 2' },
    ];
    const requests = [];
    let delaySuggestions = false;
    const sessionIds = [];
    await page.route('**/api/transcribe', async route => {
      const body = route.request().postData();
      sessionIds.push(body.match(/name="session_id"\r\n\r\n([^\r]+)/)?.[1]);
      const item = transcriptions[Math.min(turn++, transcriptions.length - 1)];
      await route.fulfill({ json: { text: item.text, turns: [item], diarization: 'estimated' } });
    });
    await page.route('**/api/suggest', async route => {
      const request = route.request().postDataJSON();
      requests.push(request);
      const number = requests.length;
      if (delaySuggestions) await new Promise(resolve => setTimeout(resolve, 900));
      const wait = request.text.includes('entonces') || request.text.includes('terminado');
      await route.fulfill({ json: { should_suggest: !wait, reason: wait ? 'incomplete' : 'direct_question',
        suggestions: wait ? [] : [`Respuesta del turno ${number}.`], engine: 'groq-conversation' } }).catch(() => {});
    });
    await page.goto(process.env.VOCALIS_TEST_URL || 'http://127.0.0.1:8000');
    const active = () => page.waitForFunction(() => window.testStreams.some(s => s.getTracks().some(t => t.readyState === 'live')));
    const inactive = () => page.waitForFunction(() => window.testStreams.every(s => s.getTracks().every(t => t.readyState === 'ended')));
    const speak = async () => {
      await page.evaluate(() => { window.testVolume = 12; });
      await page.waitForTimeout(500);
      await page.evaluate(() => { window.testVolume = 0; });
    };
    const waitRequests = async count => {
      for (let i = 0; i < 100 && requests.length < count; i++) await page.waitForTimeout(50);
      assert.ok(requests.length >= count, `Expected ${count} requests, received ${requests.length}`);
    };
    // The microphone listens by default; tap Escuchar only if it is off.
    if (await page.locator('.aac-listen[aria-pressed="false"]').count()) await page.locator('.aac-listen').click();
    await active();
    if (!speakerLabels) {
      await page.getByText('Lo que se diga aparecerá aquí.', { exact: true }).waitFor();
      assert.equal(await page.getByText(/separada por voces/).count(), 0);
    }
    await speak();
    await waitRequests(1);
    await page.getByText('Siguiendo la conversación · esperando un momento para participar.').waitFor();
    assert.equal(await page.getByRole('button', { name: /Decir respuesta/ }).count(), 0);
    assert.equal(requests[0].automatic, true);
    await active();
    console.log('PASS incomplete turn waits and microphone remains active');

    delaySuggestions = true;
    await speak();
    await waitRequests(2);
    if (speakerLabels) {
      await page.locator('.aac-speaker-turns').getByText('Persona 2', { exact: true }).waitFor();
    } else {
      await page.locator('.aac-heard').filter({ hasText: '¿Qué te apetece hacer?' }).waitFor();
      assert.equal(await page.locator('.aac-speaker-turns').count(), 0);
      assert.equal(await page.getByText(/No se han podido distinguir|etiquetas de voz|Voz sin identificar/).count(), 0);
    }
    assert.equal(requests[1].history[0].speaker_label, 'Persona 1');
    assert.equal(requests[1].history[1].speaker_label, 'Persona 2');
    // Wait for replies to arrive before checking that a subsequent incomplete
    // turn preserves them. Earlier speech correctly cancels a pending request.
    await page.getByRole('button', { name: /Decir respuesta 1:/ }).waitFor();
    await speak();
    await waitRequests(3);
    await page.waitForTimeout(1100);
    assert.ok(await page.getByRole('button', { name: /Decir respuesta/ }).count() > 0);
    assert.equal(new Set(sessionIds).size, 1);
    assert.ok(sessionIds[0]);
    console.log('PASS speaker history persists and available responses remain while conversation continues');

    delaySuggestions = false;
    await speak();
    await waitRequests(4);
    await page.getByRole('button', { name: /Decir respuesta 1:/ }).click();
    await inactive();
    assert.equal(await page.getByRole('button', { name: 'Detener escucha', exact: true }).count(), 1);
    await page.evaluate(() => window.testUtterance.onend());
    await active();
    // Spoken replies stay available (follow-up, repeat, mis-tap recovery); the spoken one is marked.
    assert.ok(await page.getByRole('button', { name: /Decir respuesta/ }).count() > 0);
    assert.equal(await page.getByRole('button', { name: /Decir respuesta 1:.*\(Dicho\)$/ }).count(), 1);
    await page.getByText(/Ya has respondido\./).waitFor({ state: 'attached' });
    console.log('PASS playback pauses listening, keeps spent replies marked, then resumes');

    await speak();
    await waitRequests(5);
    await page.waitForFunction(() => !document.querySelector('.aac-replies.is-spent'), null, { timeout: 8000 });
    assert.equal(await page.getByRole('button', { name: /\(Dicho\)$/ }).count(), 0);
    console.log('PASS next partner turn replaces the spent replies immediately');

    await page.getByRole('button', { name: 'Detener escucha', exact: true }).click();
    await inactive();
    await page.waitForTimeout(800);
    await inactive();
    assert.equal(await page.getByRole('button', { name: 'Escuchar', exact: true }).count(), 1);
    if (!speakerLabels) {
      await page.getByRole('button', { name: 'Historial', exact: true }).click();
      assert.equal(await page.getByText(/Persona [12]|Voz sin identificar/).count(), 0);
      assert.ok(await page.getByText(/Conversación ·/).count() > 0);
      await page.getByRole('button', { name: 'Ajustes y voz' }).click();
      await page.getByText('Transcribe la conversación y propone respuestas en las pausas. Sigue escuchando hasta que lo detengas.', { exact: true }).waitFor();
      assert.equal(await page.getByText(/Distingue voces|sin distinguir voces|servidor local/).count(), 0);
      console.log('PASS hosted transcript, history and settings contain no speaker-estimation UI');
    }
    assert.deepEqual(errors, []);
    console.log('PASS manual stop remains stopped; no browser errors');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
