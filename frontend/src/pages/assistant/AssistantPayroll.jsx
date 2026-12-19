import { useState } from 'react';
import { ENDPOINTS } from '../../api/endpoints';
import { apiGet, apiWrite } from '../../api/http';
import { errorText, fieldErrors } from '../../api/leader';
import { useAuth } from '../../context/AuthContext';
import { useApiData } from '../../lib/useApiData';
import { useAssignedProject } from '../../lib/useAssignedProject';
import { notAssignedText } from '../../lib/myProjects';
import { useUrlQuery } from '../../lib/useUrlQuery';
import { parseOpen, returnedLine, sentBackLine } from '../../lib/assistantStatus';
import { todayInManila } from '../../lib/datetime';
import { ROLE_MAP, normalizeRole } from '../../lib/roles';
import { canEncode } from '../../lib/sharedRecords';
import { downloadPayrollRegisterCsv, fetchPayrollRegister } from '../../api/reports';
import { printHtmlDocument, saveBlob } from '../../lib/download';
import { registerDocumentHtml } from '../../lib/payrollRegister';
import LoadState from '../../components/LoadState';
import ErrorSummary from '../../components/ErrorSummary';
import { FieldError, FormLabel } from '../../components/FormField';
import { errorList, invalidProps } from '../../lib/formErrors';
import { useSubmitErrors } from '../../lib/useSubmitErrors';
import ProjectHeader from '../../components/ProjectHeader';
import LibBanner from '../../components/LibBanner';
import { LIB_NOT_APPROVED, libApproved } from '../../lib/libStatus';
import { noSpendingText, spendingBlocked } from '../../lib/projectStatus';
import DocumentList from '../../components/leader/DocumentList';
import AssistantRecordPanel from '../../components/assistant/AssistantRecordPanel';
import StagePill from '../../components/assistant/StagePill';
import RoutingTimeline from '../../components/assistant/RoutingTimeline';
import CheckDetails from '../../components/assistant/CheckDetails';
import { useRecordActions } from '../../components/assistant/useRecordActions';
import ConfirmDialog from '../../components/assistant/ConfirmDialog';
import { peso } from '../../components/money';
import { NoReleaseHint } from '../../components/ReleasedFunds';
import { useReleases } from '../../lib/releasedFunds';
import PersonnelSection from '../../components/personnel/PersonnelSection';
import { MONTH_BOUNDS, MONTH_MAX, inDateRange } from '../../lib/dateRange';

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
// A pay period month, limited to 2000-2100 like every date input.
const MONTH_OK = { test: (value) => MONTH_RE.test(value) && inDateRange(value) };

/**
 * Payroll (Research Assistant): prepare the batch for a pay period of
 * consecutive months (one month or a quarter) for the project. The server
 * computes each row from Personnel: monthly honorarium x months the
 * appointment is effective in the period, e.g. "(8,800 x 3 months) =
 * 26,400.00". Project honoraria have no deductions and no allowances: the
 * gross is what is paid. Review the rows, then route the printed payroll:
 * record each office in order (OVCRED, Budget, Accounting, Cashier) and
 * enter the Cashier's check, which creates the verified expenses (one per
 * PS line item). An office can send it back to draft (remarks). Nothing is
 * computed here. The honorarium always comes from the Special Order
 * (read-only here); a row's PS line item is the only thing that can be
 * changed.
 *
 * The Project Leader opens this same page read only: the rows, the routing
 * timeline (who recorded each office, and when), the check and the files,
 * with no Prepare, Recompute, routing or check button. Another Research
 * Assistant of the project reads it the same way: only the one who prepared
 * the batch changes it (batch.can_edit and the record's can_* flags).
 */
export default function AssistantPayroll() {
  const { user } = useAuth();
  const encode = canEncode(normalizeRole(user));
  const picker = useAssignedProject();
  const { get, update } = useUrlQuery();
  const month = MONTH_OK.test(get('month')) ? get('month') : todayInManila().slice(0, 7);
  const toParam = MONTH_OK.test(get('to')) && get('to') >= month ? get('to') : month;
  const open = parseOpen(get('open'));
  const projectId = picker.projectId;

  const payroll = useApiData(projectId ? `${ENDPOINTS.payroll(projectId)}?month=${month}&to=${toParam}` : null);
  const batch = payroll.data?.batch ?? null;
  const item = useApiData(projectId && batch ? ENDPOINTS.mySubmission(projectId, 'payroll', batch.id) : null);
  const documents = useApiData(batch ? ENDPOINTS.payrollBatchDocuments(batch.id) : null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [busy, setBusy] = useState(null);
  const [lineItemId, setLineItemId] = useState('');
  const [editingRow, setEditingRow] = useState(null);

  // Payroll is funder money: nothing can be prepared before the first release (the server decides).
  const funds = useReleases(projectId);
  const reload = () => { payroll.retry(); item.retry(); documents.retry(); funds.refresh(); setRefreshKey((value) => value + 1); };
  const actions = useRecordActions({ projectId, onChanged: reload });

  const run = payroll.data;
  const rows = Array.isArray(run?.rows) ? run.rows : [];
  const psItems = Array.isArray(run?.ps_line_items) ? run.ps_line_items : [];
  const docs = Array.isArray(documents.data?.documents) ? documents.data.documents : [];
  // "Payroll documents" only when the batch has some (or the list could not load, so the error shows).
  const showDocuments = docs.length > 0 || documents.status === 'error';
  // The server says whether this user may change the batch (its maker, while a draft).
  const editable = batch ? Boolean(batch.can_edit) : encode;
  const record = item.data?.item ?? null;
  const chosenLine = lineItemId || (psItems[0] ? String(psItems[0].id) : '');
  const label = run?.month_label ?? month;
  // The period shown: the batch's own period, or the chosen months.
  const from = run?.month ?? month;
  const to = run?.to ?? toParam;
  const missingPeople = Math.max(0, (Number(run?.rated_members) || 0) - rows.length);
  const notIncluded = Array.isArray(run?.not_included) ? run.not_included : [];
  const notEffective = notIncluded.filter((person) => person.reason === 'not_effective');
  const zeroPay = notIncluded.filter((person) => person.reason === 'zero');
  const legacy = Boolean(run?.legacy_amounts);
  const needsRecompute = Boolean(batch?.needs_recompute);
  // The server says why (old deductions / allowances, or amounts that differ from the Special Order).
  const recomputeText = batch?.needs_recompute_message || 'Recompute this payroll before routing it.';
  // Only the PS line item of a row can change, so editing is offered when there is a choice.
  const canChangeLine = editable && psItems.length > 1;
  // Line items this batch would overspend: routing is refused until it fits.
  const overBalance = Array.isArray(batch?.over_balance) ? batch.over_balance : [];

  async function act(key, send, okText) {
    setBusy(key);
    actions.setFeedback(null);
    try {
      const data = await send();
      actions.setFeedback({ tone: 'ok', text: typeof okText === 'function' ? okText(data) : okText });
      reload();
    } catch (error) {
      actions.setFeedback({ tone: 'error', text: errorText(error, 'Could not save. Please try again.') });
    } finally {
      setBusy(null);
    }
  }

  // The server's message names anyone left out ("Not included: appointment not effective: …").
  const prepare = () => act('prepare', () => apiWrite('post', ENDPOINTS.payroll(projectId), { month: from, to, lib_category_id: Number(chosenLine) }), (data) => `${data?.message ?? `Payroll for ${label} prepared and computed.`} Review the rows, print the payroll, then record the first office.`);
  const recompute = () => act('compute', () => apiWrite('post', ENDPOINTS.computePayroll(projectId), { month: from }), (data) => data?.message ?? `Payroll for ${label} recomputed from Personnel.`);
  // Payroll register of this month: offered once the batch is paid (check
  // issued) or was verified before routing (the server lists only those).
  const verified = ['verified', 'paid'].includes(batch?.workflow_status);
  const sentBack = sentBackLine(record);
  const busyRecord = Boolean(record && actions.busyKey === record.key);
  // Routing needs rows that fit the line items and amounts from the Special Order.
  const routeHeld = needsRecompute || overBalance.length > 0 || rows.length === 0;
  const escapeHtml = (value) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  async function download(key, send, okText) {
    setBusy(key);
    actions.setFeedback(null);
    try {
      await send();
      actions.setFeedback({ tone: 'ok', text: okText });
    } catch {
      actions.setFeedback({ tone: 'error', text: 'Could not download the payroll register. Please try again.' });
    } finally {
      setBusy(null);
    }
  }
  const registerPdf = () => download('register-pdf', async () => {
    // The project detail carries the info block and signature names.
    const [register, detail] = await Promise.all([
      fetchPayrollRegister(projectId, { month: from }),
      apiGet(ENDPOINTS.project(projectId)),
    ]);
    printHtmlDocument(registerDocumentHtml(register, {
      project: detail?.project, signatories: detail?.signatories,
      // The Research Assistant who prepared it (the Project Leader may print it too).
      preparedBy: { id: batch?.prepared_by?.id ?? user?.id, name: batch?.prepared_by?.name ?? user?.name, role: ROLE_MAP.RA.label }, escape: escapeHtml,
    }));
  }, `Payroll register for ${label} opened for printing. Choose "Save as PDF" to keep a copy.`);
  const registerCsv = () => download('register-csv', async () => {
    const { blob, filename } = await downloadPayrollRegisterCsv(projectId, { month: from });
    saveBlob(blob, filename);
  }, `Payroll register for ${label} downloaded (CSV).`);

  return (
    <div className="ld-page">
      <ProjectHeader project={picker.project} page="Payroll" funds={funds} />
      <div className="pl-head">
        <div>
          <h2 className="page-h2">Payroll</h2>
        </div>
        {projectId && (
          <div className="pl-head-actions">
            <div className="program-field">
              <label htmlFor="ra-payroll-month">First month</label>
              <input id="ra-payroll-month" className="program-input" type="month" {...MONTH_BOUNDS} value={month}
                onChange={(event) => { if (MONTH_OK.test(event.target.value)) { actions.setFeedback(null); update({ month: event.target.value, to: event.target.value > toParam ? event.target.value : toParam }); } }} />
            </div>
            <div className="program-field">
              <label htmlFor="ra-payroll-to">Last month</label>
              <input id="ra-payroll-to" className="program-input" type="month" value={toParam} min={month} max={MONTH_MAX}
                onChange={(event) => { if (MONTH_OK.test(event.target.value) && event.target.value >= month) { actions.setFeedback(null); update({ to: event.target.value }); } }} />
            </div>
          </div>
        )}
      </div>

      {actions.feedback && (
        <div className={`program-banner ${actions.feedback.tone}`} role="status" aria-live="polite">{actions.feedback.text}</div>
      )}

      <LibBanner project={picker.project} what="Payroll" />

      <LoadState state={picker.state} emptyText={notAssignedText(picker.role)} isEmpty={picker.state.status === 'ready' && !picker.project}>
        <LoadState state={payroll} loadingText="Loading payroll…">
          {run && (
            <>
              {notEffective.length > 0 && (
                <div className="program-banner info" role="status">
                  <b><span aria-hidden="true">ⓘ</span> Not included (appointment not effective in {label}):</b> {notEffective.map((person) => person.name).join(', ')}
                </div>
              )}

              {zeroPay.length > 0 && (
                <div className="program-banner info" role="status">
                  <b><span aria-hidden="true">ⓘ</span> Not included (no honorarium set):</b> {zeroPay.map((person) => person.name).join(', ')}. Ask the Program Leader.
                </div>
              )}

              {overBalance.length > 0 && (
                <div className="program-banner error" role="alert">
                  <b><span aria-hidden="true">⚠</span> This payroll is more than the line item has available.</b>
                  {overBalance.map((text) => <div key={text}>{text}</div>)}
                </div>
              )}

              {needsRecompute && (
                <div className="program-banner error" role="alert">
                  <b><span aria-hidden="true">⚠</span> {recomputeText}</b>
                  {editable && (
                    <div>
                      <button type="button" className="program-btn" disabled={busy !== null} onClick={recompute}>{busy === 'compute' ? 'Computing…' : 'Recompute'}</button>
                    </div>
                  )}
                </div>
              )}

              {!batch ? (
                <section className="program-card">
                  <div className="program-card-head">
                    <div>
                      {/* Only the Research Assistant prepares it; everyone else reads "<month> payroll". */}
                      <div className="program-card-title">{encode ? `Prepare the ${label} payroll` : `${label} payroll`}</div>
                      <div className="program-card-sub">Honorarium × months effective</div>
                    </div>
                  </div>
                  {!encode ? (
                    <p className="ld-empty" role="note">No payroll for {label} yet. The Research Assistant prepares it; it shows here once added.</p>
                  ) : spendingBlocked(picker.project) ? (
                    <p className="ld-empty" role="note"><span aria-hidden="true">⊘</span> {noSpendingText(picker.project)}</p>
                  ) : !libApproved(picker.project) ? (
                    <p className="ld-empty" role="note"><span aria-hidden="true">⊘</span> {LIB_NOT_APPROVED}: payroll can be prepared once the Program Leader approves it.</p>
                  ) : run.overlap_text ? (
                    <p className="ld-empty" role="alert"><span aria-hidden="true">⊘</span> {run.overlap_text}</p>
                  ) : Number(run.rated_members) === 0 ? (
                    <p className="ld-empty">No one on this project has an appointment effective in {label} with a monthly honorarium. Ask your Program Leader to add personnel.</p>
                  ) : psItems.length === 0 ? (
                    <p className="ld-empty">This project has no Personal Services (PS) line item to charge payroll to.</p>
                  ) : (
                    <>
                      <div className="ra-inline-form">
                        <div className="program-field">
                          <FormLabel htmlFor="ra-payroll-line" required>PS line item</FormLabel>
                          <select id="ra-payroll-line" className="program-select" aria-describedby="ra-payroll-line-hint" value={chosenLine} onChange={(event) => setLineItemId(event.target.value)}>
                            {psItems.map((line) => <option key={line.id} value={line.id}>{line.name}</option>)}
                          </select>
                        </div>
                        <div>
                          <button type="button" className="program-btn primary" disabled={busy !== null || funds.blocked} onClick={prepare}>
                            {busy === 'prepare' ? 'Preparing…' : `Prepare ${run.rated_members} ${Number(run.rated_members) === 1 ? 'person' : 'people'}`}
                          </button>
                          <NoReleaseHint show={funds.blocked} />
                        </div>
                      </div>
                      <p className="ld-hint" id="ra-payroll-line-hint">Each person is charged to the line item on their Special Order. This one is used only for people without one.</p>
                    </>
                  )}
                </section>
              ) : (
                <>
                  <section className="program-card">
                    <div className="program-card-head">
                      <div>
                        <div className="program-card-title">{label} payroll</div>
                        <div className="program-card-sub">{rows.length} {rows.length === 1 ? 'person' : 'people'} · {batch.months} {batch.months === 1 ? 'month' : 'months'} · {batch.reference}</div>
                        <div className="program-card-sub">Prepared by {batch.prepared_by?.name ?? '—'}</div>
                      </div>
                      <StagePill status={batch.workflow_status} />
                    </div>
                    {/* Paid: the Cashier's check (Check no., Date issued, Recorded by), for every reader. */}
                    {batch.workflow_status === 'paid' && <CheckDetails routing={record?.routing} />}

                    {record && returnedLine(record) ? (
                      <div className="program-banner error ld-return-banner" role="note"><b>Returned.</b> {returnedLine(record)}</div>
                    ) : sentBack ? (
                      <div className="program-banner error ld-return-banner" role="note"><b>Sent back.</b> {sentBack} Fix it, then record OVCRED again.</div>
                    ) : (record?.next_step || batch.waiting_text) && (
                      <p className="ld-waiting"><span aria-hidden="true">◷</span> {batch.escalated_step ? batch.waiting_text : (record?.next_step ?? batch.waiting_text)}</p>
                    )}

                    {verified && (
                      <div className="ra-inline-form" role="group" aria-label="Download payroll register">
                        <span className="ld-muted">Download payroll register</span>
                        <button type="button" className="program-btn" disabled={busy !== null} onClick={registerPdf}>
                          {busy === 'register-pdf' ? 'Preparing…' : 'PDF'}
                        </button>
                        <button type="button" className="program-btn" disabled={busy !== null} onClick={registerCsv}>
                          {busy === 'register-csv' ? 'Downloading…' : 'CSV'}
                        </button>
                      </div>
                    )}
                    {!verified && <p className="ld-hint">Payroll register: available once the check is issued.</p>}

                    <div className="ra-payroll-totals">
                      <div className="ra-balance is-available"><span>Gross (amount paid)</span><b>{peso(run.totals.gross)}</b></div>
                      {legacy && <div className="ra-balance"><span>Recorded deductions</span><b>{peso(run.totals.recorded_deductions)}</b></div>}
                    </div>

                    {record?.routing && <RoutingTimeline routing={record.routing} />}

                    <div className="ra-table-scroll">
                      <table className="program-table ld-table">
                        <caption className="pa-sr-only">Payroll rows</caption>
                        <thead>
                          <tr>
                            <th scope="col">Name</th>
                            <th scope="col" className="num">Monthly honorarium</th>
                            <th scope="col">Computation</th>
                            <th scope="col" className="num">Gross</th>
                            {legacy && <th scope="col" className="num">Recorded deductions</th>}
                            {canChangeLine && <th scope="col"><span className="pa-sr-only">Actions</span></th>}
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((row) => (
                            <tr key={row.id}>
                              <td>
                                <div className="project-name">{row.name}</div>
                                <div className="project-code">{[row.position, row.category].filter(Boolean).join(' · ')}</div>
                              </td>
                              <td className="num">
                                <div>{peso(row.basic)}</div>
                                <div className="project-code">From the Special Order</div>
                              </td>
                              <td>{row.computation}</td>
                              <td className="num ld-amount">{peso(row.gross)}</td>
                              {legacy && <td className="num">{peso(row.recorded_deductions)}</td>}
                              {canChangeLine && (
                                <td><button type="button" className="program-btn sm" onClick={() => setEditingRow(row)} aria-label={`Change the PS line item of ${row.name}`}>Line item</button></td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {legacy && (
                      <p className="ld-muted">Recorded before deductions and allowances were removed; it stays as recorded.</p>
                    )}
                    {editable && (
                      <p className="ld-hint">The honorarium comes from the Special Order. If it is wrong, ask the Program Leader to correct the personnel record, then recompute.</p>
                    )}

                    {(editable || (record && (record.can_route || record.can_issue_check || record.can_back_to_draft || record.can_undo_step || record.can_cancel))) && (
                      <div className="ld-panel-actions ra-panel-actions">
                        {record?.can_cancel && (
                          <button type="button" className="program-btn danger" disabled={busy !== null || busyRecord} onClick={() => actions.cancel(record)}>Cancel payroll</button>
                        )}
                        {editable && (
                          <button type="button" className="program-btn" disabled={busy !== null} onClick={recompute}>{busy === 'compute' ? 'Computing…' : 'Recompute'}</button>
                        )}
                        {editable && missingPeople > 0 && psItems.length > 0 && (
                          <button type="button" className="program-btn" disabled={busy !== null || funds.blocked} onClick={prepare}>
                            Add {missingPeople} {missingPeople === 1 ? 'person' : 'people'} effective in this period
                          </button>
                        )}
                        {record?.can_undo_step && (
                          <button type="button" className="program-btn" disabled={busy !== null || busyRecord} onClick={() => actions.undoStep(record)}>Undo last office</button>
                        )}
                        {record?.can_back_to_draft && (
                          <button type="button" className="program-btn" disabled={busy !== null || busyRecord} onClick={() => actions.backToDraft(record)}>Send back to draft</button>
                        )}
                        {record?.can_route && (
                          <button type="button" className="program-btn primary" disabled={busy !== null || busyRecord || (record.workflow_status === 'draft' && (routeHeld || funds.blocked))} onClick={() => actions.route(record)}>
                            {record.workflow_status === 'draft'
                              ? `Start routing (${record.routing?.next_office_label ?? 'OVCRED'})`
                              : `Record ${record.routing?.next_office_label ?? 'next office'}`}
                          </button>
                        )}
                        {record?.can_issue_check && (
                          <button type="button" className="program-btn primary" disabled={busy !== null || busyRecord} onClick={() => actions.issueCheck(record)}>Enter check</button>
                        )}
                      </div>
                    )}
                    {record?.can_route && record.workflow_status === 'draft' && (
                      <p className="ld-hint">{funds.blocked
                        ? 'Routing can start once the first fund release is approved.'
                        : routeHeld
                          ? 'Fix the problems above before routing.'
                          : 'Print the payroll, then record the day OVCRED receives it. Offices follow in order: OVCRED, Budget, Accounting, Cashier.'}</p>
                    )}
                  </section>

                  {showDocuments && (
                    <section className="program-card">
                      <div className="program-card-head">
                        <div>
                          <div className="program-card-title">Payroll documents</div>
                        </div>
                      </div>
                      <DocumentList key={`${batch.id}#${refreshKey}`} type="payroll" id={batch.id} />
                      {editable && docs.some((doc) => Number(doc.uploaded_by?.id) === Number(user?.id)) && (
                        <OwnDocuments batchLabel={batch.reference} docs={docs.filter((doc) => Number(doc.uploaded_by?.id) === Number(user?.id))} onRemoved={(text) => { actions.setFeedback({ tone: 'ok', text }); reload(); }} onError={(text) => actions.setFeedback({ tone: 'error', text })} />
                      )}
                    </section>
                  )}
                </>
              )}
            </>
          )}
        </LoadState>

        {projectId && <PersonnelSection key={projectId} projectId={projectId} />}

        {projectId && (
          <AssistantRecordPanel projectId={projectId} target={open} refreshKey={refreshKey} actions={actions} onClose={() => update({ open: '' })} />
        )}
      </LoadState>

      {actions.dialog}
      {editingRow && (
        <RowDialog row={editingRow} psItems={psItems} onClose={() => setEditingRow(null)} onDone={(text) => { setEditingRow(null); actions.setFeedback({ tone: 'ok', text }); reload(); }} />
      )}
    </div>
  );
}

/**
 * Remove one of your own payroll documents while the batch is a draft or
 * returned, after a confirmation (the file is deleted for good).
 */
function OwnDocuments({ batchLabel, docs, onRemoved, onError }) {
  const [busy, setBusy] = useState(null);
  const [removing, setRemoving] = useState(null);

  async function remove(_reason, fail) {
    const doc = removing;
    setBusy(doc.id);
    try {
      await apiWrite('delete', ENDPOINTS.document(doc.id));
      setRemoving(null);
      onRemoved(`Removed ${doc.file_name}.`);
    } catch (error) {
      const message = errorText(error, 'Could not remove the document. Please try again.');
      fail({}, message);
      onError(message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="ra-own-docs">
      <span className="program-label">Remove a document you uploaded</span>
      <ul className="ld-doc-list">
        {docs.map((doc) => (
          <li key={doc.id} className="ld-doc">
            <div className="ld-doc-main"><b>{doc.file_name}</b></div>
            <div className="ld-doc-actions">
              <button type="button" className="program-btn sm danger" disabled={busy !== null} onClick={() => setRemoving(doc)}>{busy === doc.id ? 'Removing…' : 'Remove'}</button>
            </div>
          </li>
        ))}
      </ul>
      {removing && (
        <ConfirmDialog
          title="Remove this document?"
          body={`${removing.file_name} is removed from ${batchLabel ? `payroll ${batchLabel}` : 'this payroll'}. This cannot be undone.`}
          confirmLabel="Remove document"
          busyLabel="Removing…"
          danger
          busy={busy !== null}
          onClose={() => setRemoving(null)}
          onConfirm={remove}
        />
      )}
    </div>
  );
}

/**
 * Change one row's PS line item. The honorarium is shown read-only: it comes
 * from the Special Order (the server refuses any other amount).
 */
function RowDialog({ row, psItems, onClose, onDone }) {
  const [line, setLine] = useState(String(row.lib_category_id ?? psItems[0]?.id ?? ''));
  const [busy, setBusy] = useState(false);
  const problems = useSubmitErrors({ lib_category_id: line }, () => (
    line ? {} : { lib_category_id: 'Choose a Personal Services (PS) line item.' }
  ));
  const { errors } = problems;
  const months = Number(row.months) || 1;

  async function save(event) {
    event.preventDefault();
    if (busy || !problems.check()) return;
    setBusy(true);
    try {
      await apiWrite('patch', ENDPOINTS.payrollEntry(row.id), { lib_category_id: Number(line) });
      const name = psItems.find((item) => String(item.id) === line)?.name ?? 'the chosen line item';
      onDone(`${row.name}'s payroll row is now charged to ${name}.`);
    } catch (failure) {
      problems.fail(fieldErrors(failure), errorText(failure, 'Could not save. Please try again.'));
      setBusy(false);
    }
  }

  return (
    <div className="program-modal-overlay" role="presentation" onClick={() => { if (!busy) onClose(); }}>
      <form className="program-modal" role="dialog" aria-modal="true" aria-labelledby="ra-row-title" onClick={(event) => event.stopPropagation()} onSubmit={save} noValidate>
        <div className="program-modal-head">
          <div>
            <div className="program-modal-title" id="ra-row-title">Change PS line item</div>
            <div className="program-card-sub">{row.name}{row.position ? ` · ${row.position}` : ''} · {row.computation}</div>
          </div>
          <button type="button" className="program-icon-btn" onClick={onClose} aria-label="Close" disabled={busy}>×</button>
        </div>
        <div className="program-form-grid">
          <div className="program-field">
            <span className="program-label">Monthly honorarium, for {months} {months === 1 ? 'month' : 'months'}</span>
            <div><b>{peso(row.basic)}</b></div>
            <p className="ld-hint">From the Special Order</p>
          </div>
          <div className="program-field">
            <FormLabel htmlFor="ra-row-line" required>PS line item</FormLabel>
            <select id="ra-row-line" className="program-select" value={line} onChange={(event) => setLine(event.target.value)} disabled={busy} {...invalidProps('ra-row-line', errors.lib_category_id)}>
              {psItems.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
            <FieldError id="ra-row-line" message={errors.lib_category_id} />
          </div>
        </div>
        <ErrorSummary errors={errorList([['lib_category_id', 'ra-row-line', 'PS line item']], errors)} message={problems.message} attempt={problems.attempt} busy={busy} />
        <div className="program-modal-actions">
          <button type="button" className="program-btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="program-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </div>
  );
}
