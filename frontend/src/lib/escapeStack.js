/*
 * Escape for stacked dialogs (useEscapeKey): only the dialog on top hears
 * Escape, so Escape on a confirmation closes the confirmation and not the
 * form or panel under it. Kept free of React so node:test can check it.
 */

/** A stack of open dialogs, innermost last. A token is any object. */
export function createEscapeStack() {
  const tokens = [];
  return {
    push(token) { tokens.push(token); },
    remove(token) {
      const index = tokens.indexOf(token);
      if (index >= 0) tokens.splice(index, 1);
    },
    isTop(token) { return tokens.length > 0 && tokens[tokens.length - 1] === token; },
    get size() { return tokens.length; },
  };
}

/**
 * What one dialog does with a keydown:
 *   'ignore'  not Escape, or another dialog is on top;
 *   'swallow' Escape while saving: nothing closes (not the dialog under it either);
 *   'close'   Escape: the dialog's Cancel / Back.
 */
export function escapeAction(key, { top, busy = false }) {
  if (key !== 'Escape' || !top) return 'ignore';
  return busy ? 'swallow' : 'close';
}

/** The one stack the app's confirmation and check dialogs share. */
export const escapeStack = createEscapeStack();
