import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { SkeletonCards, SkeletonKpis } from '../../components/Skeleton';
import { useProgramRefresh } from '../../layouts/ProgramLayout';
import { fetchProgramOverview } from '../../api/program';
import AnimatedNumber from '../../components/program/AnimatedNumber';
import ProgramPill from '../../components/program/ProgramPill';
import ApprovalPanel from '../../components/program/ApprovalPanel';
import MonthlyExpenseTrend from '../../components/program/MonthlyExpenseTrend';
import PsMooeCard from '../../components/program/PsMooeCard';
import KpiCard, { KPI_ICONS } from '../../components/program/KpiCard';
import { clampPct } from '../../components/program/kpiIcons';
import Tip from '../../components/Tip';
import { formatPct, peso } from '../../components/money';
import { projectCardRows } from '../../lib/programOverview';
import { programOverviewLinks } from '../../lib/programOverviewLinks';

function messageFor(error, fallback) {
  return error?.response?.data?.message || fallback;
}

function approvalGlyph(approval) {
  if (approval.kind === 'liquidation') return '▤';
  if (approval.kind === 'realignment') return '⇄';
  if (approval.kind === 'tranche') return '₱';
  return '•';
}

export default function ProgramLeaderDashboard() {
  const { user } = useAuth();
  const { refreshPending } = useProgramRefresh();
  const [data, setData] = useState(null);
  const [funders, setFunders] = useState([]);
  const [funder, setFunder] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState(null);
  // The pending request open in the review panel (Approve / Return live there).
  const [openId, setOpenId] = useState(null);
  const closePanel = useCallback(() => setOpenId(null), []);
  const requestRef = useRef(0);

  const load = useCallback(async (selectedFunder, quiet = false) => {
    const requestId = ++requestRef.current;

    if (quiet) {
      setRefreshing(true);
    } else {
      setLoading(true);
      setData(null);
    }
    setError('');

    try {
      const payload = await fetchProgramOverview(selectedFunder);
      if (requestId !== requestRef.current) return;

      setData(payload);
      if (Array.isArray(payload.funders)) setFunders(payload.funders);
    } catch (requestError) {
      if (requestId !== requestRef.current) return;
      setError(messageFor(requestError, 'Unable to load the program dashboard right now.'));
    } finally {
      if (requestId === requestRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    load(funder);
  }, [funder, load]);

  async function refreshAll() {
    await load(funder, true);
    refreshPending();
  }

  async function handleDecided(text) {
    setOpenId(null);
    setFeedback({ tone: 'ok', text });
    await refreshAll();
  }

  const kpis = data?.kpis ?? {};
  const projects = Array.isArray(data?.projects) ? data.projects : [];
  const approvals = Array.isArray(data?.approvals) ? data.approvals : [];
  const fundingSources = Array.isArray(data?.funding_sources) ? data.funding_sources : [];

  // Spent = verified expenses and verified payroll (same rule as the Projects page).
  // Released = funds of released releases (tranches in the API). Remaining = budget - spent.
  const budget = Number(kpis.portfolio_budget) || 0;
  const spent = Number(kpis.total_spent ?? kpis.total_disbursed) || 0;
  const utilization = Number(kpis.utilization_pct) || 0;
  const remaining = kpis.remaining != null ? Number(kpis.remaining) : budget - spent;
  const remainingPct = kpis.remaining_pct != null
    ? Number(kpis.remaining_pct)
    : budget > 0 ? (remaining / budget) * 100 : 0;
  const released = Number(kpis.total_released) || 0;
  const notYetReleased = kpis.not_yet_released != null
    ? Number(kpis.not_yet_released)
    : Math.max(budget - released, 0);
  const releasedPct = kpis.released_pct != null
    ? Number(kpis.released_pct)
    : budget > 0 ? (released / budget) * 100 : 0;
  const pending = Number(kpis.pending_approvals_total ?? kpis.pending_approvals ?? 0) || 0;
  const oldestDays = Number(kpis.oldest_waiting_days) || 0;
  const monthlyExpenses = Array.isArray(data?.monthly_expenses) ? data.monthly_expenses : [];


  const projectCount = data?.meta?.project_count ?? projects.length;
  const projectRows = projectCardRows(projects);
  const isEmpty = Boolean(data) && projects.length === 0;
  const links = programOverviewLinks(funder);

  return (
    <>
      <div className="pl-head">
        <div>
          <h1 className="program-h1">Overview</h1>
          <p className="program-sub">All projects</p>
          <p className="program-sub pl-meta">{projectCount} project{projectCount === 1 ? '' : 's'}</p>
        </div>

        <div className="pl-head-actions">
          <div className="program-field">
            <label htmlFor="program-funder">Funding source</label>
            <select
              id="program-funder"
              className="program-select"
              value={funder}
              onChange={(event) => {
                setFunder(event.target.value);
                setFeedback(null);
              }}
              disabled={loading && funders.length === 0}
            >
              <option value="">All funders</option>
              {funders.map((agency) => (
                <option value={agency.id} key={agency.id}>
                  {agency.label}
                </option>
              ))}
            </select>
          </div>
          <span className="pl-updated" aria-live="polite">
            {refreshing ? 'Updating…' : ''}
          </span>
        </div>
      </div>

      {error && (
        <div className="program-banner error" role="alert">
          <span>{error}</span>{' '}
          <button type="button" className="program-btn sm" onClick={() => load(funder)}>
            Retry
          </button>
        </div>
      )}

      {feedback && (
        <div className={`program-banner ${feedback.tone}`} role="status" aria-live="polite">
          {feedback.text}
        </div>
      )}

      {loading && !data && (
        <>
          <SkeletonKpis label="Loading program data…" />
          <SkeletonCards count={2} label="Loading program data…" />
        </>
      )}

      {isEmpty && !loading && (
        <div className="program-card program-empty">
          No projects match the selected funding source.
        </div>
      )}

      {data && !isEmpty && (
        <>
          <div className="pl-kpi-grid">
            <KpiCard
              featured
              icon={KPI_ICONS.budget}
              label="Total budget"
              value={<AnimatedNumber value={budget} format={peso} />}
              bar={utilization}
              to={links.budget}
            />
            <KpiCard
              icon={KPI_ICONS.spent}
              label={<Tip>Total spent</Tip>}
              value={<AnimatedNumber value={spent} format={peso} />}
              sub={<><AnimatedNumber value={utilization} format={formatPct} /> of the total budget</>}
              bar={utilization}
              to={links.spent}
              split
            />
            <KpiCard
              icon={KPI_ICONS.remaining}
              label="Remaining balance"
              value={<AnimatedNumber value={remaining} format={peso} />}
              sub={<><AnimatedNumber value={remainingPct} format={formatPct} /> still available</>}
              to={links.remaining}
            />
            <KpiCard
              icon={KPI_ICONS.approvals}
              label="Pending approvals"
              value={<AnimatedNumber value={pending} />}
              sub={`Oldest waiting ${oldestDays} day${oldestDays === 1 ? '' : 's'}`}
              to={links.approvals}
            />
          </div>

          {pending > 0 && (
          <section className="program-card">
            <div className="program-card-head">
              <div>
                <div className="program-card-title">Approval inbox</div>
              </div>
              <Link className="program-card-link" to="/program-approvals">View all</Link>
            </div>

            {approvals.length === 0 ? (
              <p className="pl-inbox-empty">No pending approvals.</p>
            ) : (
              <div className="pl-approval-list">
                {approvals.map((approval) => {
                  const isOwn = Number(approval.requested_by_id) === Number(user?.id);
                  return (
                    <div className="pl-approval" key={approval.id}>
                      <span className="pl-approval-icon" aria-hidden="true">
                        {approvalGlyph(approval)}
                      </span>
                      <div className="pl-approval-main">
                        <div className="pl-approval-title">
                          <button type="button" className="ld-link" onClick={() => { setFeedback(null); setOpenId(approval.id); }}>
                            <b>{approval.title}</b>
                          </button>
                          <ProgramPill value={approval.type_label} />
                        </div>
                        <div className="pl-approval-meta">
                          <span>{approval.project}</span>
                          {approval.amount != null && <span className="amt">{peso(approval.amount)}</span>}
                          <span>{approval.days_waiting ?? 0}d waiting</span>
                          {approval.requested_by && (
                            <span>{approval.requested_by}</span>
                          )}
                        </div>
                        {isOwn && (
                          <div className="program-warning">
                            You cannot approve a request you created
                          </div>
                        )}
                      </div>
                      <div className="pl-approval-actions">
                        <button
                          type="button"
                          className="program-btn sm primary"
                          onClick={() => { setFeedback(null); setOpenId(approval.id); }}
                        >
                          Review
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
          )}

          <div className="pl-row pl-row-main">
            <section className="program-card" aria-labelledby="pl-projects-title">
              <div className="program-card-head">
                <div>
                  <div className="program-card-title" id="pl-projects-title">Projects</div>
                </div>
                <Link className="program-card-link" to="/program-projects">View projects</Link>
              </div>

              <ul className="pl-spend-list" aria-labelledby="pl-projects-title">
                {projectRows.map((project) => (
                  <li className="pl-spend-row" key={project.id}>
                    <div className="pl-spend-main">
                      <div className="pl-spend-title">
                        <Link className="pl-project-link" to={`/program-projects/${project.id}`} title={project.title}><b>{project.title}</b></Link>
                        <span>{project.code}{project.funder ? ` · ${project.funder}` : ''}</span>
                      </div>
                      <div className="pl-bar-line">
                        <span className="pl-bar-label">Spent</span>
                        <div className="pl-track">
                          <span
                            className={Number(project.spent_pct) > Number(project.time_pct) ? 'is-warn' : ''}
                            style={{ width: `${clampPct(project.spent_pct)}%` }}
                          />
                        </div>
                        <b>{formatPct(project.spent_pct)}</b>
                      </div>
                      <div className="pl-bar-line is-time">
                        <span className="pl-bar-label">Time</span>
                        <div className="pl-track">
                          <span style={{ width: `${clampPct(project.time_pct)}%` }} />
                        </div>
                        <b>{formatPct(project.time_pct)}</b>
                      </div>
                      {project.health_reason && <div className="pl-health-reason">{project.health_reason}</div>}
                    </div>
                    <div className="pl-spend-side">
                      <ProgramPill value={project.health} />
                      {project.tranche_status && (
                        <ProgramPill value={project.tranche_status} label={`Releases: ${project.tranche_status}`} />
                      )}
                      {project.receipt_compliance_pct != null && (
                        <span className="pl-spend-receipts">
                          Receipts <b>{formatPct(project.receipt_compliance_pct)}</b>
                        </span>
                      )}
                      <span>{peso(project.budget)}</span>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
            <div className="pl-row-stack">
              <section className="program-card pl-wallet pl-stretch">
                <div className="program-card-head">
                  <div>
                    <div className="program-card-title">Funding sources</div>
                  </div>
                </div>

                <div className="pl-wallet-hero">
                  <span>Not yet released</span>
                  <b><AnimatedNumber value={notYetReleased} format={peso} /></b>
                  <div
                    className="pl-track pl-track-gold"
                    role="progressbar"
                    aria-label="Released of allocated"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(clampPct(releasedPct))}
                  >
                    <span style={{ width: `${clampPct(releasedPct)}%` }} />
                  </div>
                  <div className="pl-wallet-split">
                    <div><span>Allocated</span><b><AnimatedNumber value={budget} format={peso} /></b></div>
                    <div><span>Released</span><b><AnimatedNumber value={released} format={peso} /></b></div>
                  </div>
                </div>

                <div className="pl-fund-list">
                  {fundingSources.slice(0, 4).map((source) => (
                    <div className="pl-fund-row" key={source.funder}>
                      <div className="pl-fund-top">
                        <b>{source.funder}</b>
                        <span>{source.projects} project{source.projects === 1 ? '' : 's'}</span>
                      </div>
                      <div className="pl-track">
                        <span style={{ width: `${clampPct(source.released_pct)}%` }} />
                      </div>
                      <div className="pl-fund-meta">
                        <span>{formatPct(source.released_pct)} released</span>
                        <b><AnimatedNumber value={source.allocated} format={peso} /></b>
                      </div>
                    </div>
                  ))}
                </div>

              </section>
            </div>
          </div>

          <div className="pl-row pl-row-trend">
            <MonthlyExpenseTrend months={monthlyExpenses} />
            <PsMooeCard summary={data.category_summary} />
          </div>


        </>
      )}

      <ApprovalPanel key={openId ?? 'closed'} approvalId={openId} onClose={closePanel} onDecided={handleDecided} />
    </>
  );
}
