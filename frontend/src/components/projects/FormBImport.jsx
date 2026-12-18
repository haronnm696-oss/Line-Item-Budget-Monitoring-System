import { useReducer, useState } from 'react';
import { downloadFormBTemplate, errorText, sendFormBImport } from '../../api/leader';
import { saveBlob } from '../../lib/download';
import {
  IMPORT_MODES, columnGuide, defaultMode, importButton, importChecks, importNote, importReducer, importSections, importTiles,
  importedText, initialImportState, modeNote, modeOptions, prepareCsv, rowCells, rowsText, visibleRows,
} from '../../lib/formBImport';
import { groupLists, lineItemLabels } from '../../lib/lineItemForm';
import { peso } from '../money';
import FileField from '../FileField';
import ErrorSummary from '../ErrorSummary';
import { Dialog } from '../program/ProjectSetup';

/** "Download template" (lib-form-b-template.csv). */
function TemplateLink({ projectId }) {
  const [problem, setProblem] = useState('');
  async function download() {
    setProblem('');
    try {
      const { blob, filename } = await downloadFormBTemplate(projectId);
      saveBlob(blob, filename);
    } catch {
      setProblem('Could not download the template. Please try again.');
    }
  }
  return (
    <>
      <button type="button" className="link-btn" onClick={download}>Download template</button>
      {problem && <span className="program-error" role="alert"> {problem}</span>}
    </>
  );
}

/** The allowed values of each column (collapsible). */
function ColumnGuide({ setup, words }) {
  const guide = columnGuide(groupLists(setup), words);
  return (
    <details className="fbi-guide">
      <summary>Column guide</summary>
      <table className="program-table fbi-guide-table">
        <caption className="pa-sr-only">Columns of the Form B CSV file and the values they take</caption>
        <thead>
          <tr><th scope="col">Column</th><th scope="col">Values</th></tr>
        </thead>
        <tbody>
          {guide.map((row) => (
            <tr key={row.column}>
              <th scope="row">
                <code>{row.column}</code>
                <div className="fbi-guide-need">{row.required ? 'Required' : 'Optional'}</div>
              </th>
              <td>
                <ul className="fbi-guide-values">{row.values.map((value) => <li key={value}>{value}</li>)}</ul>
                {row.note && <div className="pu-hint">{row.note}</div>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="pu-hint">Column names can be in any order and any case. Amounts may have commas and ₱.</p>
    </details>
  );
}

/**
 * Add to the current draft / Replace the current draft (radio), while the
 * draft has line items. A disabled Replace says why.
 */
function ModeChoice({ preview, mode, busy, onChange }) {
  const options = modeOptions(preview);
  if (options.length === 0) return null;
  return (
    <fieldset className="fbi-mode" disabled={busy}>
      <legend>How to import</legend>
      {options.map((option) => (
        <label key={option.value} className={`fbi-mode-option${option.disabled ? ' is-disabled' : ''}`}>
          <input
            type="radio"
            name="fbi-mode"
            value={option.value}
            checked={mode === option.value}
            disabled={option.disabled}
            aria-describedby={`fbi-mode-${option.value}-hint`}
            onChange={() => onChange(option.value)}
          />
          <span>
            <span className="fbi-mode-label">{option.label}</span>
            <span id={`fbi-mode-${option.value}-hint`} className="pu-hint fbi-mode-hint">
              {option.disabled && <span aria-hidden="true">🔒 </span>}{option.hint}
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/**
 * "Import from file" (Form B card, LIB Draft or Returned): the upload area
 * (file, template, column guide) until a file is read, then the review: the
 * file, Add / Replace, the tiles, the rows (those that cannot be imported
 * and those to fix first) and the check against the MOA grant. Nothing is
 * saved until Import; the server reads and checks the file again then and
 * saves every row that can be saved (rows to fix are shown red in the LIB).
 * `onImported(message)` closes the modal and refreshes Form B.
 */
export default function FormBImportDialog({ projectId, projectCode = '', setup, labels, onClose, onImported }) {
  const [state, dispatch] = useReducer(importReducer, undefined, initialImportState);
  const words = lineItemLabels(labels ?? setup?.labels);
  const sections = importSections(state);
  const preview = state.preview;

  /**
   * Read `file` in `mode`. On the first read the review switches to
   * Replace by itself when adding would repeat every row (defaultMode).
   */
  async function read(file, mode, firstRead) {
    dispatch({ type: 'parsing', file, mode });
    try {
      let data = await sendFormBImport(projectId, file, { mode });
      const better = firstRead ? defaultMode(data) : null;
      if (better) {
        dispatch({ type: 'parsing', file, mode: better });
        data = await sendFormBImport(projectId, file, { mode: better });
      }
      dispatch({ type: 'parsed', preview: data });
    } catch (failure) {
      dispatch({ type: 'failed', error: errorText(failure, 'Could not read the file. Please try again.') });
    }
  }

  function parse(file, problem) {
    if (problem) { dispatch({ type: 'failed', error: problem }); return; }
    if (!file) return;
    read(file, IMPORT_MODES.add, true);
  }

  function changeMode(mode) {
    if (state.busy || mode === state.mode || !state.file) return;
    read(state.file, mode, false);
  }

  async function runImport() {
    if (importButton(state).disabled) return;
    dispatch({ type: 'importing' });
    try {
      const data = await sendFormBImport(projectId, state.file, { confirm: true, mode: state.mode });
      onImported(importedText(Number(data?.imported) || 0, Number(data?.need_fixing) || 0));
    } catch (failure) {
      dispatch({ type: 'failed', error: errorText(failure, 'Could not import the file. Please try again.') });
    }
  }

  const title = (
    <>
      <span className="lib-submit-eyebrow">Form B{projectCode ? ` · ${projectCode}` : ''}</span>
      Import line items
    </>
  );
  const button = importButton(state);
  const list = preview ? visibleRows(preview.rows, state.showAll) : null;
  const note = importNote(preview);

  return (
    <Dialog title={title} labelId="fbi-title" busy={state.busy} onClose={onClose} className="fbi-dialog">
      <div className="pu-form fbi-body">
        {sections.includes('upload') && (
          <div className="fbi-upload">
            <div className="program-field">
              <FileField
                id="fbi-file"
                label="CSV file"
                required
                hint="CSV UTF-8, up to 1 MB and 300 rows"
                accept=".csv,text/csv"
                prepare={prepareCsv}
                disabled={state.busy}
                error={state.error}
                onChange={parse}
              />
            </div>
            {state.busy && <p className="pu-hint" role="status">Reading the file…</p>}
            <p className="pu-hint fbi-upload-help">
              In Excel: File › Save As › “CSV UTF-8 (Comma delimited)”. Start from the template: <TemplateLink projectId={projectId} />
            </p>
            {sections.includes('guide') && <ColumnGuide setup={setup} words={words} />}
          </div>
        )}

        {sections.includes('file') && preview && (
          <div className="fbi-file-row">
            <span><b>{preview.file?.name}</b> · {rowsText(preview.counts?.rows ?? 0)}</span>
            <span className="fbi-file-actions">
              <button type="button" className="link-btn" onClick={() => dispatch({ type: 'chooseAnother' })} disabled={state.busy}>Choose another file</button>
              <TemplateLink projectId={projectId} />
            </span>
          </div>
        )}

        {sections.includes('file') && preview && (
          <ModeChoice preview={preview} mode={state.mode} busy={state.busy} onChange={changeMode} />
        )}
        {state.busy && state.view === 'review' && !state.importing && <p className="pu-hint" role="status">Reading the file again…</p>}

        {sections.includes('tiles') && preview && (
          <div className="fbi-tiles">
            {importTiles(preview, words, peso).map((tile) => (
              <div key={tile.key} className={`fbi-tile is-${tile.tone}`}>
                <div className="fbi-tile-label">{tile.icon && <span aria-hidden="true">{tile.icon} </span>}{tile.label}</div>
                <div className="fbi-tile-value">{tile.value}</div>
              </div>
            ))}
          </div>
        )}

        {sections.includes('table') && list && (
          <>
            <div className="program-scroll fbi-table-wrap">
              <table className="program-table fbi-table">
                <caption className="pa-sr-only">Rows of the file{list.errorsFirst ? ", rows that can't be imported and rows that need fixing first" : ''}</caption>
                <thead>
                  <tr>
                    <th scope="col"><span className="pa-sr-only">Status</span></th>
                    <th scope="col" className="num">Row</th>
                    <th scope="col">Class · group</th>
                    <th scope="col">Item</th>
                    <th scope="col">Qty × rate × periods</th>
                    <th scope="col" className="num">{words.agency}</th>
                    <th scope="col" className="num">{words.funder}</th>
                  </tr>
                </thead>
                <tbody>
                  {list.rows.map((row) => {
                    const cells = rowCells(row, peso);
                    return (
                      <tr key={cells.key} className={cells.className}>
                        <td className="fbi-mark"><span aria-hidden="true">{cells.mark}</span><span className="pa-sr-only">{cells.markLabel}</span></td>
                        <td className="num">{cells.number}</td>
                        <td>{cells.classGroup}</td>
                        <td>
                          <div>{cells.item}</div>
                          {cells.errors.map((line) => <div key={line} className="fbi-row-error">{line}</div>)}
                        </td>
                        <td className="fbi-computation">{cells.computation}</td>
                        <td className="num">{cells.counterpart}</td>
                        <td className="num">{cells.funder}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {list.hiddenReady > 0 && (
              <p className="pu-hint fbi-more">
                Showing rows that can't be imported or need fixing first ·{' '}
                <button type="button" className="link-btn" onClick={() => dispatch({ type: 'showAll' })}>{list.hiddenReady} more ready {list.hiddenReady === 1 ? 'row' : 'rows'}</button>
              </p>
            )}
          </>
        )}

        {sections.includes('check') && preview && (
          <div className="fbi-checks" role="status">
            {importChecks(preview.totals, words, peso).map((check) => (
              <p key={check.label} className={`fbi-check is-${check.state}`}>
                <span>{check.label}</span> <b>{check.status}</b>
              </p>
            ))}
            <p className="pu-hint fbi-check-note">{modeNote(preview, state.mode)}</p>
          </div>
        )}

        {/* Choosing a file sends it, so a file that cannot be read is listed at once. */}
        <ErrorSummary
          errors={sections.includes('upload') && state.error ? [{ id: 'fbi-file', label: 'CSV file' }] : []}
          message={sections.includes('upload') ? '' : state.error}
          attempt={1}
          busy={state.busy}
        />
        <div className="program-modal-actions fbi-footer">
          <p className="pu-hint fbi-footer-note">Nothing is saved until you click Import.</p>
          <button type="button" className="program-btn" onClick={onClose} disabled={state.busy}>Cancel</button>
          <button type="button" className="program-btn primary" onClick={runImport} disabled={button.disabled} aria-describedby={note ? 'fbi-fix-note' : undefined}>{button.label}</button>
        </div>
        {note && <p id="fbi-fix-note" className="pu-hint fbi-fix-note"><span aria-hidden="true">⚠ </span>{note}</p>}
      </div>
    </Dialog>
  );
}
