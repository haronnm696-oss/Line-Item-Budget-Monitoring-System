import { useEffect, useState } from 'react';
import { activity } from '../lib/loadingActivity';
import { progressPhase, SHOW_AFTER_MS, DONE_FOR_MS } from '../lib/topProgress';

/**
 * A thin bar across the top of the window while a page's code or its data
 * loads (lib/loadingActivity.js). It appears only after a short wait, so a
 * quick load (cached data, a preloaded page) shows nothing, then fills and
 * fades when the work ends. Decorative: the skeletons carry the status.
 */
export default function TopProgress() {
  const [phase, setPhase] = useState('idle');

  useEffect(() => {
    let visible = false;
    let showTimer = null;
    let doneTimer = null;

    const onChange = (pending) => {
      const next = progressPhase({ pending, visible });
      if (next === 'wait') {
        window.clearTimeout(doneTimer);
        if (!showTimer) {
          showTimer = window.setTimeout(() => {
            showTimer = null;
            visible = true;
            setPhase('running');
          }, SHOW_AFTER_MS);
        }
      } else if (next === 'running') {
        window.clearTimeout(doneTimer);
        setPhase('running');
      } else if (next === 'done') {
        window.clearTimeout(doneTimer);
        setPhase('done');
        doneTimer = window.setTimeout(() => { visible = false; setPhase('idle'); }, DONE_FOR_MS);
      } else {
        window.clearTimeout(showTimer);
        showTimer = null;
      }
    };

    const unsubscribe = activity.subscribe(onChange);
    onChange(activity.pending());
    return () => {
      unsubscribe();
      window.clearTimeout(showTimer);
      window.clearTimeout(doneTimer);
    };
  }, []);

  if (phase === 'idle') return null;
  return <div className={`top-progress is-${phase}`} aria-hidden="true"><span /></div>;
}
