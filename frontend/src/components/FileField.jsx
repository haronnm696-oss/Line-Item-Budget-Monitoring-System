import { useRef, useState } from 'react';
import { prepareUpload } from '../lib/compressImage';
import { FILE_ACCEPT, FILE_HINT } from '../lib/fileRules';
import { formatBytes } from '../lib/imagePrep';

/** Single-file drop zone of FileField (variant="drop"). */
function DropZone({ id, label, hint, accept, disabled, names, items, preparing, onChoose }) {
  const inputRef = useRef(null);
  const [dragging, setDragging] = useState(false);

  function onDragOver(event) {
    if (disabled) return;
    event.preventDefault();
    setDragging(true);
  }

  function onDrop(event) {
    event.preventDefault();
    setDragging(false);
    const input = inputRef.current;
    const dropped = event.dataTransfer?.files;
    if (disabled || !input || !dropped || dropped.length === 0) return;
    // Put the dropped file on the input so the picker and a drop share one path.
    const transfer = new DataTransfer();
    transfer.items.add(dropped[0]);
    input.files = transfer.files;
    onChoose({ target: input });
  }

  function remove() {
    const input = inputRef.current;
    if (!input || disabled) return;
    input.value = '';
    onChoose({ target: input });
    input.focus();
  }

  const chosen = names.length > 0;
  const item = items[0];
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <div
        className={`file-drop${dragging ? ' is-dragging' : ''}${chosen ? ' has-file' : ''}${disabled ? ' is-disabled' : ''}`}
        onDragOver={onDragOver}
        onDragEnter={onDragOver}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <input ref={inputRef} id={id} className="file-field-input" type="file" accept={accept} onChange={onChoose} disabled={disabled} aria-describedby={`${id}-hint ${id}-sizes`} />
        {chosen ? (
          <div className="file-drop-chosen">
            <span className="file-drop-name" title={names[0]}>{names[0]}</span>
            <button type="button" className="file-drop-remove" onClick={remove} disabled={disabled}>Remove</button>
          </div>
        ) : (
          <label htmlFor={id} className="file-drop-control">
            <span>Drag a file here or <span className="file-drop-choose">choose a file</span></span>
            <span id={`${id}-hint`} className="file-drop-hint">{hint}</span>
          </label>
        )}
      </div>
      <div id={`${id}-sizes`} aria-live="polite">
        {preparing && <div className="ld-hint">Preparing… photos are resized before upload.</div>}
        {!preparing && item && (
          <div className="ld-hint file-size-line">
            {item.finalSize < item.originalSize
              ? <>{formatBytes(item.originalSize)} → <b>{formatBytes(item.finalSize)}</b></>
              : <b>{formatBytes(item.finalSize)}</b>}
            {item.note ? ` · ${item.note}` : ''}
          </div>
        )}
      </div>
    </>
  );
}

/**
 * File input used by every upload control (the app has no other file
 * input). The browser's own control is visually hidden: a styled "Choose
 * file" button and the chosen file name show instead, and the hidden input
 * keeps the keyboard focus and the field label. Photos (JPG / PNG) are resized
 * and saved as JPEG in the browser before upload; PDFs go as they are. The
 * final size of each file is shown before anything is sent.
 *
 * onChange(value, problem): value is the prepared File (or File[] with
 * `multiple`), null / [] when nothing usable was chosen; problem is the
 * message to show, or null. onPreparing(bool) is optional (disable submit
 * while photos are being compressed). `accept` and `prepare` default to the
 * document rules; the profile photo passes its own (JPG/PNG/WebP, 2 MB, no
 * compression: it is cropped on the page).
 *
 * variant="link": only a text link (`label`) that opens the picker; no hint,
 * file name or sizes (the page shows the result itself, e.g. the profile
 * photo's crop dialog). The input is cleared after each choice so the same
 * file can be picked again.
 *
 * variant="drop": a dashed drag-and-drop zone ("Drag a file here or choose a
 * file", plus `hint`). A dropped file is put on the same input and goes
 * through the same `choose` handler as a picked one; after a choice the file
 * name shows with a Remove link (clears it through the same handler).
 */
export default function FileField({ id, label, multiple = false, disabled = false, onChange, onPreparing, hint = FILE_HINT, accept = FILE_ACCEPT, prepare = prepareUpload, variant }) {
  const [items, setItems] = useState([]);
  const [names, setNames] = useState([]);
  const [preparing, setPreparing] = useState(false);
  const run = useRef(0);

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

  if (variant === 'drop') {
    return (
      <DropZone
        id={id}
        label={label}
        hint={hint}
        accept={accept}
        disabled={disabled}
        names={names}
        items={items}
        preparing={preparing}
        onChoose={choose}
      />
    );
  }

  if (variant === 'link') {
    return (
      <span className={`file-field file-field-link${disabled ? ' is-disabled' : ''}`}>
        <input id={id} className="file-field-input" type="file" accept={accept} multiple={multiple} onChange={choose} disabled={disabled} />
        <label htmlFor={id} className="file-field-link-control">{label}</label>
      </span>
    );
  }

  return (
    <>
      <label htmlFor={id}>{label} <span className="ld-muted">· {hint}{multiple ? ' each' : ''}</span></label>
      <div className={`file-field${disabled ? ' is-disabled' : ''}`}>
        <input id={id} className="file-field-input" type="file" accept={accept} multiple={multiple} onChange={choose} disabled={disabled} aria-describedby={`${id}-name ${id}-sizes`} />
        {/* aria-hidden keeps this text out of the field's name; aria-describedby still reads the chosen file. */}
        <label htmlFor={id} className="file-field-control">
          <span className="program-btn sm file-field-button" aria-hidden="true">{multiple ? 'Choose files' : 'Choose file'}</span>
          <span id={`${id}-name`} className="file-field-name" aria-hidden="true">
            {names.length === 0 ? (multiple ? 'No files chosen' : 'No file chosen') : names.join(', ')}
          </span>
        </label>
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
