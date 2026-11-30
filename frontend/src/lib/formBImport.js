import { summaryRow } from './libStatus.js';

/**
 * The "Import line items" modal (components/projects/FormBImport.jsx) as
 * plain functions: its state, which blocks it shows, the row order, tiles,
 * check lines and button. Display only: the server (FormBImportService)
 * reads and checks the file on the preview AND again on the import, and
 * computes every amount; nothing here decides what is saved.
 */

/** Same limits as backend FormBImportService. */
export const IMPORT_LIMITS = { bytes: 1048576, rows: 300 };

/** CSV column => label for messages ("budget" is the total budget check). */
export const COLUMN_LABELS = {
  category: 'Category',
  cost_type: 'Cost type',
  expense_group: 'Expense group',
  sub_group: 'Sub-group',
  item: 'Item',
  quantity: 'Quantity',
  rate: 'Rate',
  paid: 'Paid',
  periods: 'Periods',
  msu_counterpart: 'Counterpart',
  budget: 'Total budget',
};

export const rowsText = (count) => `${count} ${count === 1 ? 'row' : 'rows'}`;

/** The banner after an import. */
export function importedText(count) {
  return `Imported ${count} line ${count === 1 ? 'item' : 'items'}`;
}

/** Before a file is chosen: the upload area only (no step indicator). */
export function initialImportState() {
  return { view: 'upload', file: null, preview: null, busy: false, error: '', showAll: false };
}

/**
 * parsing (a file was chosen) -> parsed (the review) | failed (stays where
 * it was, with the message); chooseAnother -> the upload area again;
 * importing -> failed | (the dialog closes); showAll.
 */
export function importReducer(state, action) {
  switch (action.type) {
    case 'parsing':
      return { ...state, busy: true, error: '', file: action.file };
    case 'parsed':
      return { ...state, view: 'review', busy: false, error: '', preview: action.preview, showAll: false };
    case 'failed':
      return state.view === 'review'
        ? { ...state, busy: false, error: action.error }
        : { ...state, busy: false, error: action.error, file: null };
    case 'chooseAnother':
      return initialImportState();
    case 'importing':
      return { ...state, busy: true, error: '' };
    case 'showAll':
      return { ...state, showAll: true };
    default:
      return state;
  }
}

/** The blocks the modal shows: never a step indicator. */
export function importSections(state) {
  return state.view === 'review'
    ? ['file', 'tiles', 'table', 'check']
    : ['upload', 'template', 'guide'];
}

/** An early message for a chosen file (the server checks again, including the content). */
export function fileProblem(file) {
  if (!file) return 'Choose a CSV file.';
  if (!/\.csv$/i.test(String(file.name ?? ''))) return 'Choose a .csv file. In Excel: File › Save As › "CSV UTF-8 (Comma delimited)".';
  if (Number(file.size) > IMPORT_LIMITS.bytes) return 'The file is larger than 1 MB. Split it into smaller files.';
  if (Number(file.size) === 0) return 'The file is empty.';
  return null;
}

/** FileField's `prepare` for a CSV: the file as it is, or the early message. */
export function prepareCsv(file) {
  const problem = fileProblem(file);
  return problem ? { error: problem } : { file, originalSize: file.size, finalSize: file.size, note: null };
}

/**
 * The table rows: rows that need fixing first (in file order), then the
 * ready rows. Until "show all", only the rows that need fixing are listed
 * when there are any; `hiddenReady` counts the ready rows not shown.
 */
export function visibleRows(rows, showAll = false) {
  const list = rows ?? [];
  const errors = list.filter((row) => row.status !== 'ok');
  const ready = list.filter((row) => row.status === 'ok');
  if (showAll || errors.length === 0) return { rows: [...errors, ...ready], hiddenReady: 0, errorsFirst: errors.length > 0 };
  return { rows: errors, hiddenReady: ready.length, errorsFirst: true };
}

/** "Rate: Enter the rate." for each message of a row. */
export function rowErrorLines(row) {
  return (row.errors ?? []).map(({ column, message }) => (COLUMN_LABELS[column] ? `${COLUMN_LABELS[column]}: ${message}` : message));
}

const isNumber = (value) => value !== null && value !== '' && Number.isFinite(Number(value));

/** One table row: mark, row #, Class · group, Item, Qty × rate × periods, counterpart, funder. */
export function rowCells(row, formatPeso) {
  const v = row.values ?? {};
  const ok = row.status === 'ok';
  const group = [v.expense_group, v.sub_group].filter((part) => part != null && String(part).trim() !== '').join(' › ');
  const rate = isNumber(v.rate) ? formatPeso(Number(v.rate)) : (v.rate || '—');
  const unit = v.paid === 'Monthly' ? (Number(v.periods) === 1 ? 'month' : 'months') : (v.paid === 'Quarterly' ? (Number(v.periods) === 1 ? 'quarter' : 'quarters') : '');
  const periods = v.periods != null && v.periods !== '' ? ` × ${v.periods}${unit ? ` ${unit}` : ''}` : ' · one time';
  return {
    key: row.row,
    ok,
    mark: ok ? '✓' : '!',
    markLabel: ok ? 'Ready' : 'Needs fixing',
    number: row.row,
    classGroup: `${v.category || '—'} · ${group || '—'}`,
    item: v.item || '—',
    computation: `${v.quantity || '—'} × ${rate}${periods}`,
    counterpart: ok ? formatPeso(Number(row.implementing_agency_amount) || 0) : (isNumber(v.msu_counterpart) ? formatPeso(Number(v.msu_counterpart)) : '—'),
    funder: ok ? formatPeso(Number(row.funder_amount) || 0) : '—',
    errors: rowErrorLines(row),
  };
}

/** The four tiles: ready rows (green), rows to fix (red), and the funder / counterpart totals of the ready rows. */
export function importTiles(preview, words, formatPeso) {
  const counts = preview?.counts ?? { ready: 0, errors: 0 };
  const ready = preview?.totals?.ready ?? { funder: 0, counterpart: 0 };
  return [
    { key: 'ready', label: 'Ready to import', value: rowsText(counts.ready), tone: 'ok', icon: '✓' },
    { key: 'errors', label: 'Need fixing', value: rowsText(counts.errors), tone: counts.errors > 0 ? 'error' : 'neutral', icon: counts.errors > 0 ? '!' : '✓' },
    { key: 'funder', label: `${words.funder} total`, value: formatPeso(ready.funder), tone: 'neutral' },
    { key: 'counterpart', label: `${words.agency} counterpart`, value: formatPeso(ready.counterpart), tone: 'neutral' },
  ];
}

/**
 * The check lines: the funder total after the import (current Draft items
 * + ready rows) against the MOA grant, and the allocated total against the
 * total budget: "✓ Matches" / "⚠ ₱X short" / "⚠ ₱X over".
 */
export function importChecks(totals, words, formatPeso) {
  const after = totals?.after ?? { funder: 0, allocated: 0 };
  const grant = summaryRow(`${words.funder} ${formatPeso(after.funder)} vs MOA grant`, after.funder, totals?.grant, formatPeso, 'MOA grant not entered');
  const budget = summaryRow(`Allocated ${formatPeso(after.allocated)} vs total budget`, after.allocated, totals?.total_budget, formatPeso, 'Total budget not set');
  return [grant, budget].map((row) => ({
    label: row.target != null ? `${row.label} ${formatPeso(row.target)}` : row.label,
    status: row.status,
    state: row.state,
  }));
}

/** "Import N rows": disabled with no ready rows, outside the review, or while working. */
export function importButton(state) {
  const count = state.preview?.counts?.ready ?? 0;
  return {
    label: state.busy && state.view === 'review' ? 'Importing…' : `Import ${rowsText(count)}`,
    disabled: state.busy || state.view !== 'review' || count === 0,
  };
}

/**
 * The Column guide: each column, whether the file must have it, and the
 * values it takes. `lists` is setup.expense_groups (backend ExpenseGroups,
 * the one list); `words` from lineItemLabels.
 */
export function columnGuide(lists, words) {
  const groups = lists?.groups ?? {};
  const subgroups = lists?.subgroups ?? {};
  return [
    { column: 'category', required: true, values: ['PS', 'MOOE'] },
    { column: 'cost_type', required: false, values: ['Direct', 'Indirect'], note: 'Blank = Direct.' },
    {
      column: 'expense_group',
      required: true,
      values: [...Object.entries(groups).map(([type, names]) => `${type}: ${names.join(', ')}`), 'Other: <name>'],
      note: 'A standard group of the category, or "Other: <name>" for a group of your own.',
    },
    {
      column: 'sub_group',
      required: false,
      values: [...Object.entries(subgroups).map(([group, names]) => `${group}: ${names.join(', ')}`), 'Other: <name>'],
      note: 'Blank = none.',
    },
    { column: 'item', required: true, values: ['Text, up to 150 characters'] },
    { column: 'quantity', required: true, values: ['Whole number from 1 to 9,999'] },
    { column: 'rate', required: true, values: ['Peso amount, e.g. 8,800.00 or ₱8,800'], note: `₱0 only when there is an ${words.agency} counterpart.` },
    { column: 'paid', required: false, values: ['One time', 'Monthly', 'Quarterly'], note: 'Blank = One time.' },
    { column: 'periods', required: false, values: ['Number of months or quarters, 1 to 120'], note: 'Leave blank for One time.' },
    { column: 'msu_counterpart', required: false, values: ['Peso amount'], note: `The ${words.agency} counterpart. Blank = 0.` },
  ];
}
