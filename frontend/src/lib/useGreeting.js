import { useEffect, useState } from 'react';
import { greetingText, msUntilNextGreeting } from './greeting';

/**
 * The greeting for the signed-in user in Manila time. It re-renders at the
 * next 12:00 / 18:00 / 00:00 boundary, and when the tab becomes visible
 * again (timers can stall while a laptop sleeps). Used by the top bar
 * (Program Leader) and above the project header on each Overview.
 */
export function useGreeting(name) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setTimeout(() => setNow(new Date()), msUntilNextGreeting(now) + 1000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') setNow(new Date());
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [now]);

  return greetingText(name, now);
}
