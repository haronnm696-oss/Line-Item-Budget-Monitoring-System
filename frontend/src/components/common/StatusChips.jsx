/**
 * Status filter of a compact list: one chip per status present, each with
 * its count ("All 12 · Waiting for the check 3 · Paid 8"). The chosen chip
 * is maroon and pressed (aria-pressed). `chips` from lib/statusChips.js.
 */
export default function StatusChips({ chips, value, onChange, label = 'Filter by status' }) {
  return (
    <div className="sc-chips" role="group" aria-label={label}>
      {chips.map((chip) => {
        const on = chip.key === value;
        return (
          <button
            key={chip.key}
            type="button"
            className={`sc-chip${on ? ' is-on' : ''}`}
            aria-pressed={on}
            onClick={() => { if (!on) onChange(chip.key); }}
          >
            {chip.label} <span className="sc-count">{chip.count}</span>
          </button>
        );
      })}
    </div>
  );
}

/** What each status in the list means, said once above the table. */
export function StatusNotes({ notes }) {
  if (!notes.length) return null;
  return (
    <p className="sc-notes">
      <span className="sc-notes-icon" aria-hidden="true">ⓘ</span>
      {notes.map((note, index) => (
        <span key={note.label} className="sc-note">
          {index > 0 && <span aria-hidden="true"> · </span>}
          <b>{note.label}:</b> {note.text}
        </span>
      ))}
    </p>
  );
}
