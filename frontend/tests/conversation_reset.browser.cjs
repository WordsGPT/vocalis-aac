const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));

    await page.addInitScript(() => {
      localStorage.setItem('vocalis_onboarding_v1', JSON.stringify({ status: 'completed' })); localStorage.setItem('vocalis_language_v1', 'es'); localStorage.setItem('vocalis_welcome_video_v1', JSON.stringify({ status: 'completed' }));
      localStorage.setItem('vocalis_settings', JSON.stringify({ ttsMode: 'browser' }));
      localStorage.setItem('vocalis_history', JSON.stringify([
        { sender: 'partner', speaker: 'speaker_1', speaker_label: 'Persona 1', time: '10:15', text: '¿Qué tal la mañana en el jardín?' },
        { sender: 'user', time: '10:16', text: 'Estuvo muy tranquila, gracias.' },
      ]));
      window.speechSynthesis.speak = utterance => utterance.onend?.();
      window.speechSynthesis.cancel = () => {};
    });

    await page.route('**/api/**', route => route.fulfill({
      json: route.request().url().includes('/session') ? { auth_required: false } : []
    }));

    await page.goto(process.env.VOCALIS_TEST_URL || 'http://127.0.0.1:8000');

    // 1. Verify active conversation has 2 messages in the sidebar
    const sidebar = page.locator('#conversation-messages');
    assert.equal(await sidebar.locator('.aac-chat-message').count(), 2, 'Initial active conversation should have 2 messages');

    // 2a. Dismissing confirmation prevents accidental conversation wipe
    page.once('dialog', dialog => dialog.dismiss());
    await page.locator('#conversation-reset').click();
    assert.equal(await sidebar.locator('.aac-chat-message').count(), 2, 'Dismissing confirmation must preserve active messages');

    // 2b. Accepting confirmation archives and resets #conversation-reset ("Nueva conversación")
    page.once('dialog', dialog => dialog.accept());
    await page.locator('#conversation-reset').click();

    // Active conversation should now be empty
    assert.equal(await sidebar.locator('.aac-chat-message').count(), 0, 'Active conversation should be cleared after confirmed reset');

    // Previous conversation should be saved in localStorage and visible in the sidebar drawer
    const savedInStorage = await page.evaluate(() => JSON.parse(localStorage.getItem('vocalis_saved_conversations') || '[]'));
    assert.equal(savedInStorage.length, 1, 'Previous conversation must be saved in vocalis_saved_conversations');
    assert.equal(savedInStorage[0].messages.length, 2, 'Saved conversation must preserve its 2 messages');
    assert.ok(savedInStorage[0].title.includes('¿Qué tal la mañana en el jardín?'), 'Saved conversation title should reflect first message');

    assert.equal(await sidebar.locator('.aac-chat-saved-item').count(), 1, 'Sidebar should list 1 saved conversation');

    // 3. Switch to Historial tab and check #saved-conversations-panel
    await page.locator('#tab-history').click();
    const savedPanel = page.locator('#saved-conversations-panel');
    assert.equal(await savedPanel.isVisible(), true, 'Saved conversations panel should be visible in Historial view');
    assert.equal(await savedPanel.locator('.aac-saved-conversation-card').count(), 1, 'Should render 1 saved conversation card');
    assert.match(await savedPanel.locator('.aac-storage-badge').textContent(), /1 conversación · \d+ mensajes/, 'Should summarise saved conversations in plain words');

    // 4. Revisit the saved conversation by clicking "Retomar conversación"
    await savedPanel.locator('.aac-saved-conv-load').click();

    // Should navigate back to conversation view and restore the 2 messages
    assert.equal(await sidebar.locator('.aac-chat-message').count(), 2, 'Revisiting saved conversation should restore its 2 messages');

    // 5. Go back to Historial and delete the saved conversation from storage
    await page.locator('#tab-history').click();
    // Per-item delete now asks for confirmation (consistent with "Borrar todas").
    page.once('dialog', dialog => dialog.accept());
    await savedPanel.locator('.aac-saved-conv-delete').click();
    assert.equal(await savedPanel.locator('.aac-saved-conversation-card').count(), 0, 'Saved conversation card should be removed after deletion');

    const savedAfterDelete = await page.evaluate(() => JSON.parse(localStorage.getItem('vocalis_saved_conversations') || '[]'));
    assert.equal(savedAfterDelete.length, 0, 'vocalis_saved_conversations should be empty after deletion');

    assert.deepEqual(errors, []);
    console.log('PASS 1440x900: new conversation archives previous conversation, allows revisiting it, and manages storage');
  } finally {
    await browser.close();
  }
})();
