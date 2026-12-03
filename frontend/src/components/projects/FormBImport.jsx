import { useReducer, useState } from 'react';
import { downloadFormBTemplate, errorText, sendFormBImport } from '../../api/leader';
import { saveBlob } from '../../lib/download';
import {
  columnGuide, importButton, importChecks, importReducer, importSections, importTiles, importedText,
  initialImportState, prepareCsv, rowCells, rowsText, visibleRows,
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
 * "Import from file" (Form B card, LIB Draft or Returned): the upload area
 * (file, template, column guide) until a file is read, then the review: the
 * file, four tiles, the rows (those that need fixing first) and the check
 * against the MOA grant. Nothing is saved until Import; the server reads
 * and checks the file again then and adds only the ready rows.
 * `onImported(message)` closes the modal and refreshes Form B.
 */
export default function FormBImportDialog({ projectId, projectCode = '', setup, labels, onClose, onImported }) {
  const [state, dispatch] = useReducer(importReducer, undefined, initialImportState);
  const words = lineItemLabels(labels ?? setup?.labels);
  const sections = importSections(state);
  const preview = state.preview;

  async function parse(file, problem) {
    if (problem) { dispatch({ type: 'failed', error: problem }); return; }
    if (!file) return;
    dispatch({ type: 'parsing', file });
    try {
      dispatch({ type: 'parsed', preview: await sendFormBImport(projectId, file) });
    } catch (failure) {
      dispatch({ type: 'failed', error: errorText(failure, 'Could not read the file. Please try again.') });
    }
  }

  async function runImport() {
    if (importButton(state).disabled) return;
    dispatch({ type: 'importing' });
    try {
      const data = await sendFormBImport(projectId, state.file, { confirm: true });
      onImported(importedText(Number(data?.imported) || 0));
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
                <caption className="pa-sr-only">Rows of the file{list.errorsFirst ? ', rows that need fixing first' : ''}</caption>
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
                      <tr key={cells.key} className={cells.ok ? 'is-ok' : 'is-error'}>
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
                Showing rows that need fixing first ·{' '}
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
            <p className="pu-hint fbi-check-note">Adds to the current Draft items ({preview.totals?.existing?.count ?? 0} now).</p>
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
          <button type="button" className="program-btn primary" onClick={runImport} disabled={button.disabled}>{button.label}</button>
        </div>
      </div>
    </Dialog>
  );
}
