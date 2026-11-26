/**
 * Anti-rug-pull policy for Vocalis AAC Auto Mode.
 *
 * Ensures that automatic suggestion updates NEVER unexpectedly shift, overwrite,
 * or cause accidental taps while the user is reading, hovering, moving the
 * cursor, focusing with keyboard/switch, pressing, editing, or using touch.
 */

export const CURSOR_STILLNESS_MS = 1500;
export const READING_GRACE_MS = 3500;
export const TOUCH_IDLE_GRACE_MS = 6000;
export const POST_AUTO_SWAP_GUARD_MS = 450;

/**
 * Decide whether an incoming suggestion update can be applied immediately
 * or must be staged in pendingUpdate until the user is safely idle.
 *
 * @param {object} state
 * @returns {{ action: 'apply_now' | 'defer', isReplacement?: boolean, reason?: string, retryAfterMs?: number | null }}
 */
export function evaluateAutoUpdatePolicy({
  automatic = true,
  hasVisibleSuggestions = false,
  isCursorMoving = false,
  isHoveringReplies = false,
  isPointerDown = false,
  isFocusInReplies = false,
  isUserBusy = false,
  hasActiveTopic = false,
  now = Date.now(),
  suggestionsShownAt = 0,
  lastTouchAt = 0,
} = {}) {
  // Manual requests (Generate button, topic click, speak-mode toggle, context save)
  // always apply immediately — the user explicitly asked for them.
  if (!automatic) {
    return { action: 'apply_now', isReplacement: false };
  }

  // When no replies are currently visible, there is nothing to rug-pull.
  if (!hasVisibleSuggestions) {
    return { action: 'apply_now', isReplacement: false };
  }

  // Hard interaction locks: hold indefinitely (NO forced timeout!) until user finishes.
  if (isPointerDown) {
    return { action: 'defer', reason: 'pointer_down', retryAfterMs: null };
  }
  if (isHoveringReplies) {
    return { action: 'defer', reason: 'hovering_replies', retryAfterMs: null };
  }
  if (isFocusInReplies) {
    return { action: 'defer', reason: 'focus_in_replies', retryAfterMs: null };
  }
  if (isUserBusy) {
    return { action: 'defer', reason: 'user_busy', retryAfterMs: null };
  }
  if (hasActiveTopic) {
    return { action: 'defer', reason: 'active_topic', retryAfterMs: null };
  }
  if (isCursorMoving) {
    return { action: 'defer', reason: 'cursor_moving', retryAfterMs: null };
  }

  // Timed reading grace period: never flash-replace replies right after showing them.
  if (suggestionsShownAt > 0) {
    const elapsedSinceShown = Math.max(0, now - suggestionsShownAt);
    if (elapsedSinceShown < READING_GRACE_MS) {
      return {
        action: 'defer',
        reason: 'reading_grace',
        retryAfterMs: READING_GRACE_MS - elapsedSinceShown,
      };
    }
  }

  // Touch / tablet grace period: touchscreens have no hover signal, so hold longer
  // after recent touch activity while still letting the user tap "Nuevas respuestas".
  if (lastTouchAt > 0) {
    const elapsedSinceTouch = Math.max(0, now - lastTouchAt);
    if (elapsedSinceTouch < TOUCH_IDLE_GRACE_MS) {
      return {
        action: 'defer',
        reason: 'touch_grace',
        retryAfterMs: TOUCH_IDLE_GRACE_MS - elapsedSinceTouch,
      };
    }
  }

  return { action: 'apply_now', isReplacement: true };
}

/**
 * Click-time misclick guard: absorbs an accidental tap/hotkey that lands
 * within POST_AUTO_SWAP_GUARD_MS of an automatic suggestion replacement.
 *
 * @param {object} params
 * @returns {boolean}
 */
export function shouldAbsorbAccidentalTap({
  now = Date.now(),
  lastAutoSwapAt = 0,
  guardMs = POST_AUTO_SWAP_GUARD_MS,
} = {}) {
  if (!lastAutoSwapAt || lastAutoSwapAt <= 0) return false;
  const elapsed = now - lastAutoSwapAt;
  return elapsed >= 0 && elapsed < guardMs;
}

/**
 * Check if two suggestion sets are effectively identical so we don't trigger
 * unnecessary visual churn or misclick guards on identical payloads.
 */
export function areSuggestionSetsEqual(prev = [], next = [], prevYes = 'Sí', nextYes = 'Sí', prevNo = 'No', nextNo = 'No') {
  if (prevYes !== nextYes || prevNo !== nextNo) return false;
  if (!Array.isArray(prev) || !Array.isArray(next)) return false;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    if (String(prev[i] || '').trim() !== String(next[i] || '').trim()) {
      return false;
    }
  }
  return true;
}
