const key = 'ordin.manual-case-sharing-review.v1';

export function manualCaseSharingReviewEnabled() {
  try {
    return window.localStorage.getItem(key) === 'true';
  } catch {
    return false;
  }
}

export function setManualCaseSharingReview(enabled: boolean) {
  try {
    if (enabled) window.localStorage.setItem(key, 'true');
    else window.localStorage.removeItem(key);
  } catch {
    // A blocked local store simply keeps the seamless default.
  }
}
