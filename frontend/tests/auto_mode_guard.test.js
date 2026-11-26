import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CURSOR_STILLNESS_MS,
  POST_AUTO_SWAP_GUARD_MS,
  READING_GRACE_MS,
  TOUCH_IDLE_GRACE_MS,
  areSuggestionSetsEqual,
  evaluateAutoUpdatePolicy,
  shouldAbsorbAccidentalTap,
} from '../src/utils/autoModeGuard.js';

test('evaluateAutoUpdatePolicy applies manual requests and empty-grid updates immediately', () => {
  const manualDecision = evaluateAutoUpdatePolicy({
    automatic: false,
    hasVisibleSuggestions: true,
    isHoveringReplies: true,
    isCursorMoving: true,
    isPointerDown: true,
    isFocusInReplies: true,
    now: 1000,
    suggestionsShownAt: 900,
  });
  assert.deepEqual(manualDecision, { action: 'apply_now', isReplacement: false });

  const emptyGridDecision = evaluateAutoUpdatePolicy({
    automatic: true,
    hasVisibleSuggestions: false,
    isHoveringReplies: true,
    isCursorMoving: true,
    now: 1000,
    suggestionsShownAt: 0,
  });
  assert.deepEqual(emptyGridDecision, { action: 'apply_now', isReplacement: false });
});

test('evaluateAutoUpdatePolicy holds indefinitely on hard interaction locks without forced timeout', () => {
  const base = {
    automatic: true,
    hasVisibleSuggestions: true,
    now: 20000,
    suggestionsShownAt: 1000,
    lastTouchAt: 0,
  };

  for (const [field, expectedReason] of [
    ['isPointerDown', 'pointer_down'],
    ['isHoveringReplies', 'hovering_replies'],
    ['isFocusInReplies', 'focus_in_replies'],
    ['isUserBusy', 'user_busy'],
    ['hasActiveTopic', 'active_topic'],
    ['isCursorMoving', 'cursor_moving'],
  ]) {
    const decision = evaluateAutoUpdatePolicy({ ...base, [field]: true });
    assert.equal(decision.action, 'defer', `Expected defer when ${field}=true`);
    assert.equal(decision.reason, expectedReason);
    assert.equal(decision.retryAfterMs, null, `Hard lock ${field} must not force a timed swap`);
  }
});

test('evaluateAutoUpdatePolicy enforces reading grace and touch idle grace before auto-replacing', () => {
  const readingDeferred = evaluateAutoUpdatePolicy({
    automatic: true,
    hasVisibleSuggestions: true,
    now: 2000,
    suggestionsShownAt: 1000,
  });
  assert.equal(readingDeferred.action, 'defer');
  assert.equal(readingDeferred.reason, 'reading_grace');
  assert.equal(readingDeferred.retryAfterMs, READING_GRACE_MS - 1000);

  const touchDeferred = evaluateAutoUpdatePolicy({
    automatic: true,
    hasVisibleSuggestions: true,
    now: 10000,
    suggestionsShownAt: 1000,
    lastTouchAt: 8000,
  });
  assert.equal(touchDeferred.action, 'defer');
  assert.equal(touchDeferred.reason, 'touch_grace');
  assert.equal(touchDeferred.retryAfterMs, TOUCH_IDLE_GRACE_MS - 2000);

  const ready = evaluateAutoUpdatePolicy({
    automatic: true,
    hasVisibleSuggestions: true,
    now: 20000,
    suggestionsShownAt: 1000,
    lastTouchAt: 8000,
  });
  assert.deepEqual(ready, { action: 'apply_now', isReplacement: true });
});

test('shouldAbsorbAccidentalTap blocks accidental taps right after auto-swap and allows deliberate taps', () => {
  assert.equal(shouldAbsorbAccidentalTap({ now: 1200, lastAutoSwapAt: 1000 }), true);
  assert.equal(shouldAbsorbAccidentalTap({ now: 1000 + POST_AUTO_SWAP_GUARD_MS - 1, lastAutoSwapAt: 1000 }), true);
  assert.equal(shouldAbsorbAccidentalTap({ now: 1000 + POST_AUTO_SWAP_GUARD_MS, lastAutoSwapAt: 1000 }), false);
  assert.equal(shouldAbsorbAccidentalTap({ now: 1200, lastAutoSwapAt: 0 }), false);
  assert.ok(CURSOR_STILLNESS_MS >= 1200);
});

test('areSuggestionSetsEqual avoids churn on identical payloads and detects directYes/directNo changes', () => {
  assert.equal(areSuggestionSetsEqual(['Hola.', 'Bien.'], [' Hola. ', 'Bien.'], 'Sí', 'Sí', 'No', 'No'), true);
  assert.equal(areSuggestionSetsEqual(['Hola.'], ['Adiós.'], 'Sí', 'Sí', 'No', 'No'), false);
  assert.equal(areSuggestionSetsEqual(['Hola.'], ['Hola.'], 'Sí, quiero café.', 'Sí, vamos.', 'No', 'No'), false);
});

test('App.jsx and CommunicationBoard.jsx wire anti-rug-pull staging, undo, and zero-CLS controls', () => {
  const appSrc = fs.readFileSync(path.resolve('src/App.jsx'), 'utf-8');
  const boardSrc = fs.readFileSync(path.resolve('src/components/CommunicationBoard.jsx'), 'utf-8');
  const cssSrc = fs.readFileSync(path.resolve('src/components/communication.css'), 'utf-8');

  // Must NOT have the old forced 4-second rug-pull timeout
  assert.doesNotMatch(appSrc, /maxDeferTimerRef/);
  // Must track pointer down, focus inside replies, user busy state, and manual request priority
  assert.ok(appSrc.includes('isPointerDownRef'));
  assert.ok(appSrc.includes('isFocusInRepliesRef'));
  assert.ok(appSrc.includes('isUserBusyRef'));
  assert.ok(appSrc.includes('isManualRequestInFlightRef'));
  assert.ok(appSrc.includes('shouldAbsorbAccidentalTap'));
  assert.ok(appSrc.includes('handleApplyPendingSuggestions'));
  assert.ok(appSrc.includes('handleRestorePreviousSuggestions'));

  // CommunicationBoard must expose pending update & undo buttons, protect quick Sí/No, and prevent CLS
  assert.ok(boardSrc.includes('id="conversation-apply-pending"'));
  assert.ok(boardSrc.includes('id="conversation-undo-replies"'));
  assert.ok(boardSrc.includes('loading && !suggestions.length'));
  assert.ok(boardSrc.includes('fromAutoProtectedSurface: true'));
  assert.ok(cssSrc.includes('.aac-pending-replies-btn'));
  assert.ok(cssSrc.includes('.aac-undo-replies-btn'));
  assert.ok(cssSrc.includes('.aac-replies.is-just-updated'));
});
