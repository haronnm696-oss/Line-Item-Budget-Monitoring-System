import { Fragment, useEffect, useReducer, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { funderDialogReducer, funderSummary, initialFunderDialog, saveFunder } from '../../lib/funderDialog';
import { ENDPOINTS } from '../../api/endpoints';
import { apiGet, apiWrite } from '../../api/http';
import { errorText, fieldErrors } from '../../api/leader';
import { useApiData } from '../../lib/useApiData';
import { peso } from '../money';
import {
  AMOUNT_FIELDS, CATEGORY_OPTIONS, amountsEdited, COST_TYPE_OPTIONS, LIMITS, OTHER, PAID_OPTIONS, afterLineItemSave, anotherShortcutHint,
  chosenGroups, computeLineItem, duplicateLineItemForm, firstEmptyField, groupLists, groupOptions, initialLineItemForm, lineItemBody,
  lineItemChanges, lineItemErrors, lineItemKeyAction, lineItemLabels, lineItemSummary, periodsField, rateUnit, sameClassification,
  subgroupOptions, withCategory, withGroupChoice, withRatePeriod,
} from '../../lib/lineItemForm';
import { leadingCountHint } from '../../lib/lineItemComputation';
import { durationInWords, grantFieldError, periodErrors } from '../../lib/projectAgreement';
import { CODE_CHECK_DELAY_MS, codeCheckMessage, codeKey, counterpartPreview, moreDetailsFilled, projectSubtitle, visibleErrors } from '../../lib/projectForm';
import { amountFromPercent, percentError, percentFromAmount } from '../../lib/releasePlan';
import { moneyError, moneyNumber, moneyText } from '../../lib/moneyInput';
import { DATE_BOUNDS, dateRangeError } from '../../lib/dateRange';
import MoneyInput from '../MoneyInput';
import FormField, { RequiredMark, RequiredNote } from '../FormField';
import ErrorSummary from '../ErrorSummary';
import { errorList, fieldRows, generalMessage, invalidProps } from '../../lib/formErrors';
import { issuesByField } from '../../lib/libIssues';
import { useSubmitErrors } from '../../lib/useSubmitErrors';
import SectionHead from '../SectionHead';
import { moneyLockHint } from '../../lib/libStatus';
import { leaderChoices } from '../../lib/leaderRule';
import { CLOSED_KEYS } from '../../lib/projectStatus';
import { createSubmitGuard } from '../../lib/submitGuard';
import { projectCreateConfirm } from '../../lib/confirmSummaries';
import ConfirmDialog from '../assistant/ConfirmDialog';

/*
 * Program Leader project set-up dialogs (New project, Edit details, line
 * items, releases). The server (ProjectSetupService) enforces every rule and
 * writes one audit entry per change; the checks here only give early,
 * clear messages.
 */


// Open dialogs, innermost last: Escape closes only the top one.
const openDialogs = [];

/** `subtitle` (optional): one grey line under the title, cut with an ellipsis (full text on hover). */
export function Dialog({ title, subtitle = null, labelId, busy, onClose, className = '', children }) {
  const panelRef = useRef(null);
  const latest = useRef({ busy, onClose });
  useEffect(() => { latest.current = { busy, onClose }; });

  useEffect(() => {
    panelRef.current?.querySelector('input, select, textarea, button:not(.program-icon-btn)')?.focus();
  }, []);

  // Escape is handled on the document, not the overlay: after a save the
  // focused form can unmount, leaving focus on <body> outside the dialog.
  useEffect(() => {
    const token = {};
    openDialogs.push(token);
    function onKeyDown(event) {
      if (event.key !== 'Escape' || openDialogs[openDialogs.length - 1] !== token) return;
      if (latest.current.busy) return;
      event.preventDefault();
      latest.current.onClose();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      openDialogs.splice(openDialogs.indexOf(token), 1);
    };
  }, []);

  return (
    <div
      className={`program-modal-overlay${className ? ` ${className}-overlay` : ''}`}
      onClick={busy ? undefined : onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelId}
    >
      <div ref={panelRef} className={`program-modal${className ? ` ${className}` : ''}`} onClick={(event) => event.stopPropagation()}>
        <div className="program-modal-head">
          {subtitle ? (
            <div className="program-modal-heading">
              <div className="program-modal-title" id={labelId}>{title}</div>
              <div className="program-card-sub program-modal-sub" title={subtitle}>{subtitle}</div>
            </div>
          ) : (
            <div className="program-modal-title" id={labelId}>{title}</div>
          )}
          <button type="button" className="program-icon-btn" onClick={onClose} aria-label="Close" disabled={busy}>×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Label + control + error, wired for screen readers (the shared FormField). */
export function Field({ children, ...props }) {
  return <FormField {...props}>{children}</FormField>;
}

/**
 * Runs a write: busy state, server field errors, or a general message
 * (`failText`; a server error never shows the server's own text). On a
 * failure the dialog stays open, so what was typed is kept. One save at a
 * time (lib/submitGuard): a second Enter or click while saving is ignored.
 * `onDone` replaces `onSaved` for one call (e.g. "Save and add another").
 * `onFail(fieldErrors, message)` hears of a failure (useSubmitErrors' `fail`).
 */
export function useSave(onSaved, { failText = 'Could not save. Please try again.', onFail } = {}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [serverErrors, setServerErrors] = useState({});
  const guard = useRef(null);
  guard.current ??= createSubmitGuard();

  async function save(method, url, body, okText, onDone = onSaved) {
    if (!guard.current.start()) return;
    setBusy(true);
    setError('');
    setServerErrors({});
    let data;
    try {
      data = await apiWrite(method, url, body);
    } catch (failure) {
      setServerErrors(fieldErrors(failure));
      setError(errorText(failure, failText));
      onFail?.(fieldErrors(failure), errorText(failure, failText));
      setBusy(false);
      guard.current.finish();
      return;
    }
    // Clear busy on success too: a dialog that stays open after saving must
    // not be left with its buttons disabled.
    setBusy(false);
    guard.current.finish();
    onDone(data?.message ?? okText, data);
  }

  return { busy, error, serverErrors, save };
}

// ------------------------------------------------------------------ project

/**
 * New project (mode "create") or Edit details (mode "edit": funder, funder
 * reference, period, total budget, Project Leader). Both carry the optional
 * fields from the Memorandum of Agreement (MOA_FIELDS).
 */
/**
 * Printed on R&D Form B, editable per project (all optional): the Monitoring
 * Agency (blank = the funder's name) and the four signatories, whose name and
 * position print under blank signature lines. Never hard-coded.
 */
const FORM_B_SIGNATORIES = [
  ['reviewed_by', 'Reviewed by'],
  ['funds_certified_by', 'Certified Funds Available'],
  ['recommending_approval', 'Recommending Approval'],
  ['approved_by', 'Approved'],
];
const MOA_FIELDS = ['moa_number', 'moa_date', 'rd_committee_approved_date', 'fund_source'];
const GRANT_LABEL = 'Grant from the funder (₱)';
const MOA_LIMITS = { moa_number: 100, fund_source: 255 };
const FORM_B_FIELDS = ['implementing_agency_name', 'monitoring_agency', ...FORM_B_SIGNATORIES.flatMap(([prefix]) => [`${prefix}_name`, `${prefix}_position`])];
/**
 * Printed on purchase requests (MSU Purchase Request form), all optional:
 * Requested by always prints the project's Project Leader, so only its
 * position is set here; Noted by and Approved by have a name and position.
 */
const PR_SIGNATORIES = [
  ['pr_requested_by', 'Requested by', false],
  ['pr_noted_by', 'Noted by', true],
  ['pr_approved_by', 'Approved by', true],
];
const PR_FIELDS = PR_SIGNATORIES.flatMap(([prefix, , named]) => [...(named ? [`${prefix}_name`] : []), `${prefix}_position`]);
const PRINT_FIELDS = [...FORM_B_FIELDS, ...PR_FIELDS];
const signatoryRows = ([prefix, label, named = true]) => [...(named ? [[`${prefix}_name`, `${label}: name`]] : []), [`${prefix}_position`, `${label}: position`]];
// The error summary's lines, in the dialog's field order.
const PROJECT_FIELD_ROWS = fieldRows('ps-', [
  ['title', 'Project title'],
  ['code', 'Project code'],
  ['project_leader_id', 'Project Leader'],
  ['funding_agency_id', 'Funder'],
  ['total_approved_budget', 'Total budget (₱)'],
  ['funding_agency_amount', GRANT_LABEL],
  ['start_date', 'Start date'],
  ['end_date', 'End date'],
  ['funder_reference', 'Funder reference'],
  ['moa_number', 'MOA number'],
  ['moa_date', 'MOA date'],
  ['rd_committee_approved_date', "Approved by the funder's R&D committee"],
  ['fund_source', 'Fund source'],
  ['implementing_agency_name', 'Implementing Agency'],
  ['monitoring_agency', 'Monitoring agency'],
  ...FORM_B_SIGNATORIES.flatMap(signatoryRows),
  ...PR_SIGNATORIES.flatMap(signatoryRows),
]);

const PROJECT_SAVE_ERROR ='The project could not be saved. Please try again; if it keeps failing, tell the system administrator.';

/**
 * `footerLink` (optional, { to, state? }): an "Open project page →" link on
 * the left of the footer. Only the Projects list passes it; the project page
 * itself does not.
 */
export function ProjectFormDialog({ mode, projectId = null, project = null, setup = null, footerLink = null, onClose, onSaved }) {
  const creating = mode === 'create';
  // Edit: "{code} · {title}" under the heading, so it is clear which project is open.
  const projectLine = creating ? null : projectSubtitle(project);
  const options = useApiData(ENDPOINTS.programProjectOptions);
  const funders = options.data?.funders ?? [];
  const leaders = options.data?.leaders ?? [];
  const [form, setForm] = useState({
    title: '',
    code: '',
    funding_agency_id: setup?.funding_agency_id ? String(setup.funding_agency_id) : '',
    funder_reference: setup?.funder_reference ?? '',
    start_date: setup?.start_date ?? '',
    end_date: setup?.end_date ?? '',
    total_approved_budget: setup?.total_budget ? moneyText(setup.total_budget) : '',
    project_leader_id: setup?.project_leader_id ? String(setup.project_leader_id) : '',
    ...Object.fromEntries(MOA_FIELDS.map((key) => [key, setup?.agreement?.[key] ?? ''])),
    // The funder's grant per the MOA (projects.funding_agency_amount); blank = not entered.
    funding_agency_amount: setup?.funder_grant ? moneyText(setup.funder_grant) : '',
    ...Object.fromEntries(FORM_B_FIELDS.map((key) => [key, setup?.form_b?.[key] ?? ''])),
    ...Object.fromEntries(PR_FIELDS.map((key) => [key, setup?.purchase_request?.[key] ?? ''])),
  });
  // Field errors show only after the first Create project / Save click, then live.
  const [submitted, setSubmitted] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Fields changed since the last save: their server error is hidden.
  const [edited, setEdited] = useState({});
  const { busy, error, serverErrors, save } = useSave(onSaved, { failText: PROJECT_SAVE_ERROR });
  // New project: the body waiting on the Review → Confirm step (null: the form is shown).
  const [review, setReview] = useState(null);
  // The LIB was checked against these two: locked while Submitted / Approved (lib/libStatus.js).
  const moneyLock = moneyLockHint(setup?.lib);
  const errors = visibleErrors({ submitted, local: submitted ? validate() : {}, server: serverErrors, edited });
  const duration = durationInWords(form.start_date, form.end_date);
  const counterpart = counterpartPreview(form.total_approved_budget, form.funding_agency_amount);
  const moreKeys = ['funder_reference', ...MOA_FIELDS, ...(creating ? [] : PRINT_FIELDS)];
  // "More details" starts open in Edit when a field inside is already filled.
  const [moreOpen, setMoreOpen] = useState(() => moreDetailsFilled(form, {}, moreKeys));
  const moreShown = moreOpen || moreDetailsFilled(form, errors, moreKeys);
  const leaderRows = leaderChoices(leaders, {
    projectId,
    selectedId: form.project_leader_id,
    // Only a completed or terminated project frees the leader (For closeout still counts).
    projectActive: !CLOSED_KEYS.includes(setup?.status_key),
  });
  const someLeaderGreyed = leaderRows.some((leader) => leader.disabled);
  const set = (key) => (event) => { setForm({ ...form, [key]: event.target.value }); setEdited({ ...edited, [key]: true }); };
  // New project: ~300 ms after typing stops, the code is checked against every
  // project (GET code-check). A failed check shows nothing; the create rule decides.
  const [codeCheck, setCodeCheck] = useState({ key: '', message: null });
  const typedKey = codeKey(form.code);
  useEffect(() => {
    if (!creating || !typedKey) return undefined;
    let alive = true;
    const timer = window.setTimeout(() => {
      apiGet(ENDPOINTS.programProjectCodeCheck(typedKey))
        .then((result) => { if (alive) setCodeCheck({ key: typedKey, message: codeCheckMessage(result) }); })
        .catch(() => { if (alive) setCodeCheck({ key: typedKey, message: null }); });
    }, CODE_CHECK_DELAY_MS);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [creating, typedKey]);
  // Only the answer for the code as it is now (an older answer never shows).
  const duplicateCode = creating && codeCheck.key === typedKey ? codeCheck.message : null;
  const codeError = errors.code || duplicateCode || undefined;

  /** The dialog's own checks (the server checks again). */
  function validate() {
    const next = {};
    if (creating && !form.title.trim()) next.title = 'Enter the project title.';
    if (creating && !form.code.trim()) next.code = 'Enter the project code.';
    if (!form.funding_agency_id) next.funding_agency_id = 'Choose the funder.';
    Object.assign(next, periodErrors(form.start_date, form.end_date));
    for (const key of ['moa_date', 'rd_committee_approved_date']) {
      const rangeError = dateRangeError(form[key]);
      if (rangeError) next[key] = rangeError;
    }
    for (const [key, limit] of Object.entries(MOA_LIMITS)) {
      if (String(form[key] ?? '').trim().length > limit) next[key] = `Use ${limit} characters or fewer.`;
    }
    const budgetError = moneyError(form.total_approved_budget, { positive: true });
    if (budgetError) next.total_approved_budget = budgetError;
    else if (setup && moneyNumber(form.total_approved_budget) < Number(setup.allocated)) {
      next.total_approved_budget = `The total budget cannot be less than the line items already allocated (${peso(setup.allocated)}).`;
    }
    // The grant from the funder (per MOA) is required (not checked while the LIB locks it).
    if (!moneyLock) {
      const grantError = grantFieldError(form.funding_agency_amount, budgetError ? null : form.total_approved_budget);
      if (grantError) next.funding_agency_amount = grantError;
    }
    if (!form.project_leader_id) next.project_leader_id = 'Choose the Project Leader.';
    for (const key of PRINT_FIELDS) {
      if (String(form[key] ?? '').trim().length > 255) next[key] = 'Use 255 characters or fewer.';
    }
    return next;
  }

  function submit(event) {
    event.preventDefault();
    setAttempt(attempt + 1);
    setSubmitted(true);
    if (Object.keys(validate()).length) return;
    setEdited({});

    const body = {
      funding_agency_id: Number(form.funding_agency_id),
      funder_reference: form.funder_reference.trim() || null,
      start_date: form.start_date,
      end_date: form.end_date,
      total_approved_budget: moneyNumber(form.total_approved_budget),
      project_leader_id: Number(form.project_leader_id),
      ...Object.fromEntries(MOA_FIELDS.map((key) => [key, String(form[key] ?? '').trim() || null])),
      funding_agency_amount: moneyNumber(form.funding_agency_amount),
    };
    // Locked: not sent, so they never change (the server refuses a change too).
    if (moneyLock) {
      delete body.total_approved_budget;
      delete body.funding_agency_amount;
    }
    if (creating) {
      // Review → Confirm: the summary first; "Create project" there saves.
      setReview({ ...body, title: form.title.trim(), code: form.code.trim() });
    } else {
      const printed = Object.fromEntries(PRINT_FIELDS.map((key) => [key, String(form[key] ?? '').trim() || null]));
      save('patch', ENDPOINTS.programProject(projectId), { ...body, ...printed }, 'Project details saved.');
    }
  }

  const text = (key, label, type = 'text', extra = {}) => (
    <Field id={`ps-${key}`} label={label} error={errors[key]} {...extra}>
      {(a11y) => (type === 'money'
        ? <MoneyInput {...a11y} value={form[key]} disabled={busy} readOnly={extra.locked} onChange={set(key)} />
        : <input {...a11y} className="program-input" type={type} value={form[key]} disabled={busy} onChange={set(key)} autoComplete={extra.autoComplete} {...(type === 'date' ? DATE_BOUNDS : {})} />)}
    </Field>
  );

  return (
    <Dialog title={creating ? 'New project' : 'Edit project details'} subtitle={projectLine} labelId="ps-project-title" busy={busy} onClose={onClose}>
      <form className="pu-form" onSubmit={submit} noValidate>
        <RequiredNote />
        {options.status === 'error' && <div className="program-banner error" role="alert">Could not load funders and Project Leaders. Close and try again.</div>}
        <section className="ps-section" aria-labelledby="ps-sec-project">
          <SectionHead id="ps-sec-project" step={1}>Project</SectionHead>
          <div className="program-form-grid">
            {creating && text('title', 'Project title', 'text', { full: true, required: true })}
            {/* autoComplete off: no browser history list. A duplicate code shows here but never blocks Create project. */}
            {creating && text('code', 'Project code', 'text', { required: true, hint: 'For example RP-2026-010', autoComplete: 'off', error: codeError })}
            <Field
              id="ps-project_leader_id"
              label="Project Leader"
              required
              full={!creating}
              error={errors.project_leader_id}
              hint={someLeaderGreyed ? 'A Project Leader leads one active project at a time; people who already lead one are greyed.' : undefined}
            >
              {(a11y) => (
                <select {...a11y} className="program-select" value={form.project_leader_id} disabled={busy || options.status !== 'ready'} onChange={set('project_leader_id')}>
                  <option value="">{options.status === 'loading' ? 'Loading…' : 'Choose a Project Leader'}</option>
                  {/* One active project per Project Leader: people leading another active project are greyed, with it. */}
                  {leaderRows.map((leader) => (
                    <option key={leader.id} value={leader.id} disabled={leader.disabled}>{leader.label}</option>
                  ))}
                </select>
              )}
            </Field>
          </div>
        </section>

        <section className="ps-section" aria-labelledby="ps-sec-funding">
          <SectionHead id="ps-sec-funding" step={2}>Funding</SectionHead>
          <div className="program-form-grid">
            <Field id="ps-funding_agency_id" label="Funder" required full error={errors.funding_agency_id}>
              {(a11y) => (
                <select {...a11y} className="program-select" value={form.funding_agency_id} disabled={busy || options.status !== 'ready'} onChange={set('funding_agency_id')}>
                  <option value="">{options.status === 'loading' ? 'Loading…' : 'Choose a funder'}</option>
                  {funders.map((funder) => <option key={funder.id} value={funder.id}>{funder.acronym ? `${funder.acronym} · ${funder.name}` : funder.name}</option>)}
                </select>
              )}
            </Field>
            {text('total_approved_budget', 'Total budget (₱)', 'money', moneyLock ? { locked: true, hint: moneyLock } : { required: true })}
            {text('funding_agency_amount', GRANT_LABEL, 'money', moneyLock ? { locked: true, hint: moneyLock } : { required: true, hint: 'Per the MOA.' })}
          </div>
          <div aria-live="polite">
            {counterpart && !counterpart.over && (
              <div className="ps-counterpart" role="status">
                <span>MSU counterpart <span className="ps-muted">(computed)</span></span>
                <b>{peso(counterpart.amount)}</b>
              </div>
            )}
            {counterpart?.over && !errors.funding_agency_amount && (
              <p className="program-error ps-over">Grant is more than the total budget</p>
            )}
          </div>
        </section>

        <section className="ps-section" aria-labelledby="ps-sec-schedule">
          <SectionHead id="ps-sec-schedule" step={3}>Schedule</SectionHead>
          <div className="program-form-grid">
            {text('start_date', 'Start date', 'date', { required: true })}
            {text('end_date', 'End date', 'date', { required: true, hint: duration ? `Duration: ${duration}` : 'After the start date.' })}
          </div>
        </section>

        <section className="ps-more">
          <button
            type="button"
            className="ps-more-toggle"
            aria-expanded={moreShown}
            aria-controls="ps-more-body"
            onClick={() => setMoreOpen(!moreShown)}
          >
            <span className="ps-more-chevron" aria-hidden="true">{moreShown ? '▾' : '▸'}</span>
            <span className="ps-more-title">More details</span>
            <span className="ps-muted">Funder reference, MOA number and date, R&amp;D committee date, fund source — optional</span>
          </button>
          {moreShown && (
            <div className="ps-more-body" id="ps-more-body">
              <div className="program-form-grid">
                {text('funder_reference', 'Funder reference', 'text', { full: true })}
                {text('moa_number', 'MOA number')}
                {text('moa_date', 'MOA date', 'date')}
                {text('rd_committee_approved_date', "Approved by the funder's R&D committee", 'date')}
                {text('fund_source', 'Fund source', 'text', { full: true, hint: 'For example MOST-BARMM GAAB 2024 Program Funds. Printed on Form B as "Chargeable against …".' })}
              </div>
              {!creating && (
                <fieldset className="ps-formb">
                  <legend>Printed on Form B <span className="pu-hint">(optional)</span></legend>
                  <div className="program-form-grid">
                    {text('implementing_agency_name', 'Implementing Agency', 'text', {
                      full: true,
                      hint: `For example MSU-Main. Leave blank to print ${setup?.labels?.implementing_agency || 'the default implementing agency'}.`,
                    })}
                    {text('monitoring_agency', 'Monitoring agency', 'text', { full: true, hint: "Leave blank to print the funder's name." })}
                    {FORM_B_SIGNATORIES.map(([prefix, label]) => (
                      <Fragment key={prefix}>
                        {text(`${prefix}_name`, `${label}: name`)}
                        {text(`${prefix}_position`, `${label}: position`)}
                      </Fragment>
                    ))}
                  </div>
                </fieldset>
              )}
              {!creating && (
                <fieldset className="ps-formb">
                  <legend>Printed on purchase requests <span className="pu-hint">(optional)</span></legend>
                  <p className="pu-hint">Requested by always prints the project's Project Leader. Names and positions print under blank signature lines; blank ones stay blank.</p>
                  <div className="program-form-grid">
                    {PR_SIGNATORIES.map(([prefix, label, named]) => (
                      <Fragment key={prefix}>
                        {named
                          ? text(`${prefix}_name`, `${label}: name`)
                          : <Field id={`ps-${prefix}_name`} label={`${label}: name`} hint="The Project Leader chosen above">{(a11y) => <input {...a11y} className="program-input" value={leaders.find((leader) => String(leader.id) === String(form.project_leader_id))?.name ?? ''} readOnly disabled />}</Field>}
                        {text(`${prefix}_position`, `${label}: position`)}
                      </Fragment>
                    ))}
                  </div>
                </fieldset>
              )}
            </div>
          )}
        </section>
        <ErrorSummary errors={errorList(PROJECT_FIELD_ROWS, errors)} message={generalMessage(error, serverErrors)} attempt={attempt} busy={busy} />
        <div className="program-modal-actions">
          {footerLink && (
            <Link className="ps-footer-link" to={footerLink.to} state={footerLink.state}>
              Open project page <span aria-hidden="true">→</span>
            </Link>
          )}
          <button type="button" className="program-btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="program-btn primary" disabled={busy}>{busy ? 'Saving…' : creating ? 'Review project' : 'Save details'}</button>
        </div>
      </form>
      {review && (
        <ConfirmDialog
          {...projectCreateConfirm(form, { funders, leaders })}
          onClose={() => setReview(null)}
          onConfirm={() => {
            const body = review;
            setReview(null);
            // Errors show on the form (the fields stay as typed).
            save('post', ENDPOINTS.programProjects, body, 'Project created.');
          }}
        />
      )}
    </Dialog>
  );
}

// ------------------------------------------------------------------ line items

/** An input with a unit inside it ("₱", "₱ per month", "months"). */
function Affixed({ prefix, suffix, children }) {
  return (
    <div className={`li-affix${prefix ? ' has-prefix' : ''}${suffix ? ' has-suffix' : ''}`}>
      {prefix && <span className="li-affix-prefix" aria-hidden="true">{prefix}</span>}
      {children}
      {suffix && <span className="li-affix-suffix" aria-hidden="true">{suffix}</span>}
    </div>
  );
}

/**
 * Add (item null) or edit a line item, R&D Form B style; one component,
 * only the title changes. Classification (category, cost type, expense
 * group, optional sub-group) then the item and its amount: the funder share
 * is ALWAYS quantity × rate × periods (lib/lineItemForm; the server
 * computes it again), plus the optional implementing agency counterpart.
 * `setup` comes from GET /projects/:id/lib (total budget, allocated, grant,
 * locks, labels, the standard expense groups). Used by the Project Leader,
 * who prepares the LIB while it is Draft or Returned.
 *
 * Adding is built for many items in a row: "Save and add another"
 * (Ctrl/Cmd+Enter; shown when `onSavedAnother` is given) saves, keeps the
 * classification, clears the item fields and stays open; Enter = Add.
 * `copyOf` (Duplicate) opens Add with that item's values and " (copy)"
 * added to the name; nothing is saved until Add.
 */
export function LineItemDialog({ projectId, item = null, copyOf = null, setup, onClose, onSaved, onSavedAnother = null }) {
  const editing = Boolean(item);
  const canAddAnother = !editing && Boolean(onSavedAnother);
  const saved = item ?? copyOf; // the saved group / sub-group stays among the options
  const used = editing && setup.used_line_items.includes(item.id);
  const amountLocked = editing && setup.allocations_locked;
  const lists = groupLists(setup);
  const words = lineItemLabels(setup.labels);
  const [start] = useState(() => (copyOf && !editing ? duplicateLineItemForm(copyOf, lists) : initialLineItemForm(item, lists)));
  const [form, setForm] = useState(start.form);
  const [flash, setFlash] = useState('');
  const [kept, setKept] = useState(null); // the classification carried over by "Save and add another"
  const [focus, setFocus] = useState(() => ({ field: firstEmptyField(start.form), tick: 0 }));
  const [pending, setPending] = useState(''); // 'another' while that button's save runs
  const computed = computeLineItem(form);
  const summary = lineItemSummary(computed, setup, item);
  // Locked or left alone on an edit: the amount fields are not sent, so they are not checked.
  const keepAmounts = editing && (amountLocked || !amountsEdited(form, start.form));
  const amounts = AMOUNT_FIELDS.map((key) => form[key]).join('|');
  const problems = useSubmitErrors({
    ...form,
    expense_group: `${form.group_choice}|${form.group_other}`,
    expense_subgroup: `${form.subgroup_choice}|${form.subgroup_other}`,
    funder_amount: amounts,
    allocated_amount: amounts,
  }, () => {
    const next = lineItemErrors(form, computed, summary, words);
    if (keepAmounts) for (const key of [...AMOUNT_FIELDS, 'funder_amount']) delete next[key];
    return next;
  });
  const { errors } = problems;
  const { busy, save } = useSave(onSaved, { onFail: problems.fail });
  const groups = groupOptions(form.category_type, lists, saved?.group);
  const subgroups = subgroupOptions(chosenGroups(form).group, lists, saved?.subgroup);
  const periods = periodsField(form.rate_period);
  // Fix (a line item marked red in Form B): what needs fixing, under its
  // field, until that field is changed. Placed by the SAVED "Paid", so a
  // one-time item's periods issue stays under Paid.
  const savedIssues = editing ? issuesByField(item.issues, { periodsShown: Boolean(periodsField(start.form.rate_period)) }) : {};
  const issueFor = (key) => (form[key] === start.form[key] ? savedIssues[key] ?? null : null);
  const budgetError = errors.funder_amount ?? errors.allocated_amount;
  const classificationKept = canAddAnother && sameClassification(form, kept);
  const errorLines = errorList([
    ['category_type', `ps-li-category-${form.category_type}`, 'Category'],
    ['cost_type', 'ps-li-cost_type', 'Cost type'],
    ['expense_group', form.group_choice === OTHER ? 'ps-li-group_other' : 'ps-li-expense_group', 'Expense group'],
    ['expense_subgroup', form.subgroup_choice === OTHER ? 'ps-li-subgroup_other' : 'ps-li-expense_subgroup', 'Sub-group'],
    ...fieldRows('ps-li-', [['line_item_name', 'Item'], ['quantity', 'Quantity'], ['rate', 'Rate'], ['rate_period', 'Paid']]),
    ...(periods ? [['periods', 'ps-li-periods', periods.label]] : []),
    ['implementing_agency_amount', 'ps-li-implementing_agency_amount', words.counterpartField],
    // The computed amount is too much (or the budget is not set): the rate is where it changes.
    ['funder_amount', 'ps-li-rate', 'Rate'],
    ['allocated_amount', 'ps-li-rate', 'Rate'],
  ], errors);

  // The first empty required field when the dialog opens; Item after "Save and add another".
  useEffect(() => {
    document.getElementById(`ps-li-${focus.field}`)?.focus();
  }, [focus]);

  // "✓ Saved: …" shows for a few seconds.
  useEffect(() => {
    if (!flash) return undefined;
    const timer = window.setTimeout(() => setFlash(''), 4000);
    return () => window.clearTimeout(timer);
  }, [flash]);

  const set = (key) => (event) => setForm({ ...form, [key]: event.target.value });

  /** Add / Save (another = false) or "Save and add another". */
  function run(another) {
    if (busy || !problems.check()) return;

    const body = lineItemBody(form);
    if (!editing) {
      setFlash('');
      if (!(another && canAddAnother)) {
        setPending('');
        save('post', ENDPOINTS.lineItems(projectId), body, 'Line item added.');
        return;
      }
      setPending('another');
      // On a failure useSave shows the error and the form keeps every value.
      save('post', ENDPOINTS.lineItems(projectId), body, 'Line item added.', (message, data) => {
        const after = afterLineItemSave(form, { ok: true, another: true, name: body.line_item_name });
        setForm(after.form);
        problems.reset();
        setKept(after.form);
        setFlash(after.flash);
        setPending('');
        setFocus((current) => ({ field: 'line_item_name', tick: current.tick + 1 }));
        onSavedAnother(message, data);
      });
      return;
    }
    const changes = lineItemChanges(body, item, { amountLocked: keepAmounts });
    if (Object.keys(changes).length === 0) { onClose(); return; }
    save('patch', ENDPOINTS.lineItem(item.id), changes, 'Line item saved.');
  }

  function submit(event) {
    event.preventDefault();
    run(false);
  }

  // Enter in a single-line field = Add; Ctrl/Cmd+Enter = Save and add another.
  function keyDown(event) {
    const action = lineItemKeyAction(event, { adding: canAddAnother });
    if (!action) return;
    event.preventDefault();
    run(action === 'another');
  }

  const platform = typeof navigator === 'undefined' ? '' : (navigator.userAgentData?.platform ?? navigator.platform ?? '');

  // A group select: the standard names (and a saved one), then "Other…".
  const select = (a11y, value, onChange, options, placeholder) => (
    <select {...a11y} className="program-select" value={value} disabled={busy} onChange={onChange}>
      <option value="">{placeholder}</option>
      {options.map((option) => <option key={option} value={option}>{option}</option>)}
      <option value={OTHER}>Other…</option>
    </select>
  );
  // With "Other…" chosen, the text field is the wrong one, not the select.
  const selectA11y = (a11y, choice) => (choice === OTHER ? { id: a11y.id } : a11y);
  const otherText = (a11y, key, label) => (
    <input
      {...a11y}
      id={`ps-li-${key}`}
      className="program-input li-other"
      aria-label={label}
      maxLength={LIMITS.other}
      value={form[key]}
      disabled={busy}
      onChange={set(key)}
      placeholder="Type it as on Form B"
    />
  );
  const whole = (key, label, max, extra = {}) => (
    <Field id={`ps-li-${key}`} label={label} required error={errors[key]} hint={extra.hint} issue={issueFor(key)}>
      {(a11y) => (
        <Affixed suffix={extra.suffix}>
          <input
            {...a11y}
            className="program-input"
            inputMode="numeric"
            maxLength={String(max).length}
            value={form[key]}
            disabled={busy || amountLocked}
            onChange={set(key)}
          />
        </Affixed>
      )}
    </Field>
  );

  return (
    <Dialog title={editing ? 'Edit line item' : 'Add line item'} labelId="ps-line-title" busy={busy} onClose={onClose} className="li-dialog">
      <form className="pu-form li-form" onSubmit={submit} onKeyDown={keyDown} noValidate>
        <RequiredNote />
        {canAddAnother && (
          <div aria-live="polite">{flash && <div className="program-banner ok li-saved">{flash}</div>}</div>
        )}
        {start.notice && <div className="program-banner" role="note"><span aria-hidden="true">ⓘ </span>{start.notice}</div>}

        <section className="li-section" aria-labelledby="li-classification">
          <h3 className="li-section-label" id="li-classification">
            Classification{classificationKept && <span className="li-kept"> (kept)</span>}
          </h3>
          <div className="li-grid">
            <fieldset className="li-seg li-span-all" disabled={busy || used} aria-describedby={errors.category_type ? 'ps-li-category-error' : (used ? 'ps-li-category-hint' : undefined)}>
              <legend className="program-label">Category<RequiredMark /></legend>
              <div className="li-seg-options">
                {CATEGORY_OPTIONS.map((option) => (
                  <label key={option.value} className={`li-seg-option${form.category_type === option.value ? ' is-on' : ''}`}>
                    <input
                      id={`ps-li-category-${option.value}`}
                      {...invalidProps('ps-li-category', errors.category_type)}
                      type="radio"
                      name="li-category"
                      value={option.value}
                      checked={form.category_type === option.value}
                      onChange={() => setForm(withCategory(form, option.value, lists, saved?.group))}
                    />
                    <b>{option.value}</b><span>{option.label}</span>
                  </label>
                ))}
              </div>
              {used && !errors.category_type && <p className="pu-hint" id="ps-li-category-hint">In use: the category cannot change.</p>}
              {errors.category_type && <p className="program-error" id="ps-li-category-error">{errors.category_type}</p>}
            </fieldset>
            <Field id="ps-li-cost_type" label="Cost type" required error={errors.cost_type}>
              {(a11y) => (
                <select {...a11y} className="program-select" value={form.cost_type} disabled={busy} onChange={set('cost_type')}>
                  {COST_TYPE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              )}
            </Field>
            <Field id="ps-li-expense_group" label="Expense group" required error={errors.expense_group}>
              {(a11y) => (
                <>
                  {select(selectA11y(a11y, form.group_choice), form.group_choice, (event) => setForm(withGroupChoice(form, event.target.value, lists, saved?.subgroup)), groups, 'Choose a group')}
                  {form.group_choice === OTHER && otherText(a11y, 'group_other', 'Expense group (other)')}
                </>
              )}
            </Field>
            <Field id="ps-li-expense_subgroup" label="Sub-group" optional error={errors.expense_subgroup}>
              {(a11y) => (
                <>
                  {select(selectA11y(a11y, form.subgroup_choice), form.subgroup_choice, set('subgroup_choice'), subgroups, 'None')}
                  {form.subgroup_choice === OTHER && otherText(a11y, 'subgroup_other', 'Sub-group (other)')}
                </>
              )}
            </Field>
          </div>
        </section>

        <section className="li-section" aria-labelledby="li-item-amount">
          <h3 className="li-section-label" id="li-item-amount">Item and amount</h3>
          <div className="li-grid">
            <Field id="ps-li-line_item_name" label="Item" required error={errors.line_item_name} issue={issueFor('line_item_name')} className="li-span-all" hint={leadingCountHint(form.line_item_name) ?? 'For example Project Leader, Laptop or Bond paper'}>
              {(a11y) => <input {...a11y} className="program-input" maxLength={LIMITS.name} value={form.line_item_name} disabled={busy} onChange={set('line_item_name')} />}
            </Field>
            {whole('quantity', 'Quantity', LIMITS.quantity)}
            <Field id="ps-li-rate" label={<>Rate<span className="pa-sr-only"> ({rateUnit(form.rate_period)})</span></>} required error={errors.rate} issue={issueFor('rate')}>
              {(a11y) => (
                <Affixed suffix={rateUnit(form.rate_period)}>
                  <MoneyInput {...a11y} {...(budgetError && !errors.rate ? invalidProps('ps-li-budget', budgetError) : {})} value={form.rate} disabled={busy || amountLocked} onChange={set('rate')} />
                </Affixed>
              )}
            </Field>
            <Field id="ps-li-rate_period" label="Paid" required error={errors.rate_period} issue={issueFor('rate_period')}>
              {(a11y) => (
                <select {...a11y} className="program-select" value={form.rate_period} disabled={busy || amountLocked} onChange={(event) => setForm(withRatePeriod(form, event.target.value))}>
                  {PAID_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              )}
            </Field>
            {periods && whole('periods', periods.label, LIMITS.periods, { suffix: periods.unit })}
            <Field id="ps-li-implementing_agency_amount" label={words.counterpartField} optional error={errors.implementing_agency_amount} hint={words.counterpartHint} className="li-span-2">
              {(a11y) => (
                <Affixed prefix="₱">
                  <MoneyInput {...a11y} value={form.implementing_agency_amount} disabled={busy || amountLocked} onChange={set('implementing_agency_amount')} placeholder="0.00" />
                </Affixed>
              )}
            </Field>
          </div>

          <div className="li-result" aria-live="polite">
            <p className="li-result-formula">
              {computed.formula ?? `Fill in the quantity, rate${periods ? ` and ${periods.label.toLowerCase()}` : ''} to compute the ${words.funderShare}.`}
            </p>
            {computed.counterpartOnly && (
              <p className="li-result-only"><span aria-hidden="true">ⓘ </span>{words.fundedOnly}</p>
            )}
            <div className="li-result-share">
              <span className="li-result-label">{words.funderShare}</span>
              <b className="li-result-amount">{peso(computed.funder ?? 0)}</b>
            </div>
            <p className="li-result-total">
              Allocated for this item: <b>{peso(computed.allocated)}</b> ({peso(computed.funder ?? 0)} {words.funder} + {peso(computed.counterpart)} {words.counterpart})
            </p>
            {budgetError && <p className="program-error" id="ps-li-budget-error">{budgetError}</p>}
          </div>
        </section>

        <ErrorSummary errors={errorLines} message={problems.message} attempt={problems.attempt} busy={busy} />
        <div className="li-footer">
          <div className="li-summary" role="status">
            {amountLocked ? (
              <p className="li-summary-line">This project has verified expenses: change amounts through a realignment request.</p>
            ) : (
              <>
                <p className="li-summary-line">
                  <span>Allocated after this item <b>{peso(summary.allocatedAfter)}</b> of {peso(summary.total)}</span>
                  <span className={summary.over ? 'li-over' : 'li-left'}>
                    {summary.over ? <><span aria-hidden="true">⚠ </span>{peso(-summary.left)} over</> : `${peso(summary.left)} left to allocate`}
                  </span>
                </p>
                <div className={`li-bar${summary.over ? ' is-over' : ''}`} aria-hidden="true"><span style={{ width: `${summary.percent}%` }} /></div>
                {summary.grant != null && (
                  <p className={`li-summary-line li-grant${summary.funderOver ? ' li-over' : ''}`}>
                    {summary.funderOver && <span aria-hidden="true">⚠ </span>}
                    {words.funder} {peso(summary.funderAfter)} of the {peso(summary.grant)} grant{summary.funderOver ? ` (${peso(summary.funderAfter - summary.grant)} over)` : ''}
                  </p>
                )}
              </>
            )}
          </div>
          <div className="li-actions">
            {canAddAnother && <span className="li-shortcut">{anotherShortcutHint(platform)}</span>}
            <button type="button" className="program-btn" onClick={onClose} disabled={busy}>Cancel</button>
            {canAddAnother && (
              <button type="button" className="program-btn" onClick={() => run(true)} disabled={busy} aria-keyshortcuts="Control+Enter Meta+Enter">
                {busy && pending === 'another' ? 'Saving…' : 'Save and add another'}
              </button>
            )}
            <button type="submit" className="program-btn primary" disabled={busy}>
              {busy && pending !== 'another' ? 'Saving…' : (editing ? 'Save line item' : 'Add')}
            </button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}

// ------------------------------------------------------------------ tranches

/**
 * Add (tranche null) or edit a planned release (not released). Releases are
 * numbered "Release 1", "Release 2"… in the order added and keep that
 * number (stored by the server), so the only name
 * field is an optional milestone. API fields keep the name "tranche".
 */
export function TrancheDialog({ projectId, tranche = null, setup, onClose, onSaved }) {
  const editing = Boolean(tranche);
  const funderTotal = Number(setup.funder_total ?? setup.total_budget) || 0;
  const [form, setForm] = useState(() => {
    const amount = tranche ? moneyText(tranche.amount) : '';
    return {
      milestone: tranche?.milestone ?? '',
      amount,
      percent: percentFromAmount(amount, funderTotal),
      planned_release_date: tranche?.planned_release_date ?? '',
    };
  });
  const others = Number(setup.tranches_total) - (editing ? Number(tranche.amount) : 0);
  const unscheduled = Math.round((funderTotal - others) * 100) / 100;
  const problems = useSubmitErrors({ ...form, name: form.milestone }, validate);
  const { errors } = problems;
  const { busy, save } = useSave(onSaved, { onFail: problems.fail });
  const set = (key) => (event) => setForm({ ...form, [key]: event.target.value });
  // Amount or percent: typing one computes the other.
  const setAmount = (event) => {
    const amount = event.target.value;
    setForm({ ...form, amount, percent: percentFromAmount(amount, funderTotal) });
  };
  const setPercent = (event) => {
    const percent = event.target.value;
    setForm({ ...form, percent, amount: amountFromPercent(percent, funderTotal) || (percent.trim() === '' ? '' : form.amount) });
  };

  function validate() {
    const next = {};
    const shareError = percentError(form.percent);
    if (shareError) next.percent = shareError;
    const amountError = moneyError(form.amount, { positive: true });
    if (amountError) next.amount = amountError;
    else if (funderTotal > 0 && others + moneyNumber(form.amount) > funderTotal + 0.001) {
      next.amount = `Releases would total ${peso(others + moneyNumber(form.amount))}, more than the funder total of ${peso(funderTotal)}.`;
    }
    if (!form.planned_release_date) next.planned_release_date = 'Enter the planned release date.';
    else if (dateRangeError(form.planned_release_date)) next.planned_release_date = dateRangeError(form.planned_release_date);
    return next;
  }

  function submit(event) {
    event.preventDefault();
    if (!problems.check()) return;

    const body = { name: form.milestone.trim() || null, amount: moneyNumber(form.amount), planned_release_date: form.planned_release_date };
    if (editing) save('patch', ENDPOINTS.programTranche(tranche.id), body, 'Release saved.');
    else save('post', ENDPOINTS.programTranches(projectId), body, 'Release added.');
  }

  return (
    <Dialog title={editing ? `Edit ${tranche.name}` : 'Add release'} labelId="ps-tranche-title" busy={busy} onClose={onClose}>
      <form className="pu-form" onSubmit={submit} noValidate>
        <div className="program-form-grid">
          <Field id="ps-tranche-amount" label="Amount (₱)" required error={errors.amount}>
            {(a11y) => <MoneyInput {...a11y} value={form.amount} disabled={busy} onChange={setAmount} />}
          </Field>
          <Field
            id="ps-tranche-percent"
            label="Percent of the funder total (%)"
            error={errors.percent}
            hint={funderTotal > 0 ? `Of ${peso(funderTotal)}; type either one` : "Set the project's total budget first (Edit details)."}
          >
            {(a11y) => <input {...a11y} className="program-input" inputMode="decimal" value={form.percent} disabled={busy || !(funderTotal > 0)} onChange={setPercent} />}
          </Field>
          <Field id="ps-tranche-date" label="Planned release date" required error={errors.planned_release_date}>
            {(a11y) => <input {...a11y} className="program-input" type="date" {...DATE_BOUNDS} value={form.planned_release_date} disabled={busy} onChange={set('planned_release_date')} />}
          </Field>
          <Field id="ps-tranche-name" label="Milestone" optional full error={errors.name} hint="e.g. Upon signing of the MOA, Upon liquidation of Release 1">
            {(a11y) => <input {...a11y} className="program-input" value={form.milestone} disabled={busy} onChange={set('milestone')} />}
          </Field>
        </div>
        {funderTotal > 0 && (
          <p className="ld-hint" role="status">
            {unscheduled >= 0
              ? `${peso(unscheduled)} of the ${peso(funderTotal)} funder total is not yet scheduled${editing ? ' (besides this release)' : ''}.`
              : `⚠ The other releases are ${peso(-unscheduled)} over the ${peso(funderTotal)} funder total.`}
          </p>
        )}
        <p className="pu-hint">A new release gets the next number. Changing a date never renumbers; removing a scheduled release that was never requested frees its number. Releasing the funds stays in the fund release approval.</p>
        <ErrorSummary
          errors={errorList([
            ['amount', 'ps-tranche-amount', 'Amount (₱)'],
            ['percent', 'ps-tranche-percent', 'Percent of the funder total (%)'],
            ['planned_release_date', 'ps-tranche-date', 'Planned release date'],
            ['name', 'ps-tranche-name', 'Milestone'],
          ], errors)}
          message={problems.message}
          attempt={problems.attempt}
          busy={busy}
        />
        <div className="program-modal-actions">
          <button type="button" className="program-btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="program-btn primary" disabled={busy}>{busy ? 'Saving…' : editing ? 'Save release' : 'Add release'}</button>
        </div>
      </form>
    </Dialog>
  );
}

// ------------------------------------------------------------------ remove

/**
 * Confirm removing a line item, release, personnel record or project
 * document. `confirmLabel` names the action ("Remove line item"). Cancel
 * has focus on open (Dialog focuses the first button); Escape is Cancel.
 */
export function RemoveDialog({ title, text, url, confirmLabel = 'Remove', onClose, onSaved }) {
  const { busy, error, save } = useSave(onSaved);

  return (
    <Dialog title={title} labelId="ps-remove-title" busy={busy} onClose={onClose}>
      <div className="pu-form">
        {error && <div className="program-banner error" role="alert">{error}</div>}
        <p className="pu-confirm">{text}</p>
        <div className="program-modal-actions">
          <button type="button" className="program-btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="program-btn danger" disabled={busy} onClick={() => save('delete', url, undefined, 'Removed.')}>
            {busy ? 'Removing…' : confirmLabel}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

// ------------------------------------------------------------------ funders

/**
 * Funders: each has a full name ("Ministry of Science and Technology -
 * BARMM") and a short name ("MOST") that labels the funder column of every
 * Line-Item Budget. Program Leader only; no funder is built in.
 */
export function FundersDialog({ onClose }) {
  const list = useApiData(ENDPOINTS.programFunders);
  const funders = list.data?.funders ?? [];
  const [state, dispatch] = useReducer(funderDialogReducer, initialFunderDialog);
  const { editing, form, local, notice, busy, error, serverErrors } = state;
  const errors = { ...serverErrors, ...local };
  const [attempt, setAttempt] = useState(0);

  const start = (funder) => dispatch({ type: 'start', funder });

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setAttempt(attempt + 1);
    const saved = await saveFunder({
      state,
      dispatch,
      write: (method, which, body) => apiWrite(method, which === 'new' ? ENDPOINTS.programFunders : ENDPOINTS.programFunder(which), body),
      describe: (failure) => ({ error: errorText(failure, 'Could not save. Please try again.'), serverErrors: fieldErrors(failure) }),
    });
    if (saved) list.retry();
  }

  const set = (key) => (event) => dispatch({ type: 'field', key, value: event.target.value });
  const fields = (
    <form className="pu-form" onSubmit={submit} noValidate>
      <div className="program-form-grid">
        <Field id="ps-funder-name" label="Full name" required error={errors.name} full hint="The funder's official name.">
          {(a11y) => <input {...a11y} className="program-input" value={form.name} disabled={busy} onChange={set('name')} />}
        </Field>
        <Field id="ps-funder-acronym" label="Short name" required error={errors.acronym} hint="The acronym shown as the funder column.">
          {(a11y) => <input {...a11y} className="program-input" value={form.acronym} disabled={busy} onChange={set('acronym')} />}
        </Field>
      </div>
      <ErrorSummary
        errors={errorList(fieldRows('ps-funder-', [['name', 'Full name'], ['acronym', 'Short name']]), errors)}
        message={generalMessage(error, serverErrors)}
        attempt={attempt}
        busy={busy}
      />
      <div className="program-modal-actions">
        <button type="button" className="program-btn" onClick={() => dispatch({ type: 'cancel' })} disabled={busy}>Cancel</button>
        <button type="submit" className="program-btn primary" disabled={busy}>{busy ? 'Saving…' : editing === 'new' ? 'Add funder' : 'Save funder'}</button>
      </div>
    </form>
  );

  return (
    <Dialog title="Funders" labelId="ps-funders-title" busy={busy} onClose={onClose}>
      <div aria-live="polite">{notice && <div className="program-banner ok">{notice}</div>}</div>
      {list.status === 'error' && (
        <div className="program-banner error" role="alert">
          Could not load the funders. <button type="button" className="program-btn sm" onClick={list.retry}>Try again</button>
        </div>
      )}
      {list.status === 'loading' && <p className="pu-hint">Loading funders…</p>}
      {list.status === 'ready' && funders.length === 0 && <p className="pu-hint">No funders yet. Add the first one.</p>}
      {funders.length > 0 && (
        <ul className="pd-list">
          {funders.map((funder) => {
            const summary = funderSummary(funder);
            return (
            <li key={funder.id}>
              {editing === funder.id ? fields : (
                <div className="ps-funder-row">
                  <span>
                    <b>{summary.short}</b>
                    <span> · {summary.detail}</span>
                  </span>
                  <button type="button" className="program-btn sm" onClick={() => start(funder)} disabled={busy}>
                    Edit<span className="pa-sr-only"> {funder.name}</span>
                  </button>
                </div>
              )}
            </li>
            );
          })}
        </ul>
      )}
      {editing === 'new' ? fields : (
        // Closed with the ✕ in the header, like the other dialogs.
        <div className="program-modal-actions">
          <button type="button" className="program-btn primary" onClick={() => start(null)} disabled={busy}>Add funder</button>
        </div>
      )}
    </Dialog>
  );
}
