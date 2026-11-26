// Node 20+, a built frontend, and an installed Playwright package.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const url = process.env.VOCALIS_TEST_URL || 'http://127.0.0.1:8000';
const key = 'vocalis_onboarding_v1';
// The first-run tour is intentionally short: only the essentials, 10 steps.
const EXPECTED_STEPS = ['welcome', 'listen', 'replies', 'quick', 'write', 'board-tiles', 'speak', 'planners', 'context', 'ready'];
const SHOT_DIR = process.env.VOCALIS_TOUR_SHOTS || '';

const VIEWPORTS = [
  [1920, 1080],
  [1440, 900],
  [768, 1024],
  [390, 844],
  [320, 568],
  [844, 390],
];

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  try {
    for (const [width, height] of VIEWPORTS) {
      if (process.env.VOCALIS_TEST_WIDTH && width !== Number(process.env.VOCALIS_TEST_WIDTH)) continue;
      const page = await browser.newPage({ viewport: { width, height } });
      const errors = [];
      const requests = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(() => {
        window.mediaRequests = 0;
        navigator.mediaDevices.getUserMedia = async () => {
          window.mediaRequests++;
          throw new Error('Test microphone');
        };
        window.speechSynthesis.speak = utterance => {
          window.spoken = utterance.text;
          utterance.onend?.();
        };
        window.speechSynthesis.cancel = () => {};
        sessionStorage.setItem('vocalis_draft', JSON.stringify([{ text: 'Mi borrador original' }]));
        localStorage.setItem('vocalis_show_transcript', 'false');
        // Language chosen and welcome video seen, so the guided tour opens first.
        if (!localStorage.getItem('vocalis_language_v1')) localStorage.setItem('vocalis_language_v1', 'es');
        if (!localStorage.getItem('vocalis_welcome_video_v1')) localStorage.setItem('vocalis_welcome_video_v1', JSON.stringify({ status: 'completed' }));
      });
      await page.route('**/api/**', route => {
        const reqUrl = route.request().url();
        requests.push(new URL(reqUrl).pathname);
        if (reqUrl.includes('/session')) {
          return route.fulfill({ json: { auth_required: false, authenticated: true } });
        }
        if (reqUrl.includes('/plan/generate')) {
          return route.fulfill({
            json: {
              stages: [
                { id: 'apertura', title: '1. Saludo y aviso', options: ['Hola, buenos días.'] },
                { id: 'nucleo', title: '2. Idea principal', options: ['Quería comentarte un síntoma.'] },
                { id: 'preguntas', title: '3. Preguntas previsibles', options: ['Empezó hace dos días.'] },
                { id: 'cierre', title: '4. Cierre', options: ['Muchas gracias por tu ayuda.'] },
              ],
            },
          });
        }
        return route.fulfill({ json: [] });
      });

      await page.goto(url);
      const tour = page.locator('.onboarding-dialog');
      await tour.waitFor();

      const seenSteps = [];

      for (let i = 0; i < EXPECTED_STEPS.length + 2; i++) {
        const id = await tour.getAttribute('data-step');
        seenSteps.push(id);
        assert.equal(id, EXPECTED_STEPS[i], `${width}x${height}: step ${i + 1} is ${EXPECTED_STEPS[i]}`);
        assert.equal(
          (await tour.locator('.onboarding-counter').textContent()).trim(),
          `Paso ${i + 1} de ${EXPECTED_STEPS.length}`
        );
        assert.ok(await tour.getByRole('button', { name: 'Salir del tutorial', exact: true }).isVisible(), `${width}x${height} ${id}: exit is visible`);
        await page.waitForFunction(
          () => Boolean(document.querySelector('[data-tour-active]')) && Boolean(document.querySelector('.onboarding-spotlight'))
        );
        await page.waitForTimeout(80);

        const geometry = await page.evaluate(() => {
          const node = document.querySelector('[data-tour-active]');
          const dialog = document.querySelector('.onboarding-dialog');
          const spot = document.querySelector('.onboarding-spotlight');
          const pathEl = document.querySelector('.onboarding-pointer-line, .onboarding-pointer path');
          const r = node.getBoundingClientRect();
          const c = dialog.getBoundingClientRect();
          const h = spot.getBoundingClientRect();

          let pointerRendered = false;
          let pointerEntersTarget = false;
          let arrowheadOverlapsTarget = false;
          let pointerEndpoints = null;

          if (pathEl && typeof pathEl.getTotalLength === 'function') {
            const totalLen = pathEl.getTotalLength();
            if (totalLen > 0) {
              pointerRendered = true;
              const startPt = pathEl.getPointAtLength(0);
              const endPt = pathEl.getPointAtLength(totalLen);
              pointerEndpoints = {
                startX: +startPt.x.toFixed(1),
                startY: +startPt.y.toFixed(1),
                endX: +endPt.x.toFixed(1),
                endY: +endPt.y.toFixed(1),
              };
              for (let s = 0; s <= 24; s++) {
                const pt = pathEl.getPointAtLength((totalLen * s) / 24);
                if (pt.x > r.left - 0.5 && pt.x < r.right + 0.5 && pt.y > r.top - 0.5 && pt.y < r.bottom + 0.5) {
                  pointerEntersTarget = true;
                  break;
                }
              }
              const markerBox = {
                left: endPt.x - 6,
                right: endPt.x + 6,
                top: endPt.y - 6,
                bottom: endPt.y + 6,
              };
              arrowheadOverlapsTarget =
                Math.min(markerBox.right, r.right) > Math.max(markerBox.left, r.left) &&
                Math.min(markerBox.bottom, r.bottom) > Math.max(markerBox.top, r.top);
            }
          }

          return {
            target: node.outerHTML.slice(0, 160),
            cardVisible: c.left >= 0 && c.right <= innerWidth + 1 && c.top >= 0 && c.bottom <= innerHeight + 1,
            targetVisible: r.bottom > 0 && r.top < innerHeight && r.width > 0 && r.height > 0,
            targetUsable: node.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)),
            overlaps: Math.min(c.right, r.right) > Math.max(c.left, r.left) && Math.min(c.bottom, r.bottom) > Math.max(c.top, r.top),
            anchored: Math.abs(h.left - Math.max(4, r.left - 6)) < 2,
            overflow: document.documentElement.scrollWidth > innerWidth,
            pointerRendered,
            pointerEntersTarget,
            arrowheadOverlapsTarget,
            pointerEndpoints,
            rect: { left: +r.left.toFixed(1), top: +r.top.toFixed(1), right: +r.right.toFixed(1), bottom: +r.bottom.toFixed(1) },
            card: { left: +c.left.toFixed(1), top: +c.top.toFixed(1), right: +c.right.toFixed(1), bottom: +c.bottom.toFixed(1) },
          };
        });

        assert.equal(geometry.cardVisible, true, `${width}x${height} ${id}: callout fits viewport ${JSON.stringify(geometry)}`);
        assert.equal(geometry.targetVisible, true, `${width}x${height} ${id}: actual UI control visible`);
        assert.equal(geometry.targetUsable, true, `${width}x${height} ${id}: real control is exposed ${JSON.stringify(geometry)}`);
        assert.equal(geometry.anchored, true, `${width}x${height} ${id}: highlight follows actual control`);
        assert.equal(geometry.overflow, false, `${width}x${height} ${id}: no horizontal overflow`);

        if (geometry.overlaps) {
          await page.screenshot({ path: `/tmp/tour-overlap-${width}x${height}-${id}.png` });
          assert.fail(`${width}x${height} ${id}: dialog card overlaps targetRect ${JSON.stringify(geometry)}`);
        }
        if (geometry.pointerRendered && (geometry.pointerEntersTarget || geometry.arrowheadOverlapsTarget)) {
          await page.screenshot({ path: `/tmp/tour-arrow-overlap-${width}x${height}-${id}.png` });
          assert.fail(`${width}x${height} ${id}: SVG pointer/arrowhead enters targetRect ${JSON.stringify(geometry)}`);
        }

        if (SHOT_DIR) {
          await page.screenshot({ path: `${SHOT_DIR}/${width}x${height}-${String(i + 1).padStart(2, '0')}-${id}.png` });
        }

        if (id === 'board-tiles') {
          await page.locator('[data-tour-active]').click();
          assert.ok((await page.locator('#message-draft').inputValue()).length > 0);
        }
        if (id === 'board-tiles' && width === 1440) {
          // Reloading mid-tour resumes at the same step.
          await page.reload();
          await tour.waitFor();
          assert.equal(await tour.getAttribute('data-step'), 'board-tiles');
        }
        if (process.env.AXE_PATH) {
          if (!(await page.evaluate(() => Boolean(window.axe)))) {
            await page.addScriptTag({ path: process.env.AXE_PATH });
          }
          const violations = await page.evaluate(async () =>
            (await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } })).violations.map(
              v => ({ id: v.id, targets: v.nodes.map(n => n.target) })
            )
          );
          assert.deepEqual(violations, [], `${width}x${height} ${id}: accessibility ${JSON.stringify(violations)}`);
        }
        assert.equal(await page.evaluate(() => window.mediaRequests), 0);
        assert.equal(await page.evaluate(() => localStorage.getItem('vocalis_history')), null);
        if (id === 'ready') break;
        await tour.getByRole('button', { name: 'Siguiente', exact: true }).click();
      }

      assert.equal(await tour.getAttribute('data-step'), 'ready');
      assert.deepEqual(seenSteps, EXPECTED_STEPS);
      assert.equal(
        requests.some(path => ['/api/suggest', '/api/transcribe', '/api/agent/light', '/api/agent/message', '/api/plan/generate', '/api/plan/continuations'].includes(path)),
        false
      );

      await tour.getByRole('button', { name: 'Terminar', exact: true }).click();
      await tour.waitFor({ state: 'detached' });
      assert.equal(await page.evaluate(storageKey => JSON.parse(localStorage.getItem(storageKey)).status, key), 'completed');

      await page.getByRole('button', { name: 'Tablero', exact: true }).click();
      await page.getByRole('heading', { name: 'Categorías', exact: true }).waitFor();
      assert.equal(await page.locator('#message-draft').inputValue(), 'Mi borrador original');
      assert.equal(await page.evaluate(() => localStorage.getItem('vocalis_show_transcript')), 'false');

      await page.locator('#header-settings-btn').click();
      await page.getByRole('tab', { name: /Ayuda/ }).click();
      await page.getByRole('button', { name: 'Repetir el tutorial' }).click();
      await tour.waitFor();
      assert.equal(await tour.getAttribute('data-step'), 'welcome');

      await page.getByRole('button', { name: 'Cerrar tutorial', exact: true }).focus();
      await page.keyboard.press('Shift+Tab');
      assert.equal(await page.evaluate(() => document.activeElement.textContent.trim()), 'Siguiente');
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Cerrar tutorial');

      if (width === 1440) {
        await tour.getByRole('button', { name: 'Siguiente', exact: true }).click();
        assert.equal(await tour.getAttribute('data-step'), 'listen');
        await tour.getByRole('button', { name: 'Saltar sección', exact: true }).click();
        assert.equal(await tour.getAttribute('data-section'), 'board');
        await tour.locator('.onboarding-section-pill', { hasText: 'Planes y ajustes' }).click();
        assert.equal(await tour.getAttribute('data-step'), 'planners');
        assert.equal(requests.includes('/api/plan/generate'), false);
      }

      await page.keyboard.press('Escape');
      await tour.waitFor({ state: 'detached' });
      assert.equal(await page.evaluate(storageKey => JSON.parse(localStorage.getItem(storageKey)).status, key), 'skipped');

      await page.reload();
      await page.locator('.aac-app').waitFor();
      assert.equal(await tour.count(), 0);
      assert.deepEqual(errors, []);
      console.log(`Anchored onboarding passed: ${width}×${height}`);
      await page.close();
    }

    const page = await browser.newPage();
    await page.addInitScript(() => {
      Storage.prototype.getItem = () => {
        throw new DOMException('Storage unavailable', 'SecurityError');
      };
      Storage.prototype.setItem = () => {
        throw new DOMException('Storage unavailable', 'SecurityError');
      };
    });
    await page.route('**/api/**', route => route.fulfill({ json: { auth_required: true, authenticated: false } }));
    await page.goto(url);
    // Without storage the first-run sequence is: language choice -> welcome video -> tour.
    await page.locator('.lang-startup-dialog button[data-lang="es"]').click();
    await page.locator('.welcome-video-dialog .welcome-video-btn-secondary').click();
    await page.locator('.onboarding-dialog').waitFor();
    await page.getByRole('button', { name: 'Cerrar tutorial', exact: true }).click();
    await page.locator('.onboarding-dialog').waitFor({ state: 'detached' });
    console.log('Unavailable storage fallback passed');
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
