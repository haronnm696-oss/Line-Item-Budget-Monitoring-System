import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { SkeletonTable } from '../../components/Skeleton';
import { fetchProgramOverview } from '../../api/program';
import { formatPct, peso } from '../../components/money';
import { formatInManila } from '../../lib/datetime';
import ProgramPill from '../../components/program/ProgramPill';
import { printHtmlDocument } from '../../lib/download';
import { executiveReportHtml, healthSummaryText } from '../../lib/programReports';
import { ROLE_MAP } from '../../lib/roles';
import Pagination from '../../components/common/Pagination';
import { usePagedRows } from '../../lib/usePagedRows';

function messageFor(error, fallback) {
  return error?.response?.data?.message || fallback;
}

function formatGenerated(date) {
  return formatInManila(date, {
    month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}

/**
 * Printable executive report (/program-reports/executive?funder=).
 * Uses the Overview payload as is: no numbers are computed here except the
 * same fallbacks the Overview uses when a KPI field is missing.
 */
export default function ProgramExecutiveReport() {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const funder = searchParams.get('funder') ?? '';
  const autoPrint = searchParams.get('print') === '1';
  const requestKey = funder;

  const [result, setResult] = useState(null); // { key, payload, generatedAt }
  const [failure, setFailure] = useState(null); // { key, message }
  const printedRef = useRef(false);

  useEffect(() => {
    let alive = true;
    fetchProgramOverview(funder)
      .then((payload) => {
        if (alive) setResult({ key: requestKey, payload, generatedAt: new Date() });
      })
      .catch((error) => {
        if (alive) setFailure({ key: requestKey, message: messageFor(error, 'Unable to load the executive report.') });
      });
    return () => { alive = false; };
  }, [funder, requestKey]);

  const ready = result?.key === requestKey;
  const error = failure?.key === requestKey ? failure.message : '';

  const payload = ready ? result.payload : null;
  const kpis = payload?.kpis ?? {};
  const projects = Array.isArray(payload?.projects) ? payload.projects : [];
  const rows = [...projects].sort((a, b) => (Number(b.budget) || 0) - (Number(a.budget) || 0));
  const funders = Array.isArray(payload?.funders) ? payload.funders : [];
  // On screen PAGE_SIZE projects a page (?page=); Print / Save as PDF still lists every project.
  const paged = usePagedRows(rows, { resetKey: funder });
  const listTop = useRef(null);
  const funderLabel = funder
    ? (funders.find((agency) => String(agency.id) === String(funder))?.label ?? `Funder #${funder}`)
    : 'All funders';

  // The printed report: the official layout (lib/programReports.js),
  // prepared by the Program Leader; "Approved by" is a blank line for the
  // Vice Chancellor for Research and Extension.
  function printReport() {
    if (!payload) return;
    printHtmlDocument(executiveReportHtml({
      payload,
      funderLabel,
      preparedBy: { name: user?.name, role: ROLE_MAP.PRG.label },
    }), { title: `Executive report · ${funderLabel}` });
  }

  // "Download PDF" on the Reports page opens this view with ?print=1.
  // Print once, after the report has loaded, then drop the flag so a
  // reload does not print again.
  useEffect(() => {
    if (!autoPrint || !ready || printedRef.current) return;
    printedRef.current = true;
    printReport();
    const next = new URLSearchParams(searchParams);
    next.delete('print');
    setSearchParams(next, { replace: true });
  });

  // Same fields and fallbacks as the Overview KPI cards.
  const budget = Number(kpis.portfolio_budget) || 0;
  const spent = Number(kpis.total_spent ?? kpis.total_disbursed) || 0;
  const remaining = kpis.remaining != null ? Number(kpis.remaining) : budget - spent;
  const pending = Number(kpis.pending_approvals_total ?? kpis.pending_approvals ?? 0) || 0;

  const summary = [
    ['Total budget', peso(budget)],
    [`Total spent (${formatPct(kpis.utilization_pct ?? 0)})`, peso(spent)],
    ['Remaining balance', peso(remaining)],
    ['Pending approvals', String(pending)],
    ['Project health', healthSummaryText(kpis.health)],
    ['Average receipt compliance', kpis.avg_receipt_compliance != null ? formatPct(kpis.avg_receipt_compliance) : '—'],
  ];

  return (
    <>
      <div className="er-toolbar no-print">
        <span className="spacer" />
        <button
          type="button"
          className="program-btn primary"
          onClick={printReport}
          disabled={!ready}
        >
          Print / Save as PDF
        </button>
      </div>

      {error && (
        <div className="program-banner error no-print" role="alert">{error}</div>
      )}

      {!ready && !error && (
        <SkeletonTable rows={6} columns={5} label="Preparing the executive report…" />
      )}

      {ready && (
        <article className="program-card er-doc" aria-labelledby="er-doc-title">
          <header className="er-head">
            <div className="er-org">LIB Monitoring System · MSU–Main Campus</div>
            <h1 className="er-title" id="er-doc-title">Executive report</h1>
            <dl className="er-meta">
              <div><dt>Funding source</dt><dd>{funderLabel}</dd></div>
              <div><dt>Generated</dt><dd>{formatGenerated(result.generatedAt)} by {user?.name ?? 'Unknown user'}</dd></div>
            </dl>
          </header>

          <section className="er-section" aria-labelledby="er-summary-title">
            <h2 className="er-h2" id="er-summary-title">Summary</h2>
            <table className="er-table er-summary">
              <tbody>
                {summary.map(([label, value]) => (
                  <tr key={label}>
                    <th scope="row">{label}</th>
                    <td className="r num">{value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="er-section" aria-labelledby="er-projects-title" ref={listTop}>
            <h2 className="er-h2" id="er-projects-title">All projects</h2>
            {rows.length === 0 ? (
              <p className="er-empty">No projects match this funding source.</p>
            ) : (
              <div className="er-scroll">
                <table className="er-table">
                  <thead>
                    <tr>
                      <th scope="col">Project</th>
                      <th scope="col">Code</th>
                      <th scope="col">Funder</th>
                      <th scope="col">Project leader</th>
                      <th scope="col" className="r">Approved budget</th>
                      <th scope="col" className="r">Spent</th>
                      <th scope="col" className="r">Remaining</th>
                      <th scope="col" className="r">Utilization</th>
                      <th scope="col">Health</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paged.shown.map((row) => (
                      <tr key={row.id}>
                        <td>{row.title}</td>
                        <td className="er-code">{row.code}</td>
                        <td>{row.funder || '—'}</td>
                        <td>{row.project_leader || '—'}</td>
                        <td className="r num">{peso(row.budget ?? 0)}</td>
                        <td className="r num">{peso(row.spent ?? 0)}</td>
                        <td className="r num">{peso(row.remaining ?? 0)}</td>
                        <td className="r num">{formatPct(row.spent_pct ?? 0)}</td>
                        <td><ProgramPill value={row.health} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {rows.length > 0 && <Pagination {...paged.pager} scrollTarget={listTop} noun="projects" />}
          </section>
        </article>
      )}
    </>
  );
}
