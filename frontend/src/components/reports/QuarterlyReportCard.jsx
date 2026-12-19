import { useState } from 'react';
import { ENDPOINTS } from '../../api/endpoints';
import { useApiData } from '../../lib/useApiData';
import { SkeletonRows } from '../Skeleton';
import { printHtmlDocument, saveBlob } from '../../lib/download';
import {
  categoryRows, QUARTER_OPTIONS, QUARTERLY_BASIS, quarterlyCsv, quarterlyDocumentHtml, quarterlyFileName, quarterOf,
} from '../../lib/quarterlyReport';
import { reportDownloadOptions } from '../../lib/reportDownloads';
import DownloadMenu from '../DownloadMenu';
import { formatPct, peso } from '../money';
import { QuarterTrendChart, SpentRemainingChart } from './QuarterlyCharts';

const COLUMNS = ['Allocated (LIB)', 'Spent this quarter', 'Cumulative', 'Remaining', 'Used'];

/**
 * The Quarterly financial report of one project (Reports page, and the
 * Program Leader's project Disbursements tab): Year and Quarter (defaults
 * from the backend), the PS / MOOE / Total table, two charts and the PDF /
 * CSV downloads. Numbers come from GET /reports/quarterly only.
 *
 *   project      the project for the printed info block (title, code, leader…)
 *   signatories  the project detail's signatories (printed signature block)
 *   preparedBy   { id, name, role } of the signed-in user
 *   nested       inside another card (no frame of its own)
 */
export default function QuarterlyReportCard({ projectId, project, signatories, preparedBy, nested = false, idPrefix = 'qr' }) {
  const [year, setYear] = useState(null);
  const [quarter, setQuarter] = useState(null);
  const [knownYears, setKnownYears] = useState([]);
  const [chosenFor, setChosenFor] = useState(projectId);
  const url = projectId ? `${ENDPOINTS.quarterlyReport(projectId)}${year ? `?year=${year}` : ''}` : '';
  const state = useApiData(url);
  const report = state.status === 'ready' ? state.data : null;

  // Another project: back to its own defaults.
  if (chosenFor !== projectId) {
    setChosenFor(projectId);
    setYear(null);
    setQuarter(null);
    setKnownYears([]);
  }
  // The Year list stays while another year loads.
  if (report?.years && report.years !== knownYears) {
    setKnownYears(report.years ?? []);
  }

  const shownYear = year ?? report?.year ?? null;
  const shownQuarter = quarter ?? report?.default?.quarter ?? 1;
  const yearOptions = knownYears.length ? knownYears : shownYear ? [shownYear] : [];
  const current = quarterOf(report, shownQuarter);
  const rows = categoryRows(current);
  const quarterLabel = `Q${shownQuarter} ${shownYear ?? ''}`.trim();

  function downloadPdf() {
    if (!report) return;
    printHtmlDocument(quarterlyDocumentHtml(report, shownQuarter, { project, signatories, preparedBy }));
  }

  function downloadCsv() {
    if (!report) return;
    const blob = new Blob([quarterlyCsv(report, shownQuarter)], { type: 'text/csv;charset=utf-8;' });
    saveBlob(blob, quarterlyFileName(report, shownQuarter, 'csv'));
  }

  const actions = { pdf: downloadPdf, csv: downloadCsv };
  const titleId = `${idPrefix}-title`;

  return (
    <section className={nested ? 'qr qr-nested' : 'program-card qr'} aria-labelledby={titleId}>
      <div className="qr-head">
        <div className="qr-head-text">
          <h3 className="program-card-title" id={titleId}>Quarterly financial report</h3>
          <p className="program-card-sub">
            {report && (
              <>
                <span className="qr-period">{quarterLabel}</span>
                <span aria-hidden="true"> · </span>
              </>
            )}
            {QUARTERLY_BASIS}
          </p>
        </div>
        <div className="qr-head-actions">
          <DownloadMenu
            label="Quarterly financial report"
            buttonClassName="program-btn"
            align="end"
            disabled={!report}
            options={reportDownloadOptions('quarterly').map((option) => ({ ...option, onSelect: actions[option.key] }))}
          />
        </div>
      </div>

      <div className="qr-filters" role="group" aria-label="Quarterly report period">
        <div className="program-field">
          <label htmlFor={`${idPrefix}-year`}>Year</label>
          <select
            id={`${idPrefix}-year`}
            className="program-select"
            value={shownYear ?? ''}
            disabled={!yearOptions.length}
            onChange={(e) => setYear(Number(e.target.value))}
          >
            {yearOptions.length ? yearOptions.map((y) => <option key={y} value={y}>{y}</option>) : <option value="">Loading…</option>}
          </select>
        </div>
        <div className="program-field">
          <label htmlFor={`${idPrefix}-quarter`}>Quarter</label>
          <select
            id={`${idPrefix}-quarter`}
            className="program-select"
            value={shownQuarter}
            onChange={(e) => setQuarter(Number(e.target.value))}
          >
            {QUARTER_OPTIONS.map((q) => <option key={q.value} value={q.value}>{q.label}</option>)}
          </select>
        </div>
      </div>

      {(state.status === 'loading' || state.status === 'idle') && (
        <SkeletonRows rows={4} label="Loading the quarterly report…" />
      )}
      {state.status === 'error' && (
        <div className="qr-state" role="alert">
          <span>{state.error?.message ?? 'Could not load the quarterly report.'}</span>
          <button type="button" className="program-btn sm" onClick={state.retry}>Try again</button>
        </div>
      )}

      {report && (
        <>
          <div className="qr-table-wrap">
            <table className="program-table qr-table">
              <caption className="pa-sr-only">{`Quarterly financial report, ${quarterLabel}`}</caption>
              <thead>
                <tr>
                  <th scope="col">Category</th>
                  {COLUMNS.map((c) => <th scope="col" className="num" key={c}>{c}</th>)}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key} className={r.total ? 'qr-total' : undefined}>
                    <th scope="row">{r.label}</th>
                    <td className="num" data-label="Allocated (LIB)">{peso(r.allocated)}</td>
                    <td className="num" data-label="Spent this quarter">{peso(r.spent_quarter)}</td>
                    <td className="num" data-label="Cumulative">{peso(r.cumulative)}</td>
                    <td className="num" data-label="Remaining">
                      {r.remaining < 0 && <span aria-hidden="true">⚠ </span>}{peso(r.remaining)}
                    </td>
                    <td className="num" data-label="Used">{formatPct(r.used_percent)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="qr-charts">
            <SpentRemainingChart rows={rows.filter((r) => !r.total)} quarterLabel={quarterLabel} />
            <QuarterTrendChart report={report} quarter={shownQuarter} />
          </div>
        </>
      )}
    </section>
  );
}
