import { useRef, useState } from 'react';
import { ENDPOINTS } from '../../api/endpoints';
import { apiUrl, fieldErrors } from '../../api/leader';
import client from '../../api/client';
import { performWrite } from '../../lib/apiResult';
import { useApiData } from '../../lib/useApiData';
import { useReportCount } from '../../lib/useReportCount';
import { formatDate } from '../../lib/datetime';
import { periodText, specialOrderLabel, specialOrderPreview, validatePersonnel } from '../../lib/personnel';
import { honorariumPreview, monthlyRate, otherPersonnelTotal, psLineItemDetails, startPersonnelForm, withLineItem } from '../../lib/personnelDialog';
import { visibleErrors } from '../../lib/projectForm';
import { Dialog, Field, RemoveDialog, useSave } from '../program/ProjectSetup';
import ConfirmDialog from '../assistant/ConfirmDialog';
import SectionHead from '../SectionHead';
import { FormHint } from '../FormField';
import ErrorSummary from '../ErrorSummary';
import { errorList, fieldRows, generalMessage } from '../../lib/formErrors';
import { useSubmitErrors } from '../../lib/useSubmitErrors';
import MoneyInput from '../MoneyInput';
import { DATE_MAX, DATE_MIN } from '../../lib/dateRange';
import LoadState from '../LoadState';
import { peso } from '../money';
import FileField from '../FileField';
import { RowMenu } from '../ActionMenu';
import { menuOptions, personnelActions } from '../../lib/projectRowActions';
import Pagination from '../common/Pagination';
import { usePagedRows } from '../../lib/usePagedRows';

/**
 * The project's Personnel: the team appointed by Special Order, paid PS
 * honoraria through payroll (the one place pay is kept; payroll reads it).
 * The server decides what each role gets (GET /api/projects/:id/personnel):
 *   edit     Program Leader: add, edit, remove, Special Order file
 *   view     Project Leader, Finance/Admin: read-only
 *   limited  Research Assistant: name, position and period only
 * Researchers get 403 and this section renders nothing for them.
 * Bank accounts are only ever shown masked ("****9170").
 * `teamCount` (project page): with no Team yet, the member picker says to
 * add the person to the Team first. `formB` (Program Leader's project page,
 * optional): the PS line items' monthly rate and funder share for the dialog.
 * `onCount` (optional): told the number of personnel once loaded.
 */
export default function PersonnelSection({ projectId, teamCount, formB = null, onCount = null }) {
  const list = useApiData(projectId ? ENDPOINTS.personnel(projectId) : null);
  const [dialog, setDialog] = useState(null); // { kind: 'form' | 'remove' | 'order', record?, url? }
  const [notice, setNotice] = useState('');
  const [previewing, setPreviewing] = useState(null); // a record whose Special Order is shown
  const data = list.data;
  const records = Array.isArray(data?.personnel) ? data.personnel : [];
  useReportCount(onCount, list.status === 'ready' ? records.length : null);
  // Its own ?personnelPage=: the section sits under other paged lists (Payroll, project tabs).
  const paged = usePagedRows(records, { param: 'personnelPage' });
  const listTop = useRef(null);

  // Not allowed for this role: the section is not shown at all.
  if (list.status === 'error' && list.error?.status === 403) return null;

  const access = data?.access;
  const full = access === 'edit' || access === 'view';
  const editable = access === 'edit';

  const openDialog = (next) => { setNotice(''); setDialog(next); };

  function done(message) {
    setDialog(null);
    setNotice(message);
    list.retry();
  }

  return (
    <section className="program-card" aria-labelledby="personnel-title" ref={listTop}>
      <div className="program-card-head">
        <div>
          <div className="program-card-title" id="personnel-title">Personnel</div>
          <div className="program-card-sub">
            Appointed by Special Order; paid through Payroll. Job Order staff are paid through purchase requests under their MOOE line item.
            {access === 'view' && ' Read only; the Program Leader keeps this list.'}
            {access === 'limited' && ' Positions and periods only.'}
          </div>
        </div>
        {editable && (
          <button type="button" className="program-btn" onClick={() => { setNotice(''); setDialog({ kind: 'form' }); }}>Add personnel</button>
        )}
      </div>
      <div aria-live="polite">{notice && <div className="program-banner ok">{notice}</div>}</div>

      <LoadState state={list} loadingText="Loading personnel…" emptyText="No personnel yet." isEmpty={records.length === 0}>
        <div className="program-scroll">
          <table className="program-table pd-table">
            <caption className="pa-sr-only">Personnel appointed by Special Order</caption>
            <thead>
              <tr>
                <th scope="col">Name and position</th>
                <th scope="col">Effective</th>
                {full && <th scope="col">Special Order</th>}
                {full && <th scope="col">PS line item</th>}
                {full && <th scope="col" className="num">Monthly honorarium</th>}
                {full && <th scope="col">Bank account</th>}
                {editable && <th scope="col"><span className="pa-sr-only">Actions</span></th>}
              </tr>
            </thead>
            <tbody>
              {paged.shown.map((record) => (
                <tr key={record.id}>
                  <td>
                    <div className="project-name">{record.name}</div>
                    <div className="project-code">{record.position}</div>
                  </td>
                  <td>{periodText(record.effective_from, record.effective_to, formatDate)}</td>
                  {full && (
                    <td>
                      <div>{record.special_order_no || <span className="project-code">⚠ Not entered</span>}</div>
                      {record.special_order_document
                        ? (
                          <button type="button" className="ld-link" title={record.special_order_document.file_name}
                            onClick={() => setPreviewing(record)}>
                            <span aria-hidden="true">📄</span> {specialOrderLabel(record.special_order_document)}
                          </button>
                        )
                        : <span className="project-code">No file</span>}
                    </td>
                  )}
                  {full && <td>{record.line_item ?? <span className="project-code">⚠ Not linked</span>}</td>}
                  {full && <td className="num">{peso(record.monthly_honorarium)}</td>}
                  {full && <td className="num">{record.bank_account_masked}</td>}
                  {editable && (
                    <td className="pd-actions">
                      <RowMenu name={record.name ?? record.position} options={menuOptions(personnelActions(record), openDialog)} />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pagination {...paged.pager} scrollTarget={listTop} noun="personnel" />
      </LoadState>

      {previewing?.special_order_document && (
        <SpecialOrderPreview record={previewing} onClose={() => setPreviewing(null)} />
      )}
      {dialog?.kind === 'form' && (
        <PersonnelDialog projectId={projectId} data={data} formB={formB} teamCount={teamCount} record={dialog.record ?? null} onClose={() => setDialog(null)} onSaved={done} />
      )}
      {dialog?.kind === 'order' && (
        <SpecialOrderDialog record={dialog.record} url={dialog.url} onClose={() => setDialog(null)} onSaved={done} />
      )}
      {dialog?.kind === 'remove' && (
        <RemoveDialog
          title={`Remove ${dialog.record.name} from personnel`}
          text={dialog.record.special_order_document
            ? 'Remove the uploaded Special Order file first.'
            : 'They stay assigned to the project; payroll no longer includes them. Someone who already has payroll on this project cannot be removed: change the effective-to date to end the appointment instead.'}
          url={dialog.url}
          confirmLabel="Remove from personnel"
          onClose={() => setDialog(null)}
          onSaved={done}
        />
      )}
    </section>
  );
}

// The error summary's lines, in the dialog's field order.
const PERSONNEL_FIELD_ROWS = fieldRows('pn-', [
  ['user_id', 'Project member'],
  ['lib_category_id', 'PS line item'],
  ['special_order_no', 'Special Order number'],
  ['effective_from', 'Effective from'],
  ['effective_to', 'Effective to'],
  ['monthly_honorarium', 'Monthly honorarium (₱)'],
  ['bank_account', 'Bank account number'],
]);

/**
 * Add (record null) or edit one personnel record, laid out like the New
 * project dialog: 1 Person, 2 Appointment, 3 Pay. There is no Position
 * field: the server sets the position to the PS line item's name. Prefills
 * (Monthly honorarium from the PS line item, the dates from the project
 * period) are suggestions only (lib/personnel.js validatePersonnel checks
 * and builds what is sent). `formB` (optional) gives each PS
 * line item's monthly rate and funder share; the box under Pay checks the
 * total against that share less what the other personnel on the line take.
 */
function PersonnelDialog({ projectId, data, formB, teamCount, record, onClose, onSaved }) {
  const creating = !record;
  const period = data?.period ?? {};
  const members = data?.members ?? [];
  const lineItems = data?.ps_line_items ?? [];
  const details = psLineItemDetails(formB);
  const [form, setForm] = useState(() => startPersonnelForm(record, period));
  // What the line item filled in, so a later choice can replace it (never what the user typed).
  const [prefill, setPrefill] = useState({ monthly_honorarium: '' });
  // Field errors show only after the first Add personnel / Save click, then live.
  const [submitted, setSubmitted] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Fields changed since the last save: their server error is hidden.
  const [edited, setEdited] = useState({});
  const { busy, error, serverErrors, save } = useSave(onSaved);
  const errors = visibleErrors({
    submitted,
    local: submitted ? validatePersonnel(form, period, { creating }).errors : {},
    server: serverErrors,
    edited,
  });
  const mark = (keys) => setEdited({ ...edited, ...Object.fromEntries(keys.map((key) => [key, true])) });
  const set = (key) => (event) => {
    const value = event.target.type === 'checkbox' ? event.target.checked : event.target.value;
    setForm({ ...form, [key]: value });
    mark([key]);
  };

  function chooseLineItem(event) {
    const id = event.target.value;
    const result = withLineItem(form, prefill, { id, monthlyRate: monthlyRate(details[id]) });
    setForm(result.form);
    setPrefill(result.prefill);
    mark(result.touched);
  }

  function submit(event) {
    event.preventDefault();
    setAttempt(attempt + 1);
    setSubmitted(true);
    const checked = validatePersonnel(form, period, { creating });
    if (Object.keys(checked.errors).length) return;
    setEdited({});
    if (creating) save('post', ENDPOINTS.programPersonnel(projectId), checked.body, 'Personnel added.');
    else save('patch', ENDPOINTS.personnelRecord(record.id), checked.body, 'Personnel saved.');
  }

  const periodHint = period.start && period.end ? `Project period: ${formatDate(period.start)} – ${formatDate(period.end)}` : undefined;

  const input = (key, label, extra = {}, type = 'text') => (
    <Field id={`pn-${key}`} label={label} required={!extra.optional} error={errors[key]} {...extra}>
      {(a11y) => (type === 'money' ? (
        <MoneyInput {...a11y} value={form[key]} disabled={busy} onChange={set(key)} />
      ) : (
        <input
          {...a11y}
          // The dates share one hint under their row.
          aria-describedby={a11y['aria-describedby'] ?? (type === 'date' && periodHint ? 'pn-period-hint' : undefined)}
          className="program-input"
          type={type}
          value={form[key]}
          disabled={busy}
          onChange={set(key)}
          min={type === 'date' ? period.start ?? DATE_MIN : undefined}
          max={type === 'date' ? period.end ?? DATE_MAX : undefined}
          inputMode={key === 'bank_account' ? 'numeric' : undefined}
          autoComplete="off"
        />
      ))}
    </Field>
  );

  // No one to pick: either the Team is empty or everyone on it is listed already.
  const noMemberHint = teamCount === 0
    ? 'Add the person to the Team first (Team > Add member), then list them here.'
    : 'Everyone on the Team is listed already. Add the person to the Team first (Team > Add member).';

  const chosen = lineItems.find((row) => String(row.id) === String(form.lib_category_id));
  // Checked against the funder share, less what the other personnel on the line already take.
  const preview = honorariumPreview(
    form.monthly_honorarium,
    form.effective_from,
    form.effective_to,
    chosen ? {
      name: chosen.name,
      funder: details[String(chosen.id)]?.funder,
      funderLabel: formB?.labels?.funder,
      taken: otherPersonnelTotal(data?.personnel, chosen.id, record?.id ?? null),
    } : null,
  );

  return (
    <Dialog title={creating ? 'Add personnel' : `Edit ${record.name}`} labelId="pn-title" busy={busy} onClose={onClose}>
      <form className="pu-form" onSubmit={submit} noValidate>
        <section className="ps-section" aria-labelledby="pn-sec-person">
          <SectionHead id="pn-sec-person" step={1}>Person</SectionHead>
          <div className="program-form-grid">
            {creating && (
              <Field
                id="pn-user_id"
                label="Project member"
                required
                error={errors.user_id}
                hint={members.length ? undefined : noMemberHint}
              >
                {(a11y) => (
                  <select {...a11y} className="program-select" value={form.user_id} disabled={busy} onChange={set('user_id')}>
                    <option value="">{members.length ? 'Choose a member' : 'Add the person to the Team first'}</option>
                    {members.map((member) => (
                      <option key={member.user_id} value={member.user_id}>{member.name}{member.role ? ` · ${member.role}` : ''}</option>
                    ))}
                  </select>
                )}
              </Field>
            )}
            <Field id="pn-lib_category_id" label="PS line item" required error={errors.lib_category_id} full={!creating}>
              {(a11y) => (
                <select {...a11y} className="program-select" value={form.lib_category_id} disabled={busy} onChange={chooseLineItem}>
                  <option value="">{lineItems.length ? 'Choose a PS line item' : 'Add a PS line item to the budget first'}</option>
                  {lineItems.map((item) => <option key={item.id} value={item.id}>{item.code ? `${item.code} · ` : ''}{item.name}</option>)}
                </select>
              )}
            </Field>
          </div>
        </section>

        <section className="ps-section" aria-labelledby="pn-sec-appointment">
          <SectionHead id="pn-sec-appointment" step={2}>Appointment</SectionHead>
          <div className="program-form-grid">
            {input('special_order_no', 'Special Order number', { full: true, hint: 'For example SO No. 1111-OP s. 2025' })}
            {input('effective_from', 'Effective from', {}, 'date')}
            {input('effective_to', 'Effective to', {}, 'date')}
          </div>
          {periodHint && <FormHint id="pn-period-hint">{periodHint}</FormHint>}
        </section>

        <section className="ps-section" aria-labelledby="pn-sec-pay">
          <SectionHead id="pn-sec-pay" step={3}>Pay</SectionHead>
          <div className="program-form-grid">
            {input('monthly_honorarium', 'Monthly honorarium (₱)', {}, 'money')}
            {input('bank_account', 'Bank account number', {
              optional: true,
              hint: record?.bank_account_masked
                ? `Stored: ${record.bank_account_masked}. Leave blank to keep it.`
                : 'Stored encrypted; shown masked.',
            })}
            {record?.bank_account_masked && (
              <div className="program-field full">
                <label className="ps-check">
                  <input type="checkbox" checked={form.remove_bank_account} disabled={busy || form.bank_account !== ''} onChange={set('remove_bank_account')} />
                  Remove the stored bank account ({record.bank_account_masked})
                </label>
              </div>
            )}
          </div>
          <div aria-live="polite">
            {preview && (
              <div className={`ps-counterpart pn-pay-total${preview.over ? ' is-over' : ''}`} role="status">
                <span>{peso(preview.rate)} × {preview.months} {preview.months === 1 ? 'month' : 'months'} = <b>{peso(preview.total)}</b></span>
                {preview.funder !== null && (
                  <span>of {peso(preview.funder)} on {preview.name} ({preview.funderLabel} share)</span>
                )}
                {preview.left !== null && (
                  <span>
                    {preview.over && <span aria-hidden="true">⚠ </span>}
                    {peso(preview.left)} left on this line item
                    {preview.over && ' (this total is more)'}
                  </span>
                )}
              </div>
            )}
          </div>
        </section>

        <ErrorSummary errors={errorList(PERSONNEL_FIELD_ROWS, errors)} message={generalMessage(error, serverErrors)} attempt={attempt} busy={busy} />
        <div className="program-modal-actions">
          <button type="button" className="program-btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="program-btn primary" disabled={busy}>{busy ? 'Saving…' : creating ? 'Add personnel' : 'Save'}</button>
        </div>
      </form>
    </Dialog>
  );
}

/** Preview of a Special Order (image inline, PDF in a frame), with Download. */
function SpecialOrderPreview({ record, onClose }) {
  const doc = record.special_order_document;
  const url = apiUrl(ENDPOINTS.documentDownload(doc.id));
  const kind = specialOrderPreview(doc);
  return (
    <Dialog title={`${specialOrderLabel(doc)} · ${record.name ?? record.position}`} labelId="pn-so-preview-title" busy={false} onClose={onClose}>
      <p className="project-code">{record.special_order_no || 'Special Order number not entered'} · {doc.file_name}</p>
      {kind ? (
        <div className="ld-preview">
          {kind === 'image'
            ? <img src={`${url}?inline=1`} alt={`Special Order of ${record.name ?? record.position}`} />
            : <iframe src={`${url}?inline=1`} title={`Special Order of ${record.name ?? record.position}`} />}
        </div>
      ) : (
        <p className="ld-muted">No preview for this file type.</p>
      )}
      <div className="program-modal-actions">
        <a className="program-btn" href={url}>Download</a>
        <button type="button" className="program-btn primary" onClick={onClose}>Close</button>
      </div>
    </Dialog>
  );
}

/**
 * Upload or remove the record's Special Order (PDF, JPG or PNG, up to 5 MB).
 * "Remove file" asks first (the file is deleted for good).
 */
function SpecialOrderDialog({ record, url, onClose, onSaved }) {
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const problems = useSubmitErrors({ file }, () => (file ? {} : { file: 'Choose a file.' }));
  const endpoint = url ?? ENDPOINTS.personnelSpecialOrder(record.id);
  const current = record.special_order_document;

  async function run(send, message) {
    setBusy(true);
    try {
      await performWrite(send);
      onSaved(message);
    } catch (failure) {
      const fields = failure?.fieldErrors ?? {};
      const first = Object.values(fields).flat()[0];
      problems.fail(fieldErrors(failure), first || failure?.cause?.response?.data?.message || 'Could not save. Please try again.');
      setBusy(false);
    }
  }

  function upload(event) {
    event.preventDefault();
    if (!problems.check()) return;
    const body = new FormData();
    body.append('file', file);
    run(() => client.post(endpoint, body), 'Special Order uploaded.');
  }

  const summary = (
    <ErrorSummary errors={errorList([['file', 'pn-order-file', 'Special Order file']], problems.errors)} message={problems.message} attempt={problems.attempt} busy={busy} />
  );

  return (
    <Dialog title={`Special Order of ${record.name}`} labelId="pn-order-title" busy={busy} onClose={onClose}>
      <form className="pu-form" onSubmit={upload} noValidate>
        {current ? (
          <>
            <p className="pu-confirm">Uploaded: <a href={apiUrl(ENDPOINTS.documentDownload(current.id))}>📄 {current.file_name}</a></p>
            <p className="pu-hint">To replace it, remove this file first, then upload the new one.</p>
            {summary}
            <div className="program-modal-actions">
              <button type="button" className="program-btn" onClick={onClose} disabled={busy}>Close</button>
              <button
                type="button"
                className="program-btn danger"
                disabled={busy}
                onClick={() => setConfirmRemove(true)}
              >
                {busy ? 'Removing…' : 'Remove file'}
              </button>
            </div>
            {confirmRemove && (
              <ConfirmDialog
                title="Remove the Special Order file?"
                body={`${current.file_name} is removed from ${record.name}'s personnel record. This cannot be undone; upload the file again if needed.`}
                confirmLabel="Remove file"
                busyLabel="Removing…"
                danger
                onClose={() => setConfirmRemove(false)}
                onConfirm={() => { setConfirmRemove(false); run(() => client.delete(endpoint), 'Special Order removed.'); }}
              />
            )}
          </>
        ) : (
          <>
            <div className="program-field">
              <FileField
                id="pn-order-file"
                label="Special Order file"
                required
                disabled={busy}
                onPreparing={setPreparing}
                error={problems.errors.file}
                onChange={(prepared, problem) => { setFile(prepared); problems.note('file', problem); }}
              />
            </div>
            {summary}
            <div className="program-modal-actions">
              <button type="button" className="program-btn" onClick={onClose} disabled={busy}>Cancel</button>
              <button type="submit" className="program-btn primary" disabled={busy || preparing}>{busy ? 'Uploading…' : preparing ? 'Preparing…' : 'Upload'}</button>
            </div>
          </>
        )}
      </form>
    </Dialog>
  );
}
