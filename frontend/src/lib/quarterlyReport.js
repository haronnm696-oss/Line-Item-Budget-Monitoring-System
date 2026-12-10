/**
 * The Quarterly financial report (GET /api/projects/:id/reports/quarterly):
 * labels, the PS / MOOE / Total rows, the chart figures, the CSV rows and
 * the printed document. The numbers come from the backend
 * (QuarterlyReportService); nothing here recomputes spent.
 */
import { csvPct, formatPct } from '../components/money.js';
import { csvRows } from './csv.js';
import { escapeHtml } from './printForm.js';
import { projectInfo, projectSignatoriesFrom, reportDocumentHtml, reportGeneratedText, reportNoteHtml, reportTableHtml } from './reportTemplate.js';

export const QUARTERLY_BASIS = 'Counted by date issued. Cumulative adds every earlier quarter of the year.';

export const QUARTER_OPTIONS = [
  { value: 1, label: 'Q1 (Jan–Mar)' },
  { value: 2, label: 'Q2 (Apr–Jun)' },
  { value: 3, label: 'Q3 (Jul–Sep)' },
  { value: 4, label: 'Q4 (Oct–Dec)' },
];

export const CATEGORY_LABELS = {
  ps: 'Personal Services (PS)',
  mooe: 'MOOE',
  total: 'Total',
};

/** The system colors of the charts. */
export const QUARTERLY_COLORS = {
  ps: '#6F1D2A',
  mooe: '#BE9A3E',
  remaining: '#EADFCB',
  cumulative: '#2B2023',
};

const EMPTY_FIGURES = { allocated: 0, spent_quarter: 0, cumulative: 0, remaining: 0, used_percent: 0 };

/** "Quarterly Financial Report · Q3 2026". */
export function quarterlyTitle(quarter, year) {
  return `Quarterly Financial Report · Q${quarter} ${year}`;
}

/** One quarter of the report (1–4), or null. */
export function quarterOf(report, quarter) {
  return report?.quarters?.find((q) => Number(q.quarter) === Number(quarter)) ?? null;
}

/** The five amounts of a row as numbers (0 when missing). */
function figures(value) {
  return Object.fromEntries(Object.keys(EMPTY_FIGURES).map((key) => [key, Number(value?.[key]) || 0]));
}

/** The table rows: Personal Services (PS), MOOE, Total. */
export function categoryRows(quarter) {
  return ['ps', 'mooe', 'total'].map((key) => ({ key, label: CATEGORY_LABELS[key], ...figures(quarter?.[key]), total: key === 'total' }));
}

/** The line items of a quarter, PS first, with numbers (never strings). */
export function lineItemRows(quarter) {
  return (quarter?.line_items ?? []).map((item) => ({ ...item, ...figures(item) }));
}

/**
 * "Spent and remaining" bar of PS or MOOE: the share spent up to the end of
 * the quarter (allocated - remaining), capped at the bar; over budget when
 * more was spent than allocated.
 */
export function spentBar(row) {
  const allocated = Number(row?.allocated) || 0;
  const remaining = Number(row?.remaining) || 0;
  const spent = allocated - remaining;
  const share = allocated > 0 ? Math.min(100, Math.max(0, (spent / allocated) * 100)) : 0;
  return { allocated, spent, remaining, share, over: remaining < 0 };
}

/**
 * "Spending per quarter": PS and MOOE spent per quarter, the cumulative of
 * the year, and the top of the scale (the largest of them all). Quarters
 * after the selected one are `later` (drawn faded).
 */
export function quarterSeries(report, selected) {
  const quarters = [1, 2, 3, 4].map((number) => {
    const q = quarterOf(report, number);
    return {
      quarter: number,
      label: `Q${number}`,
      ps: Number(q?.ps?.spent_quarter) || 0,
      mooe: Number(q?.mooe?.spent_quarter) || 0,
      cumulative: Number(q?.total?.cumulative) || 0,
      selected: number === Number(selected),
      later: number > Number(selected),
    };
  });
  const top = Math.max(0, ...quarters.flatMap((q) => [q.ps, q.mooe, q.cumulative]));
  return { quarters, top };
}

/** The chart's text alternative. */
export function quarterSeriesLabel(series, year, peso) {
  return `Spending per quarter, ${year}: ${series.quarters
    .map((q) => `${q.label} PS ${peso(q.ps)}, MOOE ${peso(q.mooe)}, cumulative ${peso(q.cumulative)}`)
    .join('; ')}.`;
}

const CSV_HEADERS = ['Year', 'Quarter', 'Category', 'Line item', 'Allocated (LIB)', 'Spent this quarter', 'Cumulative', 'Remaining', 'Used %'];

/** CSV: every line item of the quarter, then the PS, MOOE and Total rows. */
export function quarterlyCsv(report, quarterNumber) {
  const quarter = quarterOf(report, quarterNumber);
  const base = { Year: report?.year ?? '', Quarter: `Q${quarterNumber}` };
  const row = (category, name, r) => ({
    ...base,
    Category: category,
    'Line item': name,
    'Allocated (LIB)': r.allocated,
    'Spent this quarter': r.spent_quarter,
    Cumulative: r.cumulative,
    Remaining: r.remaining,
    'Used %': csvPct(r.used_percent),
  });
  const rows = [
    ...lineItemRows(quarter).map((item) => row(item.category, item.line_item, item)),
    ...categoryRows(quarter).map((r) => row(r.label, r.total ? 'All line items' : `All ${r.key.toUpperCase()} line items`, r)),
  ];
  return csvRows(rows, CSV_HEADERS);
}

/** "MSU-001-quarterly-report-2026-Q3.csv". */
export function quarterlyFileName(report, quarterNumber, extension) {
  const code = String(report?.project?.code ?? 'project').replace(/[^A-Za-z0-9-]+/g, '-');
  return `${code}-quarterly-report-${report?.year ?? ''}-Q${quarterNumber}.${extension}`;
}

/**
 * The printed report: the PS / MOOE / Total table, then one table of line
 * items per category, in the official layout (lib/reportTemplate.js).
 */
export function quarterlyDocumentHtml(report, quarterNumber, { project, signatories, preparedBy, generatedAt = new Date(), escape = escapeHtml } = {}) {
  const quarter = quarterOf(report, quarterNumber);
  const title = quarterlyTitle(quarterNumber, report?.year ?? '');
  const amountColumns = [
    { label: 'Allocated (LIB)', amount: true }, { label: 'Spent this quarter', amount: true },
    { label: 'Cumulative', amount: true }, { label: 'Remaining', amount: true },
  ];
  const summary = reportTableHtml({
    columns: [{ label: 'Category' }, ...amountColumns, { label: 'Used' }],
    rows: categoryRows(quarter).map((r) => ({
      kind: r.total ? 'total' : undefined,
      cells: [r.label, r.allocated, r.spent_quarter, r.cumulative, r.remaining, { text: formatPct(r.used_percent), right: true }],
    })),
  }, escape);

  const items = lineItemRows(quarter);
  const sections = ['PS', 'MOOE'].map((type) => {
    const rows = items.filter((item) => item.category === type);
    const totals = categoryRows(quarter).find((r) => r.key === type.toLowerCase());
    return `<div class="rt-section-title">${escape(type === 'PS' ? 'Personal Services (PS)' : 'Maintenance and Other Operating Expenses (MOOE)')}</div>`
      + reportTableHtml({
        columns: [{ label: 'Line item' }, ...amountColumns],
        rows: [
          ...rows.map((item) => ({ cells: [item.line_item, item.allocated, item.spent_quarter, item.cumulative, item.remaining] })),
          ...(rows.length ? [{ kind: 'total', cells: [`TOTAL ${type}`, totals.allocated, totals.spent_quarter, totals.cumulative, totals.remaining] }] : []),
        ],
        empty: `No ${type} line items.`,
      }, escape);
  }).join('');

  const p = project ?? report?.project ?? {};
  return reportDocumentHtml({
    title,
    docTitle: `${title} · ${p.code ?? ''}`,
    filters: `${QUARTER_OPTIONS[quarterNumber - 1]?.label ?? `Q${quarterNumber}`} ${report?.year ?? ''} · ${p.title ?? ''}`,
    info: projectInfo(p, reportGeneratedText(generatedAt)),
    body: `<div class="rt-section-title">Summary</div>${summary}${reportNoteHtml(QUARTERLY_BASIS, escape)}${sections}`,
    signatories: projectSignatoriesFrom(signatories, preparedBy),
    generatedAt,
  }, escape);
}
