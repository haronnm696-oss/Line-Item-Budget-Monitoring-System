import { useEffect, useState } from 'react';
import { scheduleColdStartHint } from '../../lib/appLoadingStage';
import '../../styles/app-loading.css';

/**
 * Small line under an auth form's submit button. Appears when `pending`
 * (the form's existing submitting state) has lasted 3 s, hides as soon as
 * the request finishes. UI only: it never touches the submit itself.
 */
export default function ColdStartHint({ pending }) {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    if (!pending) return undefined;
    const cancel = scheduleColdStartHint(() => setShown(true));
    return () => {
      cancel();
      setShown(false);
    };
  }, [pending]);

  const visible = pending && shown;

  // The live region stays mounted so screen readers announce the change.
  return (
    <div role="status" aria-live="polite" className="cold-start-hint">
      {visible && (
        <>
          <span className="cold-start-hint__arc" aria-hidden="true" />
          <span>Starting the server… the first request can take up to a minute.</span>
        </>
      )}
    </div>
  );
}
