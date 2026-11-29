// Stages of the full-screen loading view (components/AppLoading.jsx).
// 'brand'  : first moments, just the logo.
// 'waking' : after 3 s, explain the server is starting (Render cold start).
// 'slow'   : after 90 s, stop the spinner and offer "Try again".
// Lazy-route fallbacks pass serverStages: false and stay on 'brand'.

export const WAKING_AFTER_MS = 3000;
export const SLOW_AFTER_MS = 90000;

/** The stage to show after `elapsedMs` of loading. */
export function loadingStage(elapsedMs, { serverStages = true } = {}) {
  if (!serverStages) return 'brand';
  if (elapsedMs >= SLOW_AFTER_MS) return 'slow';
  if (elapsedMs >= WAKING_AFTER_MS) return 'waking';
  return 'brand';
}

/**
 * Calls onStage('waking') at 3 s and onStage('slow') at 90 s.
 * Returns a cancel function (call it on unmount).
 */
export function scheduleLoadingStages(onStage, { serverStages = true } = {}) {
  if (!serverStages) return () => {};
  const timers = [
    setTimeout(() => onStage('waking'), WAKING_AFTER_MS),
    setTimeout(() => onStage('slow'), SLOW_AFTER_MS),
  ];
  return () => timers.forEach(clearTimeout);
}

/**
 * Auth-form cold-start hint (components/auth/ColdStartHint.jsx): calls
 * onShow() once when a pending submit reaches the 'waking' stage (3 s).
 * Server stage only; the 90-second 'slow' stage is ignored here.
 * Returns a cancel function.
 */
export function scheduleColdStartHint(onShow) {
  return scheduleLoadingStages((stage) => {
    if (stage === 'waking') onShow();
  });
}
