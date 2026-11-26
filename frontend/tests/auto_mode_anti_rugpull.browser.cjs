// Run with PLAYWRIGHT_MODULE pointing to an installed Playwright package.
// The app must be serving its latest build at VOCALIS_TEST_URL (default :8000).
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({
    headless: true,
    args: [
      '--no-sandbox',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });

  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 840 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));

    await page.addInitScript(() => {
      localStorage.setItem('vocalis_welcome_video_v1', JSON.stringify({ status: 'completed' }));
      localStorage.setItem('vocalis_onboarding_v1', JSON.stringify({ status: 'completed' })); localStorage.setItem('vocalis_language_v1', 'es');
      localStorage.setItem('vocalis_settings', JSON.stringify({
        ttsMode: 'browser',
        ttsMode_v2: 'browser',
        autoTriggerDelay: 300,
        responseGenerationMode: 'auto',
        responseGenerationMode_v2: 'auto',
      }));
      localStorage.removeItem('vocalis_history');

      window.testStreams = [];
      window.testVolume = 0;
      window.spokenUtterances = [];
      const getMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async options => {
        const stream = await getMedia(options);
        window.testStreams.push(stream);
        return stream;
      };
      AnalyserNode.prototype.getByteTimeDomainData = function (data) {
        data.fill(128 + window.testVolume);
      };
      window.speechSynthesis.speak = utterance => {
        window.spokenUtterances.push(utterance.text);
        window.testUtterance = utterance;
      };
      window.speechSynthesis.cancel = () => {};
    });

    let transcribeTurn = 0;
    const transcripts = [
      '¿Quieres tomar un café?',
      '¿O prefieres té verde?',
      '¿Salimos a dar un paseo ahora?',
      '¿Comemos pasta hoy?',
      '¿Vamos al cine esta noche?',
    ];

    let suggestDelayMs = 0;
    let suggestCount = 0;
    const suggestPayloads = [
      {
        should_suggest: true,
        reason: 'direct_question',
        direct_yes: 'Sí, quiero café.',
        direct_no: 'No, ahora no me apetece café.',
        suggestions: ['Sí, un café solo por favor.', 'Mejor agua fresca.', 'Ahora mismo no, gracias.'],
        engine: 'test-auto',
      },
      {
        should_suggest: true,
        reason: 'direct_question',
        direct_yes: 'Sí, prefiero té verde.',
        direct_no: 'No, prefiero café.',
        suggestions: ['Sí, el té verde suena genial.', 'Prefiero quedarme con el café.', 'Me da igual cualquiera de los dos.'],
        engine: 'test-auto',
      },
      {
        should_suggest: true,
        reason: 'direct_question',
        direct_yes: 'Sí, vamos a pasear.',
        direct_no: 'No, prefiero descansar.',
        suggestions: ['¡Sí, me apetece mucho pasear!', 'Un paseo corto estaría bien.', 'Prefiero quedarme en casa hoy.'],
        engine: 'test-auto',
      },
      {
        should_suggest: true,
        reason: 'direct_question',
        direct_yes: 'Sí, me encanta la pasta.',
        direct_no: 'No, prefiero otra cosa.',
        suggestions: ['Sí, pasta con tomate.', 'Prefiero ensalada hoy.', 'Lo que tú prefieras.'],
        engine: 'test-auto',
      },
      {
        should_suggest: true,
        reason: 'direct_question',
        direct_yes: 'Sí, vamos al cine.',
        direct_no: 'No, mejor vemos algo en casa.',
        suggestions: ['¡Genial, qué película ponen?', 'Mejor vemos una serie en casa.', 'Hoy estoy algo cansado.'],
        engine: 'test-auto',
      },
    ];

    await page.route('**/api/transcribe', async route => {
      const text = transcripts[Math.min(transcribeTurn++, transcripts.length - 1)];
      await route.fulfill({
        json: {
          text,
          turns: [{ text, speaker: 'speaker_1', speaker_label: 'Persona 1' }],
          diarization: 'estimated',
        },
      });
    });

    await page.route('**/api/suggest', async route => {
      const payload = suggestPayloads[Math.min(suggestCount++, suggestPayloads.length - 1)];
      if (suggestDelayMs > 0) {
        await new Promise(resolve => setTimeout(resolve, suggestDelayMs));
      }
      await route.fulfill({ json: payload }).catch(() => {});
    });

    const speakPartnerTurn = async () => {
      await page.evaluate(() => { window.testVolume = 14; });
      await page.waitForTimeout(450);
      await page.evaluate(() => { window.testVolume = 0; });
    };

    const waitForSuggestCount = async (target) => {
      for (let i = 0; i < 120 && suggestCount < target; i++) {
        await page.waitForTimeout(50);
      }
      assert.ok(suggestCount >= target, `Expected suggestCount >= ${target}, got ${suggestCount}`);
    };

    await page.goto(process.env.VOCALIS_TEST_URL || 'http://127.0.0.1:8000');
    // Listening starts by default; tap only if it is off.
    if (await page.locator('.aac-listen[aria-pressed="false"]').count()) await page.locator('.aac-listen').click();
    await page.waitForFunction(() => window.testStreams.some(s => s.getTracks().some(t => t.readyState === 'live')));

    // 1. First turn: empty grid -> shows immediately
    await speakPartnerTurn();
    await waitForSuggestCount(1);
    const firstCard = page.locator('.aac-reply-speak').first();
    await firstCard.waitFor();
    assert.ok((await firstCard.innerText()).includes('Sí, un café solo por favor.'));
    const rectBefore = await firstCard.boundingBox();
    assert.ok(rectBefore && rectBefore.y > 0, 'First reply card should be visible');

    // 2. Hover over Card 1 + slow Turn 2 -> ZERO layout shift + NO forced 4s rug pull!
    await firstCard.hover();
    suggestDelayMs = 600;
    await speakPartnerTurn();
    await waitForSuggestCount(2);
    // Mid-flight check: no .aac-loading above replies and Y position unchanged!
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.aac-loading').count(), 0, 'Background auto refresh must not inject .aac-loading above replies');
    const rectDuring = await firstCard.boundingBox();
    assert.equal(Math.round(rectDuring.y), Math.round(rectBefore.y), 'Reply cards must not shift vertically during background auto refresh');

    // Wait for slow Turn 2 response to finish + 4.2s (longer than old 4s forced timer!)
    await page.locator('#conversation-apply-pending').waitFor({ timeout: 5000 });
    assert.ok((await firstCard.innerText()).includes('Sí, un café solo por favor.'), 'Hovered replies must NOT be overwritten');
    await page.waitForTimeout(4200);
    assert.ok((await firstCard.innerText()).includes('Sí, un café solo por favor.'), 'Replies must NEVER be force-swapped after 4s while user is hovering!');
    console.log('PASS zero CLS + hover lock holds indefinitely (no 4s forced rug pull)');

    // 3. Click "Nuevas respuestas" -> applies Turn 2 immediately and enables "Anteriores" undo
    await page.locator('#conversation-apply-pending').click();
    assert.ok((await firstCard.innerText()).includes('Sí, el té verde suena genial.'));
    await page.locator('#conversation-undo-replies').waitFor();

    // Click "Anteriores" -> restores Turn 1 immediately and stages Turn 2 back into pending
    await page.locator('#conversation-undo-replies').click();
    assert.ok((await firstCard.innerText()).includes('Sí, un café solo por favor.'));
    await page.locator('#conversation-apply-pending').waitFor();
    console.log('PASS one-tap staged apply + one-tap Anteriores undo recovery');

    // 4. Hover quick Sí button -> Turn 3 must NOT overwrite directYes while hovered
    suggestDelayMs = 0;
    const quickYes = page.locator('#conversation-quick-yes');
    await quickYes.hover();
    const yesLabelBefore = await quickYes.getAttribute('aria-label');
    await speakPartnerTurn();
    await waitForSuggestCount(3);
    await page.waitForTimeout(400);
    assert.equal(await quickYes.getAttribute('aria-label'), yesLabelBefore, 'Quick Sí button must not be rug-pulled while hovered');
    console.log('PASS quick Sí/No actions protected against hover rug-pull');

    // 5. Move cursor away & wait for reading grace -> Turn 3 auto-commits cleanly,
    // and immediate click within 450ms is absorbed by the accidental-tap guard!
    await page.mouse.move(10, 10);
    await page.waitForFunction(
      () => document.querySelector('.aac-reply-speak')?.textContent?.includes('¡Sí, me apetece mucho pasear!'),
      null,
      { timeout: 8000 }
    );
    // Immediately click Card 1 right after auto-commit (within 450ms guard window!)
    await firstCard.click();
    const spokenAfterFirstTap = await page.evaluate(() => window.spokenUtterances.length);
    assert.equal(spokenAfterFirstTap, 0, 'Accidental click within 450ms of automatic swap must be absorbed');
    await page.getByText('Respuestas recién actualizadas · toca de nuevo para hablar.').waitFor();

    // Second deliberate click speaks immediately!
    await firstCard.click();
    const spokenAfterSecondTap = await page.evaluate(() => window.spokenUtterances);
    assert.deepEqual(spokenAfterSecondTap, ['¡Sí, me apetece mucho pasear!']);
    await page.evaluate(() => window.testUtterance?.onend?.());
    await page.waitForFunction(() => window.testStreams.some(s => s.getTracks().some(t => t.readyState === 'live')));
    console.log('PASS idle auto-commit + 450ms accidental-tap guard + deliberate second tap');

    // 6. Switching Auto OFF clears pending update and prevents surprise swaps
    await speakPartnerTurn();
    await waitForSuggestCount(4);
    await firstCard.waitFor();
    await firstCard.hover();
    await speakPartnerTurn();
    await waitForSuggestCount(5);
    await page.locator('#conversation-apply-pending').waitFor({ timeout: 5000 });
    // Toggle Auto OFF
    await page.locator('.aac-auto-toggle-btn').click();
    assert.equal(await page.locator('#conversation-apply-pending').count(), 0, 'Turning Auto OFF must clear staged auto-update');
    await page.mouse.move(10, 10);
    await page.waitForTimeout(500);
    assert.ok((await firstCard.innerText()).includes('Sí, pasta con tomate.'), 'Replies must remain stable after turning Auto OFF');
    console.log('PASS turning Auto OFF clears pending update without surprise swap');

    assert.deepEqual(errors, [], `Unexpected browser errors: ${errors.join('; ')}`);
    console.log('ALL ANTI-RUG-PULL BROWSER TESTS PASSED!');
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
