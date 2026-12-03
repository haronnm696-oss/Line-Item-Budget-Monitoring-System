/*
 * Showing what is wrong after a submit, the same way in every form: the red
 * fields, the summary above the buttons (components/ErrorSummary.jsx) and the
 * move to the first wrong field. Display only: nothing here decides what is
 * valid or words a message.
 */

/**
 * The lines of the summary, in the form's own field order.
 * fields: [[key, id, label], …]; errors: { key: message }.
 * Keys that share a control (same id) give one line. A key the form has no
 * field for becomes a line without a link, with its message.
 */
export function errorList(fields, errors = {}) {
  const lines = [];
  const known = new Set();
  for (const [key, id, label] of fields) {
    known.add(key);
    if (errors[key] && !lines.some((line) => line.id === id)) lines.push({ id, label });
  }
  for (const [key, message] of Object.entries(errors)) {
    if (message && !known.has(key) && !lines.some((line) => line.label === message)) lines.push({ id: null, label: message });
  }
  return lines;
}

/** errorList rows for controls whose id is the prefix plus the key: [[key, label], …]. */
export function fieldRows(prefix, rows) {
  return rows.map(([key, label]) => [key, `${prefix}${key}`, label]);
}

/** "3 fields need attention:" (only lines that point to a field are counted). */
export function summaryTitle(lines) {
  const count = lines.filter((line) => line.id).length;
  if (count === 0) return '';
  return count === 1 ? '1 field needs attention:' : `${count} fields need attention:`;
}

/** The general message of a failed save, or '' when a field already shows the same text. */
export function generalMessage(message, errors = {}) {
  return message && !Object.values(errors).includes(message) ? message : '';
}

/** { key: true } for every value that is no longer what was sent. */
export function editedSince(sent, values) {
  return Object.fromEntries(Object.keys(sent).filter((key) => !Object.is(sent[key], values[key])).map((key) => [key, true]));
}

/** aria-invalid and aria-describedby for a control whose error text has the id `{id}-error`. */
export function invalidProps(id, error, hintId) {
  return { 'aria-invalid': Boolean(error) || undefined, 'aria-describedby': error ? `${id}-error` : hintId };
}

/** The first wrong control that can take the focus (they come in page order), or null. */
export function pickFirstInvalid(controls) {
  return Array.from(controls).find((control) => !control.disabled) ?? null;
}

/** Centres a control on the screen, then focuses it. */
export function revealField(control) {
  if (!control) return;
  const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  // A file input is visually hidden: its drop zone is what must be seen.
  const seen = control.closest('.file-drop') ?? control;
  seen.scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' });
  control.focus({ preventScroll: true });
}

/** Moves to the first wrong field of a form or dialog; false when there is none. */
export function revealFirstError(container) {
  const first = pickFirstInvalid(container?.querySelectorAll('[aria-invalid="true"]') ?? []);
  revealField(first);
  return Boolean(first);
}
