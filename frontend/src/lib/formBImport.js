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

/** The banner after an import: "Imported 5 line items (2 need fixing)". */
export function importedText(count, fix = 0) {
  const fixing = fix > 0 ? ` (${fix} ${fix === 1 ? 'needs' : 'need'} fixing)` : '';
  return `Imported ${count} line ${count === 1 ? 'item' : 'items'}${fixing}`;
}

/** Row status from the server (FormBImportService): saved as it is, saved and shown red, not imported. */
export const ROW_STATUS = { ok: 'ok', fix: 'fix', error: 'error' };

/** Add to the current draft (default) or Replace the current draft. */
export const IMPORT_MODES = { add: 'add', replace: 'replace' };

/** Before a file is chosen: the upload area only (no step indicator). */
export function initialImportState() {
  return { view: 'upload', file: null, preview: null, busy: false, importing: false, error: '', showAll: false, mode: IMPORT_MODES.add };
}

/**
 * parsing (a file was chosen, or the mode changed: the same file is read
 * again) -> parsed (the review, in the mode the server used) | failed
 * (stays where it was, with the message); chooseAnother -> the upload area
 * again; importing -> failed | (the dialog closes); showAll.
 */
export function importReducer(state, action) {
  switch (action.type) {
    case 'parsing':
      return { ...state, busy: true, error: '', file: action.file, mode: action.mode ?? state.mode };
    case 'parsed':
      return { ...state, view: 'review', busy: false, error: '', preview: action.preview, showAll: false, mode: action.preview?.mode ?? IMPORT_MODES.add };
    case 'failed':
      // In the review the shown rows stay, in the mode they were read in.
      return state.view === 'review'
        ? { ...state, busy: false, importing: false, error: action.error, mode: state.preview?.mode ?? IMPORT_MODES.add }
        : { ...state, busy: false, importing: false, error: action.error, file: null };
    case 'chooseAnother':
      return initialImportState();
    case 'importing':
      return { ...state, busy: true, importing: true, error: '' };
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
 * The table rows: rows that cannot be imported first, then rows imported
 * to be fixed (each in file order), then the ready rows. Until "show all",
 * only the first two kinds are listed when there are any; `hiddenReady`
 * counts the ready rows not shown.
 */
export function visibleRows(rows, showAll = false) {
  const list = rows ?? [];
  const errors = list.filter((row) => row.status === ROW_STATUS.error);
  const fix = list.filter((row) => row.status === ROW_STATUS.fix);
  const ready = list.filter((row) => row.status === ROW_STATUS.ok);
  const first = [...errors, ...fix];
  if (showAll || first.length === 0) return { rows: [...first, ...ready], hiddenReady: 0, errorsFirst: first.length > 0 };
  return { rows: first, hiddenReady: ready.length, errorsFirst: true };
}

/**
 * "Rate: Enter the rate." for each message of a row. A message with a
 * `code` (a row to fix) is shown as the LIB will show it, already worded.
 */
export function rowErrorLines(row) {
  return (row.errors ?? []).map(({ column, message, code }) => (!code && COLUMN_LABELS[column] ? `${COLUMN_LABELS[column]}: ${message}` : message));
}

const isNumber = (value) => value !== null && value !== '' && Number.isFinite(Number(value));

/** Mark, its words and the row class per status: text plus icon, never color alone. */
const ROW_MARKS = {
  ok: { mark: '✓', markLabel: 'Ready', className: 'is-ok' },
  fix: { mark: '!', markLabel: 'Imported, needs fixing', className: 'is-fix' },
  error: { mark: '✕', markLabel: "Can't import", className: 'is-error' },
};

/** One table row: mark, row #, Class · group, Item, Qty × rate × periods, counterpart, funder. */
export function rowCells(row, formatPeso) {
  const v = row.values ?? {};
  const status = ROW_MARKS[row.status] ? row.status : ROW_STATUS.error;
  const saved = status !== ROW_STATUS.error;
  const group = [v.expense_group, v.sub_group].filter((part) => part != null && String(part).trim() !== '').join(' › ');
  const rate = isNumber(v.rate) ? formatPeso(Number(v.rate)) : (v.rate || '—');
  const unit = v.paid === 'Monthly' ? (Number(v.periods) === 1 ? 'month' : 'months') : (v.paid === 'Quarterly' ? (Number(v.periods) === 1 ? 'quarter' : 'quarters') : '');
  const periods = v.periods != null && v.periods !== '' ? ` × ${v.periods}${unit ? ` ${unit}` : ''}` : ' · one time';
  return {
    key: row.row,
    ok: status === ROW_STATUS.ok,
    status,
    ...ROW_MARKS[status],
    number: row.row,
    classGroup: `${v.category || '—'} · ${group || '—'}`,
    item: v.item || '—',
    computation: `${v.quantity !== '' && v.quantity != null ? v.quantity : '—'} × ${rate}${periods}`,
    counterpart: saved ? formatPeso(Number(row.implementing_agency_amount) || 0) : (isNumber(v.msu_counterpart) ? formatPeso(Number(v.msu_counterpart)) : '—'),
    funder: saved ? formatPeso(Number(row.funder_amount) || 0) : '—',
    errors: rowErrorLines(row),
  };
}

/**
 * The tiles: rows to import (ok and fix), of those the ones to fix, the
 * rows that cannot be imported, and the funder / counterpart totals of the
 * rows to import.
 */
export function importTiles(preview, words, formatPeso) {
  const counts = { ready: 0, fix: 0, errors: 0, ...preview?.counts };
  const ready = preview?.totals?.ready ?? { funder: 0, counterpart: 0 };
  return [
    { key: 'ready', label: 'To import', value: rowsText(counts.ready), tone: counts.ready > 0 ? 'ok' : 'neutral', icon: '✓' },
    { key: 'fix', label: 'Need fixing', value: rowsText(counts.fix), tone: counts.fix > 0 ? 'fix' : 'neutral', icon: counts.fix > 0 ? '!' : '✓' },
    { key: 'errors', label: "Can't import", value: rowsText(counts.errors), tone: counts.errors > 0 ? 'error' : 'neutral', icon: counts.errors > 0 ? '✕' : '✓' },
    { key: 'funder', label: `${words.funder} total`, value: formatPeso(ready.funder), tone: 'neutral' },
    { key: 'counterpart', label: `${words.agency} counterpart`, value: formatPeso(ready.counterpart), tone: 'neutral' },
  ];
}

/**
 * The mode the review should switch to on its own after the first read,
 * or null: Replace when the draft has line items, Replace is allowed, and
 * every row to import repeats a name already in the draft (adding would
 * double the whole LIB).
 */
export function defaultMode(preview) {
  const counts = preview?.counts ?? {};
  const replace = preview?.replace ?? {};
  if ((preview?.mode ?? IMPORT_MODES.add) !== IMPORT_MODES.add) return null;
  if (!replace.allowed || !(replace.existing > 0) || !(counts.ready > 0)) return null;
  return counts.duplicates_saved === counts.ready ? IMPORT_MODES.replace : null;
}

/**
 * The two choices while the draft has line items (none otherwise: there is
 * nothing to replace). Replace is disabled with the server's reason when
 * something already points at the draft.
 */
export function modeOptions(preview) {
  const replace = preview?.replace ?? {};
  const existing = Number(replace.existing) || 0;
  if (existing === 0) return [];
  const items = `${existing} line ${existing === 1 ? 'item' : 'items'}`;
  return [
    { value: IMPORT_MODES.add, label: 'Add to the current draft', hint: `Keeps the ${items} already in the draft.`, disabled: false },
    {
      value: IMPORT_MODES.replace,
      label: 'Replace the current draft',
      hint: replace.allowed ? `Removes the ${items} in the draft and puts the file's rows in their place, in one step.` : (replace.reason || 'The draft cannot be replaced.'),
      disabled: !replace.allowed,
    },
  ];
}

/** Under the Import button when rows will be saved to be fixed. */
export const FIX_NOTE = "Rows that need fixing are marked red in the LIB. You can't submit it until they are fixed.";

/**
 * The note under the Import button. In Add mode a row with the name of a
 * line item already in the draft turns that draft item red too, so the LIB
 * then shows more red rows than "need fixing" here: say how many.
 */
export function importNote(preview) {
  if ((preview?.counts?.fix ?? 0) === 0) return '';
  const draft = Number(preview?.counts?.draft_fix) || 0;
  if (draft === 0) return FIX_NOTE;
  return `${FIX_NOTE} ${draft === 1
    ? '1 line item already in the draft has the same name as a row and will be marked red too.'
    : `${draft} line items already in the draft have the same name as a row and will be marked red too.`}`;
}

/** Below the checks: what the import does to the draft. */
export function modeNote(preview, mode) {
  const existing = mode === IMPORT_MODES.replace ? Number(preview?.replace?.existing) || 0 : preview?.totals?.existing?.count ?? 0;
  return mode === IMPORT_MODES.replace
    ? `Replaces the ${existing} line ${existing === 1 ? 'item' : 'items'} in the current draft.`
    : `Adds to the current Draft items (${existing} now).`;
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

/**
 * "Import N rows", or "Import N rows (M need fixing)": N counts every row
 * that will be saved, M those shown red afterwards. Disabled with nothing
 * to import, outside the review, or while working.
 */
export function importButton(state) {
  const count = state.preview?.counts?.ready ?? 0;
  const fix = state.preview?.counts?.fix ?? 0;
  return {
    label: state.importing ? 'Importing…' : `Import ${rowsText(count)}${fix > 0 ? ` (${fix} need fixing)` : ''}`,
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
