import { useEffect, useRef, useState } from 'react';
import { revealField, revealFirstError, summaryTitle } from '../lib/formErrors';

/** The box itself; role="alert" only until its text first changes, so fixing a field is not announced again. */
function SummaryBox({ lines, message }) {
  const title = summaryTitle(lines);
  const text = [title, message, ...lines.map((line) => line.label)].join('|');
  const [firstText] = useState(text);
  const [changed, setChanged] = useState(false);
  if (!changed && text !== firstText) setChanged(true);

  const links = lines.filter((line) => line.id);
  return (
    <div className="error-summary" role={changed ? undefined : 'alert'}>
      {title && <p className="error-summary-title">{title}</p>}
      {links.length > 0 && (
        <ul>
          {links.map((line) => (
            <li key={line.id}>
              <button type="button" className="error-summary-link" onClick={() => revealField(document.getElementById(line.id))}>{line.label}</button>
            </li>
          ))}
        </ul>
      )}
      {message && <p>{message}</p>}
      {lines.filter((line) => !line.id).map((line) => <p key={line.label}>{line.label}</p>)}
    </div>
  );
}

/**
 * What is wrong after a submit, right above the form's buttons: one link per
 * field, and errors that belong to no field as plain lines.
 *
 *   errors   lines from errorList(); shown only after a submit
 *   message  general error of a failed save
 *   attempt  number of submits so far (0: not submitted yet)
 *   busy     the save is running
 *
 * After a submit with errors, and after a save the server refused, it moves
 * to the first wrong field. It never moves the focus at any other time.
 */
export default function ErrorSummary({ errors = [], message = '', attempt = 0, busy = false }) {
  const ref = useRef(null);
  const seen = useRef({ attempt, busy });
  const lines = attempt > 0 ? errors : [];
  const shown = !busy && (lines.length > 0 || Boolean(message));

  useEffect(() => {
    const before = seen.current;
    seen.current = { attempt, busy };
    const submitted = attempt !== before.attempt;
    const refused = before.busy && !busy;
    if (!shown || !(submitted || refused)) return;
    const found = revealFirstError(ref.current.closest('form, [role="dialog"]'));
    if (!found) ref.current.scrollIntoView({ block: 'nearest' });
  }, [attempt, busy, shown]);

  return (
    <div ref={ref} className="error-summary-slot">
      {shown && <SummaryBox key={attempt} lines={lines} message={message} />}
    </div>
  );
}
