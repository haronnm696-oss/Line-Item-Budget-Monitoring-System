/**
 * One save at a time. A busy state set with React state only takes effect
 * on the next render, so two fast Enter presses (or Enter then a click)
 * could both send; this guard is synchronous. `start()` is false while a
 * save is running; `finish()` allows the next one.
 */
export function createSubmitGuard() {
  let running = false;
  return {
    start() {
      if (running) return false;
      running = true;
      return true;
    },
    finish() {
      running = false;
    },
    get running() {
      return running;
    },
  };
}
