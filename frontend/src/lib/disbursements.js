// The List of disbursements (GET /projects/:id/disbursements) and its
// "In routing" tab (GET /projects/:id/routing). Kept free of JSX so it can
// be unit-tested.

export const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** Calendar quarters: Q1 January–March … Q4 October–December. */
export const QUARTERS = [
  [1, 'Q1 (Jan–Mar)'],
  [2, 'Q2 (Apr–Jun)'],
  [3, 'Q3 (Jul–Sep)'],
  [4, 'Q4 (Oct–Dec)'],
];

/** The two tabs of the page. */
export const DISBURSEMENT_TABS = [
  ['list', 'Disbursements'],
  ['routing', 'In routing'],
];

/** Rows a page (the same numbered pagination as the other lists). */
export const DISBURSEMENTS_PER_PAGE = 10;

const whole = (value, min, max) => {
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};

/**
 * The filters as the page keeps them: year 2000–2100, month 1–12 or quarter
 * 1–4 (one or the other: a quarter wins, as the server refuses both).
 */
export function readFilters({ year, month, quarter } = {}) {
  const y = whole(year, 2000, 2100);
  const q = whole(quarter, 1, 4);
  const m = q ? null : whole(month, 1, 12);
  return { year: y, month: m, quarter: q };
}

/** "?year=2026&quarter=4" for the API ('' without filters). */
export function disbursementQuery(filters) {
  const { year, month, quarter } = readFilters(filters);
  const params = new URLSearchParams();
  if (year) params.set('year', String(year));
  if (month) params.set('month', String(month));
  if (quarter) params.set('quarter', String(quarter));
  const text = params.toString();
  return text ? `?${text}` : '';
}

/**
 * The Program Leader's list of every project (GET /program/disbursements):
 * the date filters plus a project id ('' or null: all projects).
 */
export function programDisbursementQuery(filters) {
  const base = disbursementQuery(filters);
  const project = whole(filters?.project, 1, Number.MAX_SAFE_INTEGER);
  if (!project) return base;
  return `${base ? `${base}&` : '?'}project=${project}`;
}

/** "PRJ-001 · Title" (with "(archived)"), or "—". */
export function projectLabel(project) {
  if (!project) return '—';
  const text = [project.code, project.title].filter(Boolean).join(' · ') || '—';
  return project.archived ? `${text} (archived)` : text;
}

/** The CSV columns of the List of disbursements (Project first on the Program Leader's list). */
export function disbursementCsvRows(rows, { withProject = false } = {}) {
  return (rows ?? []).map((row) => ({
    ...(withProject ? { 'Project code': row.project?.code ?? '', 'Project title': row.project?.title ?? '' } : {}),
    'Date issued': row.date ?? '',
    'Check no.': row.check_no ?? '',
    Payee: payeeText(row) === '—' ? '' : payeeText(row),
    Purpose: row.purpose ?? '',
    Reference: row.reference ?? '',
    'Line item': row.line_item ?? '',
    Category: row.category ?? '',
    Amount: Number(row.amount) || 0,
    'Prepared by': row.prepared_by ?? '',
  }));
}

/** The headers of disbursementCsvRows, in order. */
export function disbursementCsvHeaders({ withProject = false } = {}) {
  return [
    ...(withProject ? ['Project code', 'Project title'] : []),
    'Date issued', 'Check no.', 'Payee', 'Purpose', 'Reference', 'Line item', 'Category', 'Amount', 'Prepared by',
  ];
}

/** "October–December 2026", "March 2026", "2026", "All dates". */
export function filterLabel(filters) {
  const { year, month, quarter } = readFilters(filters);
  const span = quarter
    ? `${MONTHS[(quarter - 1) * 3]}–${MONTHS[(quarter - 1) * 3 + 2]}`
    : month ? MONTHS[month - 1] : '';
  const text = [span, year ?? ''].filter(Boolean).join(' ');
  return text || 'All dates';
}

/** Sum of the rows' amounts, to the centavo. */
export function listTotal(rows) {
  const cents = (rows ?? []).reduce((sum, row) => sum + Math.round((Number(row?.amount) || 0) * 100), 0);
  return cents / 100;
}

/**
 * Who a row's money went to. A payroll row lists the people paid when the
 * server sent their names (`people`: Project Leader, Finance/Admin,
 * Research Assistant, Program Leader); otherwise, as for a Researcher, only
 * the combined payee ("Personnel per payroll …").
 */
export function payeeText(row) {
  const people = Array.isArray(row?.people) ? row.people : null;
  if (row?.kind === 'payroll' && people && people.length > 0) {
    return people.length === 1 ? people[0] : `${people.length} people`;
  }
  return row?.payee || '—';
}

/** True when a payroll row can be expanded to show the people paid. */
export function hasPeople(row) {
  return row?.kind === 'payroll' && Array.isArray(row?.people) && row.people.length > 1;
}

/**
 * Where a payroll row's batch opens (its month on the Payroll page), or
 * null. The Project Leader reads the Research Assistant's Payroll page too.
 */
export function batchLink(row, role, projectId) {
  if (row?.kind !== 'payroll' || !row.payroll_batch_id || !['RA', 'PL', 'FIN'].includes(role)) return null;
  const params = new URLSearchParams();
  if (projectId) params.set('project', String(projectId));
  params.set('open', `payroll-${row.payroll_batch_id}`);
  return `/payroll?${params}`;
}

/**
 * One "In routing" row: where it is now and since when. `current_received_at`
 * is the day the current office received it; before the first office is
 * recorded it is waiting for the first office.
 */
export function routingWhere(row) {
  const office = row?.current_office_label ?? null;
  return {
    office: office ?? 'Not yet at an office',
    since: office ? (row?.current_received_at ?? null) : null,
    waitingFirst: !office,
  };
}

/** Whole days from a date (YYYY-MM-DD) to today; null without a date. */
export function daysSince(date, today = new Date()) {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const [y, m, d] = date.split('-').map(Number);
  const start = Date.UTC(y, m - 1, d);
  const end = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.max(0, Math.round((end - start) / 86400000));
}

/** The record kind label of a routing row. */
export function routingKind(row) {
  return row?.kind === 'payroll' ? 'Payroll' : 'Purchase request';
}
