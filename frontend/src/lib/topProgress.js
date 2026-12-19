// Timing of the top progress bar (components/TopProgress.jsx).

/** Work that ends sooner than this shows no bar at all. */
export const SHOW_AFTER_MS = 150;
/** How long the full bar stays (fading) after the work ends. */
export const DONE_FOR_MS = 400;

/**
 * What the bar does when the count of pending work changes:
 * 'wait' (work started, bar not shown yet: start the delay), 'running'
 * (shown, keep going), 'done' (shown, work ended: fill and fade) or
 * 'idle' (never shown: cancel the delay).
 */
export function progressPhase({ pending, visible }) {
  if (pending > 0) return visible ? 'running' : 'wait';
  return visible ? 'done' : 'idle';
}
