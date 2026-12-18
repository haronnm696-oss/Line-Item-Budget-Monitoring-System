import assert from 'node:assert/strict';
import test from 'node:test';

import {
  FIX_NOTE, columnGuide, defaultMode, fileProblem, importButton, importChecks, importNote, importReducer, importSections, importTiles,
  importedText, initialImportState, modeNote, modeOptions, prepareCsv, rowCells, rowErrorLines, visibleRows,
} from './formBImport.js';
import { lineItemLabels } from './lineItemForm.js';
import { apiDataState } from './apiDataState.js';

const peso = (n) => `₱${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const WORDS = lineItemLabels({ funder: 'MOST', implementing_agency: 'MSU' });

const ok = (row, item, funder) => ({
  row, status: 'ok', errors: [], funder_amount: funder, implementing_agency_amount: 0,
  values: { category: 'MOOE', expense_group: 'Utilities', sub_group: null, item, quantity: 1, rate: funder, paid: 'One time', periods: null, msu_counterpart: 0 },
});
const bad = (row, item) => ({
  row, status: 'error', errors: [{ column: 'rate', message: 'Enter the rate.' }], funder_amount: null, implementing_agency_amount: null,
  values: { category: 'MOOE', expense_group: 'Utilities', sub_group: null, item, quantity: '1', rate: '', paid: 'One time', periods: null, msu_counterpart: null },
});

// Saved but still wrong: the server's live check message (with a code), already worded.
const fix = (row, item, funder) => ({
  ...ok(row, item, funder), status: 'fix',
  errors: [{ column: 'item', message: 'Same name as another MOOE line item in this group. Rename or remove one.', code: 'duplicate_name' }],
});

const PREVIEW = {
  file: { name: 'form-b.csv', rows: 4 },
  rows: [ok(2, 'Electricity', 1000), bad(3, 'Water'), ok(4, 'Internet', 500), bad(5, 'Gas')],
  counts: { rows: 4, ready: 2, fix: 0, errors: 2 },
  totals: {
    existing: { funder: 0, counterpart: 0, allocated: 0, count: 0 },
    ready: { funder: 1500, counterpart: 200, allocated: 1700, count: 2 },
    after: { funder: 1500, counterpart: 200, allocated: 1700, count: 2 },
    grant: 2000, total_budget: 1700,
  },
};

test('the upload area shows first, with no step indicator', () => {
  const state = initialImportState();
  assert.equal(state.view, 'upload');
  assert.deepEqual(importSections(state), ['upload', 'template', 'guide']);
  assert.equal(importSections(state).includes('steps'), false);
  assert.deepEqual(importButton(state), { label: 'Import 0 rows', disabled: true });
});

test('the review appears once the file is read; a failed read stays on the upload area', () => {
  const file = { name: 'form-b.csv', size: 100 };
  let state = importReducer(initialImportState(), { type: 'parsing', file });
  assert.equal(state.busy, true);
  assert.equal(state.view, 'upload');

  const failed = importReducer(state, { type: 'failed', error: 'The file is not UTF-8 text.' });
  assert.deepEqual([failed.view, failed.busy, failed.error, failed.file], ['upload', false, 'The file is not UTF-8 text.', null]);

  state = importReducer(state, { type: 'parsed', preview: PREVIEW });
  assert.equal(state.view, 'review');
  assert.deepEqual(importSections(state), ['file', 'tiles', 'table', 'check']);
  assert.equal(state.file, file); // the same file is sent again on Import
});

test('rows that need fixing come first; the ready ones are behind "N more ready rows"', () => {
  const first = visibleRows(PREVIEW.rows, false);
  assert.deepEqual(first.rows.map((row) => row.row), [3, 5]);
  assert.equal(first.hiddenReady, 2);
  const all = visibleRows(PREVIEW.rows, true);
  assert.deepEqual(all.rows.map((row) => row.row), [3, 5, 2, 4]);
  assert.equal(all.hiddenReady, 0);
  // No errors: every row, nothing hidden.
  assert.deepEqual(visibleRows([ok(2, 'A', 1), ok(3, 'B', 1)]).rows.map((row) => row.row), [2, 3]);

  let state = importReducer(initialImportState(), { type: 'parsed', preview: PREVIEW });
  state = importReducer(state, { type: 'showAll' });
  assert.equal(state.showAll, true);
});

test('"Choose another file" returns to the upload area', () => {
  const review = importReducer(importReducer(initialImportState(), { type: 'parsing', file: { name: 'a.csv' } }), { type: 'parsed', preview: PREVIEW });
  const again = importReducer(review, { type: 'chooseAnother' });
  assert.deepEqual(again, initialImportState());
  assert.deepEqual(importSections(again), ['upload', 'template', 'guide']);
});

test('the Import button: N ready rows, disabled at 0 and while working', () => {
  let state = importReducer(initialImportState(), { type: 'parsed', preview: PREVIEW });
  assert.deepEqual(importButton(state), { label: 'Import 2 rows', disabled: false });
  state = importReducer(state, { type: 'importing' });
  assert.deepEqual(importButton(state), { label: 'Importing…', disabled: true });
  // A failed import stays on the review with the message.
  state = importReducer(state, { type: 'failed', error: 'No rows are ready to import.' });
  assert.deepEqual([state.view, state.busy, state.error], ['review', false, 'No rows are ready to import.']);
  const none = importReducer(initialImportState(), { type: 'parsed', preview: { ...PREVIEW, counts: { rows: 1, ready: 0, errors: 1 } } });
  assert.equal(importButton(none).disabled, true);
  assert.equal(importButton(importReducer(initialImportState(), { type: 'parsed', preview: { ...PREVIEW, counts: { ready: 1 } } })).label, 'Import 1 row');
});

test('hard rows are not imported; soft rows are imported and counted in the button', () => {
  const preview = {
    ...PREVIEW,
    rows: [ok(2, 'Electricity', 1000), bad(3, 'Water'), fix(4, 'Electricity', 500), ok(5, 'Internet', 200)],
    counts: { rows: 4, ready: 3, fix: 1, errors: 1 },
  };
  const state = importReducer(initialImportState(), { type: 'parsed', preview });
  assert.deepEqual(importButton(state), { label: 'Import 3 rows (1 need fixing)', disabled: false });
  assert.equal(importNote(preview), FIX_NOTE);
  assert.equal(FIX_NOTE, "Rows that need fixing are marked red in the LIB. You can't submit it until they are fixed.");
  assert.equal(importNote(PREVIEW), '');
  // Add mode: a draft item with the same name as a row turns red too, so the LIB shows more than "need fixing".
  assert.equal(importNote({ counts: { fix: 1, draft_fix: 1 } }), `${FIX_NOTE} 1 line item already in the draft has the same name as a row and will be marked red too.`);
  assert.equal(importNote({ counts: { fix: 2, draft_fix: 2 } }), `${FIX_NOTE} 2 line items already in the draft have the same name as a row and will be marked red too.`);
  assert.equal(importNote({ counts: { fix: 1, draft_fix: 0 } }), FIX_NOTE);

  // Can't import first, then to fix, then the ready rows (behind "N more").
  const first = visibleRows(preview.rows);
  assert.deepEqual(first.rows.map((row) => row.row), [3, 4]);
  assert.equal(first.hiddenReady, 2);
  assert.deepEqual(visibleRows(preview.rows, true).rows.map((row) => row.row), [3, 4, 2, 5]);

  // Text plus icon per status; a soft row shows its saved amounts and the message as the LIB words it.
  const hard = rowCells(preview.rows[1], peso);
  const soft = rowCells(preview.rows[2], peso);
  assert.deepEqual([hard.mark, hard.markLabel, hard.className, hard.funder], ['✕', "Can't import", 'is-error', '—']);
  assert.deepEqual([soft.mark, soft.markLabel, soft.className, soft.funder], ['!', 'Imported, needs fixing', 'is-fix', '₱500.00']);
  assert.deepEqual(soft.errors, ['Same name as another MOOE line item in this group. Rename or remove one.']);

  assert.deepEqual(importTiles(preview, WORDS, peso).slice(0, 3).map((tile) => [tile.label, tile.value, tile.tone]), [
    ['To import', '3 rows', 'ok'],
    ['Need fixing', '1 row', 'fix'],
    ["Can't import", '1 row', 'error'],
  ]);
  assert.equal(importedText(3, 1), 'Imported 3 line items (1 needs fixing)');
  assert.equal(importedText(3, 2), 'Imported 3 line items (2 need fixing)');
});

test('Add or Replace: the choices, the reason when Replace is off, and the automatic switch', () => {
  // An empty draft: nothing to replace, no choice shown.
  assert.deepEqual(modeOptions({ replace: { allowed: true, existing: 0 } }), []);

  const options = modeOptions({ replace: { allowed: true, existing: 4 } });
  assert.deepEqual(options.map((option) => [option.value, option.label, option.disabled]), [
    ['add', 'Add to the current draft', false],
    ['replace', 'Replace the current draft', false],
  ]);
  assert.match(options[1].hint, /Removes the 4 line items/);

  const locked = modeOptions({ replace: { allowed: false, existing: 2, reason: 'Some line items already have expenses, payroll or purchase requests, so the draft cannot be replaced. Add to it instead.' } });
  assert.equal(locked[1].disabled, true);
  assert.match(locked[1].hint, /already have expenses/);

  // Every row repeats a draft name: switch to Replace (only when allowed, and only from Add).
  const all = { mode: 'add', replace: { allowed: true, existing: 2 }, counts: { ready: 2, duplicates_saved: 2 } };
  assert.equal(defaultMode(all), 'replace');
  assert.equal(defaultMode({ ...all, counts: { ready: 2, duplicates_saved: 1 } }), null);
  assert.equal(defaultMode({ ...all, replace: { allowed: false, existing: 2 } }), null);
  assert.equal(defaultMode({ ...all, mode: 'replace' }), null);

  // The mode follows the server; a failed re-read keeps the mode the rows were read in.
  let state = importReducer(initialImportState(), { type: 'parsed', preview: { ...PREVIEW, mode: 'add' } });
  state = importReducer(state, { type: 'parsing', file: { name: 'a.csv' }, mode: 'replace' });
  assert.equal(state.mode, 'replace');
  assert.equal(importReducer(state, { type: 'failed', error: 'x' }).mode, 'add');
  assert.equal(importReducer(state, { type: 'parsed', preview: { ...PREVIEW, mode: 'replace' } }).mode, 'replace');

  assert.equal(modeNote({ ...PREVIEW, replace: { existing: 3 } }, 'replace'), 'Replaces the 3 line items in the current draft.');
  assert.equal(modeNote(PREVIEW, 'add'), 'Adds to the current Draft items (0 now).');
});

test('after the import: "Imported N line items" and Form B reloads without unmounting the editor', () => {
  assert.equal(importedText(3), 'Imported 3 line items');
  assert.equal(importedText(1), 'Imported 1 line item');

  // LibEditor's saved(): refresh() = a quiet reload. The editor (and its
  // notice) stays on screen with the old data until the new Form B arrives.
  const url = '/api/projects/1/lib';
  const old = { key: `${url}#0`, data: { lib: { line_items: 1 } } };
  assert.deepEqual(apiDataState({ url, key: `${url}#1`, result: old, quiet: true }), { status: 'ready', data: old.data, error: null, refreshing: true });
  const fresh = { key: `${url}#1`, data: { lib: { line_items: 3 } } };
  assert.deepEqual(apiDataState({ url, key: `${url}#1`, result: fresh, quiet: true }), { status: 'ready', data: fresh.data, error: null });
  // retry() still shows the loading state; another URL's data is never kept.
  assert.equal(apiDataState({ url, key: `${url}#1`, result: old, quiet: false }).status, 'loading');
  assert.equal(apiDataState({ url: '/api/projects/2/lib', key: '/api/projects/2/lib#1', result: old, quiet: true }).status, 'loading');
});

test('tiles, table cells and check lines', () => {
  const tiles = importTiles(PREVIEW, WORDS, peso);
  assert.deepEqual(tiles.map((tile) => [tile.label, tile.value, tile.tone]), [
    ['To import', '2 rows', 'ok'],
    ['Need fixing', '0 rows', 'neutral'],
    ["Can't import", '2 rows', 'error'],
    ['MOST total', '₱1,500.00', 'neutral'],
    ['MSU counterpart', '₱200.00', 'neutral'],
  ]);

  const error = rowCells(PREVIEW.rows[1], peso);
  assert.deepEqual([error.mark, error.ok, error.classGroup, error.item, error.funder], ['✕', false, 'MOOE · Utilities', 'Water', '—']);
  assert.deepEqual(error.errors, ['Rate: Enter the rate.']);
  const ready = rowCells({ ...ok(2, 'Leader', 105600), values: { ...ok(2, 'Leader', 0).values, quantity: 1, rate: 8800, paid: 'Monthly', periods: 12 } }, peso);
  assert.equal(ready.computation, '1 × ₱8,800.00 × 12 months');
  assert.equal(ready.funder, '₱105,600.00');
  assert.deepEqual(rowErrorLines({ errors: [{ column: 'other', message: 'X' }] }), ['X']);

  const checks = importChecks(PREVIEW.totals, WORDS, peso);
  assert.deepEqual(checks.map((check) => [check.label, check.status]), [
    ['MOST ₱1,500.00 vs MOA grant ₱2,000.00', '⚠ ₱500.00 short'],
    ['Allocated ₱1,700.00 vs total budget ₱1,700.00', '✓ Matches'],
  ]);
  assert.equal(importChecks({ ...PREVIEW.totals, grant: null }, WORDS, peso)[0].status, '⚠ MOA grant not entered');
  assert.equal(importChecks({ ...PREVIEW.totals, grant: 1000 }, WORDS, peso)[0].status, '⚠ ₱500.00 over');
});

test('early file checks and the column guide', () => {
  assert.equal(fileProblem({ name: 'a.csv', size: 10 }), null);
  assert.match(fileProblem({ name: 'a.xlsx', size: 10 }), /\.csv/);
  assert.match(fileProblem({ name: 'a.csv', size: 1048577 }), /1 MB/);
  assert.equal(prepareCsv({ name: 'a.txt', size: 1 }).error.includes('.csv'), true);
  assert.equal(prepareCsv({ name: 'a.CSV', size: 1 }).file.name, 'a.CSV');

  const guide = columnGuide({ groups: { PS: ['Honoraria'], MOOE: ['Utilities'] }, subgroups: {} }, WORDS);
  assert.deepEqual(guide.map((row) => row.column), ['category', 'cost_type', 'expense_group', 'sub_group', 'item', 'quantity', 'rate', 'paid', 'periods', 'msu_counterpart']);
  assert.deepEqual(guide.find((row) => row.column === 'expense_group').values, ['PS: Honoraria', 'MOOE: Utilities', 'Other: <name>']);
  assert.deepEqual(guide.find((row) => row.column === 'paid').values, ['One time', 'Monthly', 'Quarterly']);
});
