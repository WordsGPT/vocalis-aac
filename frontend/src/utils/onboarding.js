export const STORAGE_KEY = 'vocalis_onboarding_v1';
export const WELCOME_VIDEO_STORAGE_KEY = 'vocalis_welcome_video_v1';

export function shouldShowWelcomeVideo() {
  try {
    return !['completed', 'skipped'].includes(
      JSON.parse(localStorage.getItem(WELCOME_VIDEO_STORAGE_KEY))?.status
    );
  } catch {
    return true;
  }
}

export function markWelcomeVideoSeen(status = 'completed') {
  try {
    localStorage.setItem(
      WELCOME_VIDEO_STORAGE_KEY,
      JSON.stringify({ status, seenAt: Date.now() })
    );
  } catch {
    /* Storage may be unavailable in private browsing modes. */
  }
}

export function shouldShowOnboarding() {
  try {
    return !['completed', 'skipped'].includes(
      JSON.parse(localStorage.getItem(STORAGE_KEY))?.status
    );
  } catch {
    return true;
  }
}

export function markOnboardingSkippedIfUnseen() {
  try {
    const existing = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (['completed', 'skipped'].includes(existing?.status)) return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ status: 'skipped', step: 0 }));
  } catch {
    /* Ignore storage errors. */
  }
}
