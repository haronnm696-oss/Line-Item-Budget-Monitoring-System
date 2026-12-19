import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { assignToProject, fetchProgramProject } from '../../api/program';
import { SkeletonPage } from '../../components/Skeleton';
import { ENDPOINTS } from '../../api/endpoints';
import ProgramPill from '../../components/program/ProgramPill';
import { ProjectFormDialog, RemoveDialog, TrancheDialog } from '../../components/program/ProjectSetup';
import ApprovalPanel from '../../components/program/ApprovalPanel';
import { LibPill } from '../../components/projects/LibSection';
import { grantCheckText } from '../../lib/libStatus';
import { formatPct, peso } from '../../components/money';
import { formatDate, formatDateTime } from '../../lib/datetime';
import FundingWarnings from '../../components/program/FundingWarnings';
import FormBTable from '../../components/projects/FormBTable';
import PersonnelSection from '../../components/personnel/PersonnelSection';
import ProjectDocumentsSection from '../../components/projects/ProjectDocumentsSection';
import ProjectLifecycleMenu, { LifecycleNotes } from '../../components/program/ProjectLifecycleMenu';
import DetailTabs, { TabPanel } from '../../components/program/DetailTabs';
import DisbursementsView from '../../components/disbursements/DisbursementsView';
import QuarterlyReportCard from '../../components/reports/QuarterlyReportCard';
import { useAuth } from '../../context/AuthContext';
import { lifecycleHeadline } from '../../lib/projectStatus';
import ProjectHeader from '../../components/ProjectHeader';
import { useReleases } from '../../lib/releasedFunds';
import { archivedNote, isArchived } from '../../lib/projectArchive';
import { DETAIL_SUB_TABS, DETAIL_TABS, detailTabCounts, detailTabSearch, readDetailTab } from '../../lib/projectDetailTabs';
import PurchaseRequestsSection from '../../components/projects/PurchaseRequestsSection';
import { GRANT_NOT_ENTERED, agreementLines } from '../../lib/projectAgreement';
import { formBBlocker } from '../../lib/formBPrint';
import { formatShare, releaseShare, releaseSummary, splitAmounts } from '../../lib/releasePlan';
import { apiWrite } from '../../api/http';
import { errorText, fieldErrors } from '../../api/leader';
import { RowMenu } from '../../components/ActionMenu';
import ProgramAssignUserModal from '../../components/program/ProgramAssignUserModal';
import { canAssignTo } from '../../lib/assignForm';
import { activityTitle, menuOptions, trancheActions } from '../../lib/projectRowActions';
import Tip from '../../components/Tip';
import KpiCard, { KPI_ICONS } from '../../components/program/KpiCard';
import Pagination from '../../components/common/Pagination';
import { usePagedRows } from '../../lib/usePagedRows';

const LIQUIDATION_TONE = { Approved: 'healthy', Pending: 'watch', Rejected: 'risk', 'Not submitted': 'watch' };

export default function ProgramProjectDetail() {
  const { id } = useParams();
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  // Set-up dialogs: { kind: 'details' | 'reviewLib' | 'tranche' | 'removeTranche' | 'assign', item?, url? }
  const [dialog, setDialog] = useState(null);
  const [notice, setNotice] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [splitBusy, setSplitBusy] = useState(false);
  const [splitError, setSplitError] = useState('');
  const [renumberBusy, setRenumberBusy] = useState(false);
  const [renumberError, setRenumberError] = useState('');
  const [assignBusy, setAssignBusy] = useState(false);
  // Bumped after "Add member" so Personnel reloads its member list.
  const [teamVersion, setTeamVersion] = useState(0);
  // Tab badges for the sections that load their own lists (null until loaded).
  const [personnelCount, setPersonnelCount] = useState(null);
  const [requestCount, setRequestCount] = useState(null);
  // Disbursements tab: its list / routing tab, filters and page (kept on the page, not in the URL).
  const [disbursementQuery, setDisbursementQuery] = useState({});
  const [documentCount, setDocumentCount] = useState(null);
  // The chosen tab lives in the URL (?tab=…&sub=…); old #anchors still open their tab.
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const { tab, sub } = readDetailTab(searchParams, location.hash);
  const selectTab = (nextTab, nextSub = null) => {
    setSearchParams(detailTabSearch(searchParams, nextTab, nextSub), { state: location.state, preventScrollReset: true });
  };

  // The tabs stay mounted, so each list keeps its own page in the URL (PAGE_SIZE rows a page).
  // Called before the loading / error returns below (hooks run on every render).
  const releasesPaged = usePagedRows(data?.tranches, { param: 'releasesPage' });
  const teamPaged = usePagedRows(data?.team, { param: 'teamPage' });
  const expensesPaged = usePagedRows(data?.expenses, { param: 'expensesPage' });
  const activityPaged = usePagedRows(data?.activity, { param: 'activityPage' });
  const releasesTop = useRef(null);
  const teamTop = useRef(null);
  const expensesTop = useRef(null);
  const activityTop = useRef(null);

  // The funder's releases for the releases KPI card (released so far, available from them).
  const funds = useReleases(id);
  const refreshFunds = funds.refresh;

  function saved(message) {
    setDialog(null);
    setNotice(message);
    setReloadKey((value) => value + 1);
    refreshFunds();
  }

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    fetchProgramProject(id)
      .then((payload) => {
        if (alive) setData(payload);
      })
      .catch((requestError) => {
        if (!alive) return;
        setError(requestError?.response?.status === 404
          ? 'This project does not exist or was removed.'
          : requestError?.response?.data?.message || 'Unable to load this project.');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, [id, reloadKey]);

  // The header's Back (RoleShell) is the only back control.
  if (loading && !data) {
    return <SkeletonPage label="Loading project…" />;
  }

  if (error || !data) {
    return <div className="program-banner error" role="alert">{error || 'Unable to load this project.'}</div>;
  }

  const project = data.project;
  const formB = data.form_b ?? null;
  const sections = formB?.sections ?? [];
  const tranches = data.tranches ?? [];
  const expenses = data.expenses ?? [];
  const team = data.team ?? [];
  const activity = data.activity ?? [];
  const setup = data.setup ?? null;
  // LIB (Form B) approval status (LibApprovalService).
  const lib = setup?.lib ?? null;
  const left = setup ? setup.total_budget - setup.allocated : 0;
  const formBReason = formBBlocker(project);
  // Releases are portions of the funder total (setup.funder_total).
  const funderTotal = Number(setup?.funder_total ?? 0) || 0;
  const releasePlan = releaseSummary(tranches, funderTotal);
  const splitPreview = splitAmounts(funderTotal);
  const assignable = canAssignTo(project);
  const headline = lifecycleHeadline(data.lifecycle, project, formatDate);
  const archived = isArchived(data.lifecycle) || isArchived(project);
  const archivedText = archivedNote(data.lifecycle, formatDate);
  // "More details" under the meta line: Funder ref., then the MOA lines (MOA no., R&D committee, fund source, Duration).
  const moreDetails = [
    project.funder_reference ? `Funder ref. ${project.funder_reference}` : null,
    ...agreementLines(project.agreement, formatDate),
  ].filter(Boolean);
  const counts = detailTabCounts({
    releases: tranches.length,
    members: team.length,
    personnel: personnelCount,
    expenses: expenses.length,
    requests: requestCount,
    documents: documentCount,
  });

  async function splitReleases() {
    if (splitBusy) return;
    setNotice('');
    setSplitError('');
    setSplitBusy(true);
    try {
      const result = await apiWrite('post', ENDPOINTS.programTranchesSplit(project.id));
      saved(result?.message ?? 'The 70% and 30% releases were added.');
    } catch (failure) {
      setSplitError(errorText(failure, 'Could not save. Please try again.'));
    } finally {
      setSplitBusy(false);
    }
  }

  /** Team > Add member: the same assignment call as Users and roles. */
  async function addMember(payload, fail) {
    setAssignBusy(true);
    try {
      await assignToProject(payload);
      setTeamVersion((value) => value + 1);
      saved('Member added to the project.');
    } catch (failure) {
      const fields = fieldErrors(failure);
      fail(fields, Object.keys(fields).length ? '' : failure?.response?.data?.message || 'Unable to assign the user.');
    } finally {
      setAssignBusy(false);
    }
  }

  const openDialog = (next) => { setNotice(''); setDialog(next); };

  async function renumberReleases() {
    if (renumberBusy) return;
    setNotice('');
    setRenumberError('');
    setRenumberBusy(true);
    try {
      const result = await apiWrite('post', ENDPOINTS.programTranchesRenumber(project.id));
      saved(result?.message ?? 'Planned releases renumbered by planned date.');
    } catch (failure) {
      setRenumberError(errorText(failure, 'Could not renumber the releases. Please try again.'));
    } finally {
      setRenumberBusy(false);
    }
  }

  return (
    <>
      {/* The same project header as every role's project pages: breadcrumb, title with its status
          (Archived when archived) and one line "<code> · Funded by <funder> · <start> – <end> · Project Leader: …".
          Funder ref. and the MOA lines (with Duration) are behind "More details". Under it the same KPI
          row as every project page (ProjectKpiRow), with Time elapsed as its 6th card (3 + 3, or 6 in a row). */}
      <ProjectHeader
        project={{ ...project, archived }}
        projectsTo="/program-projects"
        funds={funds}
        kpiMore={(
          <KpiCard
            className="kpi-time"
            icon={KPI_ICONS.time}
            label="Time elapsed"
            value={formatPct(project.time_pct)}
            sub={`${project.elapsed_days} of ${project.total_days} days`}
            bar={project.time_pct}
            barLabel="Time elapsed"
          />
        )}
        leader={project.project_leader}
        details={moreDetails.length > 0 && (
          <ul className="pd-agreement" aria-label="Project details">
            {moreDetails.map((line) => <li key={line}>{line}</li>)}
          </ul>
        )}
        actions={(
          <>
            {setup && (
              <button type="button" className="program-btn" onClick={() => openDialog({ kind: 'details' })}>Edit details</button>
            )}
            {/* Record extension, Mark completed, Reopen, Terminate: only those the lifecycle allows. */}
            <ProjectLifecycleMenu projectId={project.id} project={project} lifecycle={data.lifecycle} onSaved={saved} />
            {formBReason ? (
              <button type="button" className="program-btn primary" disabled aria-describedby="pd-form-b-blocked">Export Form B</button>
            ) : (
              <Link className="program-btn primary" to={`/program-reports?project=${encodeURIComponent(project.code)}&report=form-b&format=pdf`}>
                Export Form B
              </Link>
            )}
            {formBReason && (
              <p className="pu-hint pd-form-b-blocked" id="pd-form-b-blocked" role="status"><span aria-hidden="true">⚠ </span>{formBReason}</p>
            )}
          </>
        )}
      >
        <div className="pd-head">
          {/* Older projects may have no grant: noted here only, nothing else is blocked. */}
          {setup && !setup.funder_grant && (
            <p className="pu-hint pd-grant-missing" role="note"><span aria-hidden="true">⚠ </span>{GRANT_NOT_ENTERED}</p>
          )}
          {/* The status is the badge beside the title (ProjectHeader); the health stays here. */}
          <div className="pd-pills">
            <ProgramPill value={project.health} />
            {headline && <span className="pd-runs">{headline}</span>}
            <span className="pd-reason">{project.health_reason}</span>
          </div>
          <LifecycleNotes lifecycle={data.lifecycle} />
          {/* Archived: read-only (the server sends no `setup`, so no edit action shows). Status is text plus icon. */}
          {archivedText && (
            <p className="program-banner pd-archived" role="note"><span aria-hidden="true">🗄 </span>{archivedText}</p>
          )}
        </div>
      </ProjectHeader>

      <div aria-live="polite">
        {notice && <div className="program-banner ok">{notice}</div>}
      </div>


      {/* One tab shows at a time; the others stay mounted (hidden), so switching never reloads their data. */}
      <DetailTabs label="Project sections" idPrefix="pd" tabs={DETAIL_TABS} current={tab} counts={counts} onSelect={(key) => selectTab(key)} />

      <TabPanel idPrefix="pd" tabKey="budget" current={tab}>
        <section className="program-card">
          <div className="program-card-head">
            <div>
              <div className="program-card-title">Line-item budget (Form B)</div>
              {/* The Project Leader prepares the LIB; the Program Leader approves or returns it (never edits it). */}
              <div className="program-card-sub">
                {lib?.status === 'submitted'
                  ? `Submitted by the Project Leader ${formatDateTime(lib.submitted_at)}: review it and approve or return it.`
                  : lib?.status === 'approved'
                    ? 'Approved and locked: allocations change only through a realignment request.'
                    : 'Prepared by the Project Leader, then submitted to you for approval.'}
              </div>
            </div>
            {lib && (
              <div className="program-head-actions">
                <LibPill status={lib.status} />
                {!archived && lib.status === 'submitted' && lib.approval_id && (
                  <button type="button" className="program-btn primary" onClick={() => openDialog({ kind: 'reviewLib' })}>Review LIB (Approve / Return)</button>
                )}
              </div>
            )}
          </div>
          {lib && (
            <p className="pu-hint" role="status">
              Funder total {peso(lib.funder_total)} · {grantCheckText(lib.funder_total, lib.grant, peso)}
            </p>
          )}
          {lib?.return_reason && (
            <div className="program-banner error ld-return-banner" role="note"><b><span aria-hidden="true">↩ </span>Returned:</b> “{lib.return_reason}”</div>
          )}
          {setup && (
            <p className={`ld-hint${left < 0 ? ' is-risk' : ''}`} role="status">
              {left >= 0 ? `${peso(left)} left to allocate` : `⚠ ${peso(-left)} over the total budget`}
              {setup.allocations_locked && (
                <>
                  {' · '}
                  <Tip text="Paid expenses or recorded payroll exist: allocated amounts change only through a realignment request.">
                    <span aria-hidden="true">🔒 </span>Locked
                  </Tip>
                </>
              )}
            </p>
          )}
          <FundingWarnings warnings={formB?.warnings} />
          {sections.length === 0 ? (
            <p className="pl-inbox-empty">No line items recorded yet.</p>
          ) : (
            // Red rows only while the LIB is Draft / Returned (the server sends no issues otherwise); read-only, so no Fix.
            <FormBTable formB={formB} issues />
          )}
        </section>
      </TabPanel>

      <TabPanel idPrefix="pd" tabKey="releases" current={tab}>
        <section className="program-card" ref={releasesTop}>
          <div className="program-card-head">
            <div>
              <div className="program-card-title">Releases</div>
              <div className="program-card-sub">Per the MOA</div>
            </div>
            {setup && (
              <div className="program-head-actions">
                {tranches.length === 0 && funderTotal > 0 && (
                  <span className="pd-split">
                    <button type="button" className="program-btn" disabled={splitBusy} onClick={splitReleases} aria-describedby="pd-split-hint">
                      {splitBusy ? 'Adding…' : 'Split 70% / 30%'}
                    </button>
                    <Tip
                      icon
                      id="pd-split-hint"
                      label="About Split 70% / 30%"
                      text={`Adds the first two releases (${peso(splitPreview[0])} and ${peso(splitPreview[1])}) on the project start date and halfway through the period, with the project's next release numbers. You can edit both afterwards.`}
                    />
                  </span>
                )}
                <button type="button" className="program-btn" onClick={() => { setSplitError(''); openDialog({ kind: 'tranche' }); }}>Add release</button>
              </div>
            )}
          </div>
          {splitError && <div className="program-banner error" role="alert">{splitError}</div>}
          {renumberError && <div className="program-banner error" role="alert">{renumberError}</div>}
          {setup && funderTotal > 0 && (
            <p className={`ld-hint${releasePlan.unscheduled < 0 ? ' is-risk' : ''}`} role="status">
              Planned {peso(releasePlan.planned)} of {peso(releasePlan.funderTotal)} funder total ({formatShare(releasePlan.percent)})
              {releasePlan.unscheduled >= 0
                ? ` · ${peso(releasePlan.unscheduled)} not yet scheduled`
                : ` · ⚠ ${peso(-releasePlan.unscheduled)} over the funder total`}
            </p>
          )}
          {setup && setup.funder_total_source !== 'moa' && (
            <p className="pu-hint" role="note">
              <span aria-hidden="true">ⓘ </span>Enter the grant amount from the MOA for exact percentages.{' '}
              <button type="button" className="link-btn pd-hint-link" onClick={() => openDialog({ kind: 'details' })}>Edit details</button>
            </p>
          )}
          {setup?.can_renumber_releases && (
            <p className="pu-hint" id="pd-renumber-hint">
              <button type="button" className="link-btn pd-hint-link" disabled={renumberBusy} onClick={renumberReleases}>
                {renumberBusy ? 'Renumbering…' : 'Renumber by planned date'}
              </button>
            </p>
          )}
          {tranches.length === 0 ? (
            <p className="pl-inbox-empty">No releases scheduled.</p>
          ) : (
            <div className="program-scroll">
              <table className="program-table pd-table">
                <thead>
                  <tr>
                    <th>No.</th>
                    <th>Planned date</th>
                    <th className="num">Amount</th>
                    <th>Status</th>
                    <th>Liquidation</th>
                    {setup && <th><span className="pa-sr-only">Actions</span></th>}
                  </tr>
                </thead>
                <tbody>
                  {releasesPaged.shown.map((tranche) => (
                    <tr key={tranche.id}>
                      <td>
                        <div className="project-name">{tranche.name}</div>
                        {tranche.milestone && <div className="project-code">{tranche.milestone}</div>}
                      </td>
                      <td>{formatDate(tranche.planned_release_date)}</td>
                      <td className="num">
                        {peso(tranche.amount)}
                        {funderTotal > 0 && <span className="project-code"> · {formatShare(releaseShare(tranche.amount, funderTotal))}</span>}
                      </td>
                      <td>
                        <ProgramPill
                          value={tranche.status}
                          tone={tranche.status === 'Released' ? 'healthy' : tranche.status === 'Overdue' ? 'risk' : 'neutral'}
                          icon={tranche.status === 'Released' ? '✓' : tranche.status === 'Overdue' ? '✕' : '•'}
                        />
                      </td>
                      <td>
                        {tranche.liquidation_status ? (
                          <ProgramPill
                            value={tranche.liquidation_status}
                            tone={LIQUIDATION_TONE[tranche.liquidation_status] ?? 'neutral'}
                            icon={tranche.liquidation_status === 'Not submitted' ? '⚠' : undefined}
                          />
                        ) : '—'}
                      </td>
                      {setup && (
                        <td className="pd-actions">
                          {setup.editable_tranches.includes(tranche.id) ? (
                            <RowMenu name={tranche.name} options={menuOptions(trancheActions(tranche, { editable: true }), openDialog)} />
                          ) : (
                            <span className="project-code">{tranche.status === 'Released' ? '🔒 Released' : '🔒 Release requested'}</span>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {tranches.length > 0 && <Pagination {...releasesPaged.pager} scrollTarget={releasesTop} noun="releases" />}
        </section>
      </TabPanel>

      <TabPanel idPrefix="pd" tabKey="team" current={tab}>
        <DetailTabs label="Team" idPrefix="pd-team" variant="underline" tabs={DETAIL_SUB_TABS.team} current={sub} counts={counts} onSelect={(key) => selectTab('team', key)} />
        <TabPanel idPrefix="pd-team" tabKey="members" current={sub}>
          <section className="program-card" ref={teamTop}>
            <div className="program-card-head">
              <div>
                <div className="program-card-title">Team</div>
              </div>
              <div className="program-head-actions">
                <Link className="program-card-link" to="/program-users">Users and roles</Link>
                {setup && assignable && (
                  <button type="button" className="program-btn" onClick={() => openDialog({ kind: 'assign' })}>Add member</button>
                )}
              </div>
            </div>
            {setup && !assignable && (
              <p className="pu-hint" role="note"><span aria-hidden="true">ⓘ </span>Completed and terminated projects take no new members.</p>
            )}
            {team.length === 0 ? (
              <p className="pl-inbox-empty">No one is assigned yet.</p>
            ) : (
              <ul className="pd-list">
                {teamPaged.shown.map((member) => (
                  <li key={`${member.user_id}-${member.role_slug}`}>
                    <b>{member.name}</b>
                    <span>{member.role}</span>
                  </li>
                ))}
              </ul>
            )}
            {team.length > 0 && <Pagination {...teamPaged.pager} scrollTarget={teamTop} noun="members" />}
          </section>
        </TabPanel>
        <TabPanel idPrefix="pd-team" tabKey="personnel" current={sub}>
          <PersonnelSection key={teamVersion} projectId={project.id} teamCount={team.length} formB={formB} onCount={setPersonnelCount} />
        </TabPanel>
      </TabPanel>

      <TabPanel idPrefix="pd" tabKey="spending" current={tab}>
        <DetailTabs label="Spending" idPrefix="pd-spending" variant="underline" tabs={DETAIL_SUB_TABS.spending} current={sub} counts={counts} onSelect={(key) => selectTab('spending', key)} />
        <TabPanel idPrefix="pd-spending" tabKey="expenses" current={sub}>
          <section className="program-card" ref={expensesTop}>
            <div className="program-card-head">
              <div>
                <div className="program-card-title">Recent paid expenses</div>
              </div>
            </div>
            {expenses.length === 0 ? (
              <p className="pl-inbox-empty">No paid expenses yet.</p>
            ) : (
              <div className="program-scroll">
                <table className="program-table pd-table">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Line item</th>
                      <th>Payee</th>
                      <th className="num">Amount</th>
                      <th>Reference</th>
                    </tr>
                  </thead>
                  <tbody>
                    {expensesPaged.shown.map((expense) => (
                      <tr key={expense.id}>
                        <td>{formatDate(expense.date)}</td>
                        <td>
                          <div>{expense.line_item}</div>
                          <div className="project-code">{expense.description}</div>
                        </td>
                        <td>{expense.payee}</td>
                        <td className="num">{peso(expense.amount)}</td>
                        <td>{expense.reference_no}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {expenses.length > 0 && <Pagination {...expensesPaged.pager} scrollTarget={expensesTop} noun="expenses" />}
          </section>
        </TabPanel>
        <TabPanel idPrefix="pd-spending" tabKey="requests" current={sub}>
          <PurchaseRequestsSection projectId={project.id} onCount={setRequestCount} />
        </TabPanel>
      </TabPanel>

      <TabPanel idPrefix="pd" tabKey="disbursements" current={tab}>
        {/* Quarterly financial report: counted by date issued, like the List of disbursements below. */}
        <QuarterlyReportCard
          projectId={project.id}
          project={project}
          signatories={data.signatories ?? { project_leader: project.project_leader }}
          preparedBy={{ id: user?.id, name: user?.name, role: 'Program Leader' }}
          idPrefix="pd-qr"
        />
        {/* Read only: the same List of disbursements as the Project Leader's, with what is in routing. */}
        <DisbursementsView
          projectId={project.id}
          role="PRG"
          query={disbursementQuery}
          onQuery={(changes) => setDisbursementQuery((current) => ({ ...current, ...changes }))}
          idPrefix="pd-disb"
        />
      </TabPanel>

      <TabPanel idPrefix="pd" tabKey="documents" current={tab}>
        <ProjectDocumentsSection projectId={project.id} onCount={setDocumentCount} />
      </TabPanel>

      <TabPanel idPrefix="pd" tabKey="activity" current={tab}>
        <section className="program-card" ref={activityTop}>
          <div className="program-card-head">
            <div>
              <div className="program-card-title">Recent activity</div>
            </div>
            <Link className="program-card-link" to={`/program-audit?project=${project.id}`}>Audit log</Link>
          </div>
          {activity.length === 0 ? (
            <p className="pl-inbox-empty">No recorded activity yet.</p>
          ) : (
            <ul className="pd-list">
              {activityPaged.shown.map((entry) => (
                <li key={entry.id}>
                  <b>{activityTitle(entry)}</b>
                  <span>
                    {entry.user} · {formatDateTime(entry.created_at)}
                    {entry.reason ? ` · ${entry.reason}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {activity.length > 0 && <Pagination {...activityPaged.pager} scrollTarget={activityTop} noun="entries" />}
        </section>
      </TabPanel>

      {setup && dialog?.kind === 'details' && (
        <ProjectFormDialog mode="edit" projectId={project.id} project={project} setup={setup} onClose={() => setDialog(null)} onSaved={saved} />
      )}
      {dialog?.kind === 'reviewLib' && lib?.approval_id && (
        <ApprovalPanel approvalId={lib.approval_id} onClose={() => setDialog(null)} onDecided={saved} />
      )}
      {setup && dialog?.kind === 'tranche' && (
        <TrancheDialog projectId={project.id} tranche={dialog.item ?? null} setup={setup} onClose={() => setDialog(null)} onSaved={saved} />
      )}
      {setup && dialog?.kind === 'assign' && (
        <ProgramAssignUserModal
          users={data.assignable_users ?? []}
          // assign_project carries the project's current Project Leader (greys it out for another leader).
          projects={[data.assign_project ?? { id: project.id, title: project.title, code: project.code, status: project.status, leader: null }]}
          defaultProjectId={project.id}
          busy={assignBusy}
          onSave={addMember}
          onClose={() => { if (!assignBusy) setDialog(null); }}
        />
      )}
      {dialog?.kind === 'removeTranche' && (
        <RemoveDialog
          title="Remove release"
          text={`Remove ${dialog.item.name} (${peso(dialog.item.amount)}, planned ${formatDate(dialog.item.planned_release_date)}) from ${project.code ?? project.title}?`}
          url={dialog.url}
          confirmLabel="Remove release"
          onClose={() => setDialog(null)}
          onSaved={saved}
        />
      )}
    </>
  );
}
