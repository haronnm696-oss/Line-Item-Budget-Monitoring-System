import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ROLE_NAV } from '../layouts/roleNav.js';
import { ROUTE_ROLES } from '../routes/access.js';
import { transactionsTitle } from '../lib/pageHead.js';

// Finance/Admin monitors: records move through the offices by document
// routing and become spent when the Research Assistant enters the
// Cashier's check. Finance/Admin does not encode or verify expenses.
// No JSX renderer is set up for node:test, so pages are checked as source.
const SRC = fileURLToPath(new URL('..', import.meta.url));
const source = (path) => readFileSync(join(SRC, path), 'utf8');

function sourceFiles(dir = SRC) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(jsx?|tsx?)$/.test(name) && !/\.test\.js$/.test(name) ? [path] : [];
  });
}

test('the Finance/Admin sidebar: Overview; Monitor; Records', () => {
  const groups = ROLE_NAV.FIN.map((group) => [group.label ?? null, group.items.map((item) => item.label)]);
  assert.deepEqual(groups, [
    [null, ['Overview']],
    ['Monitor', ['List of disbursements', 'Purchase requests', 'Payroll']],
    ['Records', ['Transactions', 'Reports']],
  ]);
  assert.deepEqual(ROLE_NAV.FIN[1].items.map((item) => item.to), ['/disbursements', '/purchase-requests', '/payroll']);
  assert.deepEqual(ROLE_NAV.FIN[2].items.map((item) => item.to), ['/transactions', '/reports']);
});

test('the Finance "Expenses and receipts" page is gone; the Research Assistant keeps its page', () => {
  assert.equal(existsSync(join(SRC, 'pages/finance/FinanceExpenses.jsx')), false);
  assert.deepEqual(ROUTE_ROLES['/expenses'], ['RA']);
  assert.doesNotMatch(source('App.jsx'), /FinanceExpenses/);
  assert.match(source('App.jsx'), /\['\/expenses', <AssistantExpenses \/>\]/);
  assert.equal(ROLE_NAV.RA.find((group) => group.label === 'Project records').items.find((item) => item.to === '/expenses').label, 'Expenses and receipts');
});

test('the Finance Overview has no Record expense and no Missing receipts card; its KPI opens Transactions', () => {
  const page = source('pages/dashboards/FinanceDashboard.jsx');
  assert.doesNotMatch(page, /Record expense|RecordExpenseDialog|setRecording/);
  assert.doesNotMatch(page, /program-card-title">Missing receipts</);
  assert.match(page, /<Kpi alert=\{kpis\.missing_receipts > 0\} to=\{`\/transactions\$\{q\}\$\{q \? '&' : '\?'\}receipt=missing`\} label="Missing receipts"/);
  assert.doesNotMatch(page, /transaction-history|Transaction history|transaction history/);
  // Read only: nothing waits for Finance/Admin, so there is no queue, Verify or Resubmit.
  assert.doesNotMatch(page, /returned_to_you|to_verify|resubmit|useVerifyActions|FinanceRecordPanel/);
  // In routing is a card of the header's KPI row; here it opens the routing tab.
  assert.match(page, /routing: pageUrl\('\/disbursements', \{ tab: 'routing' \}, picker\.projectId\)/);
  assert.match(page, /<RecentDisbursements rows=\{data\.disbursements\}/);
  assert.match(page, /<LateReceipts items=\{data\.late_receipts\}/);
});

test('the Finance Overview shows exact KPI values, never a paused counting animation (₱365 vs ₱500)', () => {
  const page = source('pages/dashboards/FinanceDashboard.jsx');
  assert.doesNotMatch(page, /AnimatedNumber/);
  // The shared KpiCard gets the formatted value as text.
  assert.match(page, /value=\{format \? format\(value\) : Number\(value \|\| 0\)\.toLocaleString\('en-PH'\)\}/);
});

test('the Finance Payroll page is read only, with the routing timeline', () => {
  const page = source('pages/finance/FinancePayroll.jsx');
  assert.doesNotMatch(page, /Payroll to verify|useVerifyActions|FinanceRecordPanel/);
  assert.match(page, /<RoutingTimeline/);
});

test('Transactions: one title for every role, Finance/Admin included', () => {
  assert.equal(transactionsTitle('FIN'), 'Transactions');
  assert.equal(transactionsTitle('PL'), 'Transactions');
  assert.equal(transactionsTitle('RES'), 'Transactions');
  // The page name: last breadcrumb item and the H2 under the project header.
  const page = source('pages/leader/Transactions.jsx');
  assert.match(page, /<ProjectHeader project=\{picker\.project\} page=\{transactionsTitle\(roleCode\)\} \/>/);
  assert.match(page, /<h2 className="page-h2">\{transactionsTitle\(roleCode\)\}<\/h2>/);
});

test('the old Finance URL /transaction-history redirects to /transactions (filters kept)', () => {
  const app = source('App.jsx');
  assert.match(app, /\['\/transaction-history', <RedirectKeepingQuery to="\/transactions" \/>\]/);
  // The redirect keeps ?project= and the filters.
  assert.match(app, /return <Navigate to=\{`\$\{to\}\$\{search\}`\} replace \/>;/);
  // Finance/Admin may open both; nothing else links to the old URL.
  assert.deepEqual(ROUTE_ROLES['/transaction-history'], ['FIN']);
  assert.ok(ROUTE_ROLES['/transactions'].includes('FIN'));
  for (const file of sourceFiles()) {
    if (file.endsWith('App.jsx') || file.endsWith('access.js')) continue;
    assert.doesNotMatch(readFileSync(file, 'utf8'), /['"`]\/transaction-history/, file);
  }
});

test('Transactions has a "Missing receipt" filter in the URL', () => {
  const page = source('pages/leader/Transactions.jsx');
  assert.match(page, /const FILTERS = \['from', 'to', 'line_item', 'category', 'receipt'\];/);
  assert.match(page, /<option value="missing">Missing receipt<\/option>/);
  assert.match(page, /receipt: '' \}\)\}>Clear filters/);
});

test('no page says Finance/Admin records expenses', () => {
  for (const file of sourceFiles()) {
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /then another Finance\/Admin verifies them/i, file);
    assert.doesNotMatch(text, /Expenses you record go to the Project Leader/i, file);
  }
});
