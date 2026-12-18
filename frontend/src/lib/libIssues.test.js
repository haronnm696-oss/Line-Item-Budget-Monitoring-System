import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { issueCountText, issuesAlert, issuesByField, rowIssues } from './libIssues.js';
import { libSummary } from './libStatus.js';

const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const peso = (n) => `₱${Number(n).toFixed(2)}`;

test('the alert above the LIB table: line items to fix, then the LIB checks', () => {
  assert.equal(issuesAlert({ issue_count: 0, lib_issues: [] }), null);
  assert.equal(issuesAlert(null), null);
  assert.deepEqual(issuesAlert({ issue_count: 2, lib_issues: [{ code: 'grant_mismatch', message: 'The MOST total (₱1.00) must equal the MOA grant amount (₱2.00). It is ₱1.00 short.' }] }), {
    title: '2 line items need fixing before you can submit the LIB for approval.',
    lines: ['The MOST total (₱1.00) must equal the MOA grant amount (₱2.00). It is ₱1.00 short.'],
  });
  assert.equal(issuesAlert({ issue_count: 1, lib_issues: [] }).title, '1 line item needs fixing before you can submit the LIB for approval.');
  assert.equal(issuesAlert({ issue_count: 0, lib_issues: [{ code: 'budget_mismatch', message: 'X' }] }).title, 'Fix the LIB totals before you can submit it for approval.');
  assert.equal(issueCountText(3), '3 line items need fixing');

  const item = { issues: [{ code: 'no_amount', message: 'No amount' }] };
  assert.deepEqual(rowIssues(item), item.issues);
  assert.deepEqual(rowIssues(item, false), []); // pages that do not show issues
  assert.deepEqual(rowIssues({}), []);
});

test('Fix: each issue goes under its field in the Edit dialog', () => {
  const issues = [
    { code: 'duplicate_name', field: 'line_item_name', message: 'Same name as another MOOE line item in this group. Rename or remove one.' },
    { code: 'computation', field: 'quantity', message: 'Quantity: Enter a whole number from 1 to 9,999.' },
    { code: 'no_amount', field: 'rate', message: 'No amount: enter a rate or an MSU counterpart funding amount.' },
    { code: 'computation', field: 'periods', message: 'Periods: A one-time item is paid once. Choose Monthly or Quarterly for more periods.' },
    { code: 'other', field: 'something_else', message: 'X' },
  ];
  assert.deepEqual(issuesByField(issues, { periodsShown: true }), {
    line_item_name: [issues[0].message, 'X'],
    quantity: [issues[1].message],
    rate: [issues[2].message],
    periods: [issues[3].message],
  });
  // One time: the periods field is hidden, so the message goes under "Paid".
  assert.deepEqual(issuesByField(issues, { periodsShown: false }).rate_period, [issues[3].message]);
  assert.deepEqual(issuesByField(undefined), {});
});

test('the Edit dialog shows the issue under the field, red like Form B, and describes the field with it', () => {
  const field = source('components/FormField.jsx');
  // The same class as the red rows of Form B (no new color).
  assert.match(field, /<ul className="fb-issues" id=\{`\$\{id\}-issue`\}>/);
  assert.match(field, /issues\.length > 0 \? `\$\{id\}-issue` : null/);
  assert.match(field, /<FieldIssues id=\{id\} messages=\{issues\} \/>/);
  assert.doesNotMatch(field, /#[0-9A-Fa-f]{6}/);

  const dialog = source('components/program/ProjectSetup.jsx');
  assert.match(dialog, /const issueFor = \(key\) => \(form\[key\] === start\.form\[key\] \? savedIssues\[key\] \?\? null : null\);/);
  for (const key of ['line_item_name', 'rate', 'rate_period']) assert.match(dialog, new RegExp(`issue=\\{issueFor\\('${key}'\\)\\}`), key);
  assert.match(dialog, /hint=\{extra\.hint\} issue=\{issueFor\(key\)\}/); // quantity and periods
  // Fix opens this Edit dialog with the Form B row (and its issues).
  assert.match(source('components/projects/FormBTable.jsx'), /onOpen\(\{ kind: 'line', item \}\)/);
});

test('Submit for approval says the red rows come first', () => {
  const lib = { can_submit: false, line_items: 3, issue_count: 2, submit_blocker: '2 line items need fixing. Fix the rows marked red, then submit.',
    funder_total: 100, grant: 200, total: 100, total_budget: 100 };
  assert.deepEqual(libSummary(lib, 'MOST', peso).submit, { ready: false, text: '2 line items need fixing. Fix the rows marked red, then submit.' });
});

test('the LIB table marks rows that need fixing, with a Fix button that opens the Edit dialog', () => {
  const table = source('components/projects/FormBTable.jsx');
  assert.match(table, /has-issue/);
  assert.match(table, /<ul className="fb-issues" id=\{messagesId\}>/);
  assert.match(table, /<span aria-hidden="true">⚠ <\/span><span className="pa-sr-only">Needs fixing: <\/span>\{issue\.message\}/);
  assert.match(table, /onClick=\{\(\) => onOpen\(\{ kind: 'line', item \}\)\}>\s*Fix\s*<\/button>/);
  assert.match(table, /const alert = issues \? issuesAlert\(formB\) : null;/);
  // The Project Leader's draft and the Program Leader's project page; never the approved budget pages.
  assert.match(source('components/projects/LibSection.jsx'), /<FormBTable formB=\{formB\} setup=\{canEdit \? setup : null\} onOpen=\{openDialog\} duplicate=\{canAdd\} issues \/>/);
  assert.match(source('pages/program/ProgramProjectDetail.jsx'), /<FormBTable formB=\{formB\} issues \/>/);
  assert.doesNotMatch(source('pages/leader/LineItemBudget.jsx'), /FormBTable[^>]*issues/);
  assert.doesNotMatch(source('pages/researcher/ResearcherBudget.jsx'), /FormBTable[^>]*issues/);

  const css = source('styles/global.css');
  assert.match(css, /\.fb-table tr\.fb-item\.has-issue > \*\{background:#FCEBEA\}/);
  assert.match(css, /\.fb-table \.fb-band tr\.fb-item\.has-issue > :first-child\{box-shadow:inset 4px 0 0 #B3382C\}/);
  assert.match(css, /\.fb-issues\{[^}]*color:#9B2C22/);
});
