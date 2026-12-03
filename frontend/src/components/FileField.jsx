import { useRef, useState } from 'react';
import { prepareUpload } from '../lib/compressImage';
import { FILE_ACCEPT, FILE_HINT } from '../lib/fileRules';
import { formatBytes } from '../lib/imagePrep';
import { FieldError, FormHint, FormLabel } from './FormField';

/**
 * File input used by every upload control (the app has no other file
 * input). The browser's own control is visually hidden inside a dashed
 * drop zone ("Drag a file here or choose a file"); the hidden input keeps
 * the keyboard focus and the field label. A dropped file is put on the same
 * input and goes through the same `choose` handler (and checks) as a picked
 * one. Photos (JPG / PNG) are resized and saved as JPEG in the browser
 * before upload; PDFs go as they are. The final size of each file is shown
 * before anything is sent.
 *
 * Label and helper text follow the shared form field style (FormField.jsx):
 * `required` adds a red "*", `optional` adds " (optional)"; the allowed
 * types and size (`hint`, from lib/fileRules) and any `note` show as grey
 * text under the zone, never inside the label.
 *
 * onChange(value, problem): value is the prepared File (or File[] with
 * `multiple`), null / [] when nothing usable was chosen; problem is the
 * message to show, or null. onPreparing(bool) is optional (disable submit
 * while photos are being compressed). `accept` and `prepare` default to the
 * document rules; the profile photo passes its own (JPG/PNG/WebP, 2 MB, no
 * compression: it is cropped on the page).
 *
 * `error` turns the drop zone red and shows the message under it.
 *
 * variant="link": only a text link (`label`) that opens the picker; no hint,
 * file name or sizes (the page shows the result itself, e.g. the profile
 * photo's crop dialog). The input is cleared after each choice so the same
 * file can be picked again.
 */
export default function FileField({
  id, label, required = false, optional = false, note, multiple = false, disabled = false,
  onChange, onPreparing, hint = FILE_HINT, accept = FILE_ACCEPT, prepare = prepareUpload, variant, error,
}) {
  const [items, setItems] = useState([]);
  const [names, setNames] = useState([]);
  const [preparing, setPreparing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const run = useRef(0);
  const inputRef = useRef(null);

  async function choose(event) {
    const input = event.target;
    const chosen = Array.from(input.files ?? []);
    const attempt = ++run.current;
    setItems([]);
    setNames(chosen.map((file) => file.name));
    if (chosen.length === 0) {
      onChange(multiple ? [] : null, null);
      return;
    }

    setPreparing(true);
    onPreparing?.(true);
    onChange(multiple ? [] : null, null);
    const results = await Promise.all(chosen.map((file) => prepare(file)));
    if (attempt !== run.current) return; // a newer choice replaced this one
    setPreparing(false);
    onPreparing?.(false);

    const failed = results.find((result) => result.error);
    if (failed) {
      input.value = '';
      setNames([]);
      onChange(multiple ? [] : null, failed.error);
      return;
    }
    setItems(results.map((result, index) => ({ ...result, originalName: chosen[index].name })));
    const files = results.map((result) => result.file);
    if (variant === 'link') input.value = '';
    onChange(multiple ? files : files[0], null);
  }

  if (variant === 'link') {
    return (
      <span className={`file-field file-field-link${disabled ? ' is-disabled' : ''}`}>
        <input id={id} className="file-field-input" type="file" accept={accept} multiple={multiple} onChange={choose} disabled={disabled} />
        <label htmlFor={id} className="file-field-link-control">{label}</label>
      </span>
    );
  }

  function onDragOver(event) {
    if (disabled) return;
    event.preventDefault();
    setDragging(true);
  }

  function onDrop(event) {
    event.preventDefault();
    setDragging(false);
    const input = inputRef.current;
    const dropped = Array.from(event.dataTransfer?.files ?? []);
    if (disabled || !input || dropped.length === 0) return;
    // Put the dropped file(s) on the input so a drop and the picker share one path.
    const transfer = new DataTransfer();
    for (const file of multiple ? dropped : dropped.slice(0, 1)) transfer.items.add(file);
    input.files = transfer.files;
    choose({ target: input });
  }

  function remove() {
    const input = inputRef.current;
    if (!input || disabled) return;
    input.value = '';
    choose({ target: input });
    input.focus();
  }

  const chosen = names.length > 0;
  const hintText = hint ? `${hint}${multiple ? ' each' : ''}.` : null;
  return (
    <>
      <FormLabel htmlFor={id} required={required} optional={optional}>{label}</FormLabel>
      <div
        className={`file-field file-drop${dragging ? ' is-dragging' : ''}${chosen ? ' has-file' : ''}${disabled ? ' is-disabled' : ''}${error ? ' is-invalid' : ''}`}
        onDragOver={onDragOver}
        onDragEnter={onDragOver}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <input ref={inputRef} id={id} className="file-field-input" type="file" accept={accept} multiple={multiple} onChange={choose} disabled={disabled} aria-invalid={Boolean(error) || undefined} aria-describedby={`${error ? `${id}-error ` : ''}${id}-hint ${id}-sizes`} />
        {chosen ? (
          <div className="file-drop-chosen">
            <span className="file-drop-name" title={names.join(', ')}>{names.join(', ')}</span>
            <button type="button" className="file-drop-remove" onClick={remove} disabled={disabled}>Remove</button>
          </div>
        ) : (
          // aria-hidden keeps this text out of the field's name (the FormLabel names it).
          <label htmlFor={id} className="file-drop-control">
            <span aria-hidden="true">Drag a file here or <span className="file-drop-choose">{multiple ? 'choose files' : 'choose a file'}</span></span>
          </label>
        )}
      </div>
      <FieldError id={id} message={error} />
      <div id={`${id}-hint`}>
        <FormHint>{hintText}</FormHint>
        <FormHint>{note}</FormHint>
      </div>
      <div id={`${id}-sizes`} aria-live="polite">
        {preparing && <div className="ld-hint">Preparing… photos are resized before upload.</div>}
        {!preparing && items.map((item) => (
          <div key={item.originalName} className="ld-hint file-size-line">
            <b>{item.file.name}</b>{' · '}
            {item.finalSize < item.originalSize
              ? <>{formatBytes(item.originalSize)} → <b>{formatBytes(item.finalSize)}</b></>
              : <b>{formatBytes(item.finalSize)}</b>}
            {item.note ? ` · ${item.note}` : ''}
          </div>
        ))}
      </div>
    </>
  );
}
