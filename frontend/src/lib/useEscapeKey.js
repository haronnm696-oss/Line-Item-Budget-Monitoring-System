import { useEffect, useRef } from 'react';
import { escapeAction, escapeStack } from './escapeStack.js';

/**
 * Escape runs `onEscape` (the dialog's Cancel / Back) while this dialog is
 * the top one on the shared stack (lib/escapeStack.js). It listens on the
 * window in the capture phase and stops the event, so the form, panel or
 * page under the dialog (their own Escape handlers) never sees it. While
 * `busy` (saving) Escape does nothing.
 */
export function useEscapeKey(onEscape, busy = false) {
  const latest = useRef({ onEscape, busy });
  useEffect(() => { latest.current = { onEscape, busy }; });

  useEffect(() => {
    const token = {};
    escapeStack.push(token);
    function onKeyDown(event) {
      const action = escapeAction(event.key, { top: escapeStack.isTop(token), busy: latest.current.busy });
      if (action === 'ignore') return;
      event.preventDefault();
      event.stopPropagation();
      if (action === 'close') latest.current.onEscape();
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      escapeStack.remove(token);
    };
  }, []);
}
