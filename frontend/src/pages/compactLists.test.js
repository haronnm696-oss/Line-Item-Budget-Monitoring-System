import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  EXPENSE_NOTES, EXPENSE_ORDER, PURCHASE_REQUEST_ORDER, REQUEST_NOTES, REQUEST_ORDER, TRACKING_TYPE_ORDER,
  chipKey, chipValue, expenseLabel, filterByChip, missingReceiptText, purchaseRequestLabel, requestHint,
  requestLabel, statusChips, statusNotes,
} from '../lib/statusChips.js';
import { rowHint } from '../lib/assistantStatus.js';

// Compact lists: Expenses, Purchase requests, Tracking and Project requests.
// No JSX renderer is set up for node:test, so markup is checked by source.
const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const table = source('components/assistant/SubmissionTable.jsx');
const chipsComponent = source('components/common/StatusChips.jsx');
const css = source('styles/global.css');
const PAGES = {
  expenses: source('pages/assistant/AssistantExpenses.jsx'),
  purchaseRequests: source('pages/assistant/PurchaseRequests.jsx'),
  tracking: source('pages/assistant/Tracking.jsx'),
  requests: source('pages/leader/MyRequests.jsx'),
};

const expense = (id, workflow_status, extra = {}) => ({ key: `expense-${id}`, id, type: 'expense', workflow_status, ...extra });

test('chips: one per status present, each with its count, after All', () => {
  const items = [
    expense(1, 'verified'), expense(2, 'submitted'), expense(3, 'verified'),
    expense(4, 'endorsed'), expense(5, 'archived'), expense(6, 'verified'),
  ];
  const chips = statusChips(items, expenseLabel, EXPENSE_ORDER);
  assert.deepEqual(chips, [
    { key: 'all', label: 'All', count: 6 },
    // Submitted and approved before routing are the same chip.
    { key: 'waiting-for-the-check', label: 'Waiting for the check', count: 2 },
    { key: 'paid', label: 'Paid', count: 3 },
    { key: 'archived', label: 'Archived', count: 1 },
  ]);
  // A status with no item gets no chip; the others follow the order, then first appearance.
  assert.deepEqual(statusChips([expense(1, 'verified')], expenseLabel, EXPENSE_ORDER).map((chip) => chip.label), ['All', 'Paid']);
  assert.deepEqual(statusChips([expense(1, 'returned'), expense(2, 'archived')], expenseLabel, EXPENSE_ORDER).map((chip) => chip.label), ['All', 'Archived', 'Returned']);
  assert.deepEqual(statusChips([], expenseLabel), [{ key: 'all', label: 'All', count: 0 }]);
  assert.equal(chipKey('Approved (before routing)'), 'approved-before-routing');
});

test('chips: the URL value filters; an unknown or old value falls back to All', () => {
  const items = [expense(1, 'verified'), expense(2, 'submitted'), expense(3, 'verified')];
  const chips = statusChips(items, expenseLabel, EXPENSE_ORDER);
  assert.equal(chipValue('paid', chips), 'paid');
  assert.equal(chipValue('completed', chips), 'all');
  assert.equal(chipValue(null, chips), 'all');
  assert.deepEqual(filterByChip(items, 'paid', expenseLabel).map((item) => item.id), [1, 3]);
  assert.equal(filterByChip(items, 'all', expenseLabel).length, 3);
});

test('chips: purchase requests use their own stage names; Tracking keeps its ?type= values', () => {
  const requests = [
    { workflow_status: 'routing' }, { workflow_status: 'draft' }, { workflow_status: 'endorsed', fulfilment: 'partial' },
    { workflow_status: 'routing' }, { workflow_status: 'paid' },
  ];
  assert.deepEqual(
    statusChips(requests, purchaseRequestLabel, PURCHASE_REQUEST_ORDER).map((chip) => `${chip.label} ${chip.count}`),
    ['All 5', 'Draft 1', 'In routing 2', 'Paid (check issued) 1', 'Partly fulfilled 1'],
  );
  const tracked = [{ type: 'payroll', type_label: 'Payroll' }, { type: 'purchase_request', type_label: 'Purchase request' }, { type: 'payroll', type_label: 'Payroll' }];
  const byType = statusChips(tracked, (item) => item.type_label, TRACKING_TYPE_ORDER, (item) => item.type);
  assert.deepEqual(byType.map((chip) => `${chip.key} ${chip.count}`), ['all 3', 'purchase_request 1', 'payroll 2']);
  assert.equal(filterByChip(tracked, 'payroll', null, (item) => item.type).length, 2);
});

test('chips component: pressed state, maroon when chosen, 44px high', () => {
  assert.match(chipsComponent, /role="group" aria-label=\{label\}/);
  assert.match(chipsComponent, /aria-pressed=\{on\}/);
  assert.match(chipsComponent, /\{chip\.label\} <span className="sc-count">\{chip\.count\}<\/span>/);
  assert.match(css, /\.sc-chip\.is-on\{background:var\(--pg-brand\);border-color:var\(--pg-brand\);color:#fff;cursor:default\}/);
  assert.match(css, /\.sc-chip\{[^}]*min-height:44px/);
  // Every list: chips, a chip goes back to page 1, and no Status dropdown.
  assert.match(PAGES.expenses, /<StatusChips chips=\{chips\} value=\{onlyMissing \? '' : status\} onChange=\{\(key\) => update\(\{ status: key, receipt: '', page: '' \}\)\} \/>/);
  assert.match(PAGES.purchaseRequests, /onChange=\{\(key\) => update\(\{ status: key, page: '' \}\)\}/);
  assert.match(PAGES.tracking, /onChange=\{\(key\) => update\(\{ type: key === 'all' \? '' : key, page: '' \}\)\}/);
  // Project requests: usePagedRows goes back to page 1 when the chip changes.
  assert.match(PAGES.requests, /usePagedRows\(filtered, \{ resetKey: status,/);
  for (const [name, text] of Object.entries(PAGES)) {
    assert.match(text, /<StatusChips /, name);
    assert.doesNotMatch(text, /<select/, `${name}: no dropdown filter`);
  }
});

test('receipts pill: green when none is missing, red with the count otherwise', () => {
  assert.equal(missingReceiptText(1), '1 paid expense without a receipt');
  assert.equal(missingReceiptText(3), '3 paid expenses without a receipt');
  assert.match(PAGES.expenses, /missing\.length === 0 \? \(\s*<span className="sc-receipts is-ok"/);
  // Status is text plus an icon, never colour alone.
  assert.match(PAGES.expenses, /<span aria-hidden="true">!<\/span> \{missingReceiptText\(missing\.length\)\}/);
  assert.match(css, /\.sc-receipts\.is-missing\[aria-pressed="true"\]\{background:var\(--pg-risk\);color:#fff/);
});

test('no explanation is repeated on every row: it is the badge tooltip', () => {
  // The shared table: a badge only, no next-step or returned line under it.
  assert.doesNotMatch(table, /ra-next/);
  assert.doesNotMatch(table, /\{item\.next_step\}/);
  assert.match(table, /<HintBadge label=\{pill\.label\} tone=\{pill\.tone\} icon=\{pill\.icon\} hint=\{hintOf\(item\)\} \/>/);
  assert.match(source('components/common/HintBadge.jsx'), /<Tip plain text=\{hint\}>\{pill\}<\/Tip>/);
  // Tracking: no Next step column; Project requests: no Decided by / Decision date / Remark columns.
  assert.doesNotMatch(PAGES.tracking, /Next step<\/th>|<table/);
  assert.doesNotMatch(PAGES.requests, /Decided by<\/th>|Decision date<\/th>|Remark<\/th>|review_notes/);
  assert.match(PAGES.requests, /<HintBadge label=\{requestLabel\(row\)\} hint=\{requestHint\(row\)\} \/>/);
  // The tooltip text: the reviewer's reason, else the next step.
  assert.equal(rowHint({ workflow_status: 'verified', next_step: 'Counted in the budget' }), 'Counted in the budget');
  assert.equal(rowHint({ workflow_status: 'returned', returned_by: { name: 'Dr. Cruz' }, return_reason: 'Wrong line', next_step: 'Correct it' }), 'Dr. Cruz: “Wrong line”');
  assert.equal(
    requestHint({ status: 'returned', reviewed_by: 'Dr. Cruz', reviewed_at: '2026-11-02T03:00:00+00:00', review_notes: 'Attach the quotation' }),
    'Returned by Dr. Cruz on Nov 2, 2026. Reason: “Attach the quotation”',
  );
  assert.equal(requestHint({ status: 'pending' }), null);
  assert.equal(requestLabel({ status: 'rejected' }), 'Returned');
});

test('status notes: once above the table, only for the statuses in the list', () => {
  const chips = statusChips([expense(1, 'verified'), expense(2, 'archived')], expenseLabel, EXPENSE_ORDER);
  assert.deepEqual(statusNotes(chips, EXPENSE_NOTES), [
    { label: 'Paid', text: EXPENSE_NOTES.Paid },
    { label: 'Archived', text: EXPENSE_NOTES.Archived },
  ]);
  assert.deepEqual(statusNotes(statusChips([{ status: 'pending' }], requestLabel, REQUEST_ORDER), REQUEST_NOTES).map((note) => note.label), ['Pending']);
  for (const [name, text] of Object.entries(PAGES)) assert.match(text, /<StatusNotes notes=\{notes\} \/>/, name);
  assert.match(chipsComponent, /<p className="sc-notes">/);
  // The long wording lives once in lib/statusChips.js, not in the row markup.
  assert.match(EXPENSE_NOTES['Waiting for the check'], /^Recorded before document routing/);
});

test('columns: Reference, Description, Amount, Prepared by, Status', () => {
  const heads = [...table.matchAll(/<th scope="col"[^>]*>([^<]+)<\/th>/g)].map((match) => match[1]);
  assert.deepEqual(heads, ['Reference', 'Description', 'Amount', 'Prepared by', 'Status']);
  assert.match(table, /<th scope="col" className="num">Amount<\/th>/);
  // Tracking uses the same table (type under the reference, the office under the badge).
  assert.match(PAGES.tracking, /<SubmissionTable[\s\S]*?showType[\s\S]*?whereOf=\{whereLine\}/);
  // Project requests: no reference of their own, so the request leads.
  const requestHeads = [...PAGES.requests.matchAll(/<th scope="col"[^>]*>([^<]+)<\/th>/g)].map((match) => match[1]);
  assert.deepEqual(requestHeads, ['Request', 'Amount', 'Prepared by', 'Status']);
});

test('rows: one line each with "…", the full text as the title, and the row opens the record', () => {
  assert.match(table, /<div className="ra-desc" title=\{item\.title\}>\{item\.title\}<\/div>/);
  assert.match(table, /<div className="ra-details" title=\{item\.details\}>\{item\.details\}<\/div>/);
  assert.match(table, /onClick=\{\(event\) => \{ if \(!event\.target\.closest\('button, a'\)\) onOpen\(item\); \}\}/);
  assert.match(css, /\.ra-table\.is-compact \.ra-desc,\.ra-table\.is-compact \.ra-details,\.ra-table\.is-compact \.ra-where,\.ra-table\.is-compact \.ra-by\{\s*overflow:hidden;text-overflow:ellipsis;white-space:nowrap;/);
  // 8-10px rows; the reference and the amount never break; the amount is right-aligned.
  assert.match(css, /\.ra-table\.is-compact td,\.program-shell \.ra-table\.is-compact td\{padding:9px 12px 9px 10px;/);
  assert.match(css, /\.ra-table\.is-compact \.ra-ref,\.ra-table\.is-compact \.ra-ref \.ld-link\{white-space:nowrap\}/);
  assert.match(css, /\.ra-table\.is-compact \.ld-amount\{white-space:nowrap;text-align:right\}/);
  // The mobile cards keep their own spacing.
  assert.match(css, /@media \(max-width:900px\)\{[^}]*\.ra-table\.is-compact td,\.program-shell \.ra-table\.is-compact td\{padding:2px 0\}/);
  // The old side panel and its layout are gone.
  assert.doesNotMatch(css, /ra-expenses-layout/);
});

/** The declarations of the first rule whose selector list is exactly `selector`. */
function rule(selector, within = css) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|[}\\s])${escaped}\\{([^}]*)\\}`).exec(within);
  assert.ok(match, `no rule for ${selector}`);
  return match[1];
}
const desktopAt = css.search(/@media \(min-width:901px\)\{\s*\.ra-table\.is-compact\{table-layout:auto\}/);
// Up to the block's closing brace (the line after its last rule).
const desktop = css.slice(desktopAt, css.indexOf('\n}', css.indexOf('td.rq-actions', desktopAt)) + 2);

test('a long reference (18+ characters) never runs over the Description column', () => {
  const reference = 'WQ-SMP-OR-2026-011-LONG';
  assert.ok(reference.length >= 18);
  // The full reference is the title of what the row shows (cut or not).
  assert.match(table, /<button type="button" className="ld-link" title=\{item\.reference\} onClick=\{\(\) => onOpen\(item\)\}>\{item\.reference\}<\/button>/);
  assert.match(table, /<div className="ra-type" title=\{item\.type_label\}>/);
  // Past 220px it is cut with "…" inside its own box…
  const link = rule('.ra-table.is-compact .ra-ref .ld-link,.ra-table.is-compact .ra-ref .ra-type');
  for (const part of ['display:block', 'max-width:220px', 'overflow:hidden', 'text-overflow:ellipsis', 'white-space:nowrap']) {
    assert.ok(link.includes(part), `reference: ${part}`);
  }
  // …and every cell clips what is left and keeps 12px on its right (the gap before Description).
  const cell = rule('.ra-table.is-compact td,.program-shell .ra-table.is-compact td');
  assert.match(cell, /padding:9px 12px 9px 10px/);
  assert.match(cell, /overflow:hidden/);
  assert.match(rule('.ra-table.is-compact th,.program-shell .ra-table.is-compact th'), /padding-right:12px;overflow:hidden/);
  // The column follows the longest reference on the page: auto layout, shrink to content, at least 120px.
  assert.ok(desktopAt > -1, 'the desktop compact block');
  assert.doesNotMatch(desktop, /table-layout:fixed|th:nth-child\(1\)\{width:150px\}/);
  assert.match(desktop, /\.ra-table\.is-compact th:nth-child\(1\),\.ra-table\.is-compact td\.ra-ref\{width:1%;min-width:120px\}/);
  assert.match(desktop, /\.ra-table\.is-compact \.ra-ref \.ld-link\{min-width:120px\}/);
  // Description takes the rest; its one line ends in "…" rather than widening the table.
  assert.match(desktop, /\.ra-table\.is-compact td\.ra-desc-cell\{max-width:0\}/);
  assert.match(table, /<td data-label="Reference" className="ra-ref">/);
  assert.match(table, /<td data-label="Description" className="ra-desc-cell">/);
  // Prepared by and the Tracking office line are cut inside their own width too.
  assert.match(table, /<td data-label="Prepared by"><div className="ra-by" title=\{preparedByText\(item\)\}>/);
  assert.match(PAGES.requests, /<td data-label="Prepared by"><div className="ra-by" title=/);
  assert.match(css, /\.ra-table\.is-compact \.ra-by\{max-width:140px\}/);
  assert.match(css, /\.ra-table\.is-compact \.ra-where\{[^}]*max-width:200px\}/);
});
