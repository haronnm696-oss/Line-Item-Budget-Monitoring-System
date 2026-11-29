import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { ENDPOINTS } from '../api/endpoints.js';

// No JSX renderer is set up for node:test, so these check the component sources
// (as programPageActions.test.js does). Rules: lib/libStatus.test.js.
const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

const leaderPage = source('./leader/LineItemBudget.jsx');
const lib = source('../components/projects/LibSection.jsx');
const programPage = source('./program/ProgramProjectDetail.jsx');
const panel = source('../components/program/ApprovalPanel.jsx');
const approvals = source('./program/ProgramApprovals.jsx');
const leaderDashboard = source('./dashboards/ProjectLeaderDashboard.jsx');

test('line items use the Project Leader routes, not the old Program Leader ones', () => {
  assert.equal(ENDPOINTS.lineItems(7), '/api/projects/7/line-items');
  assert.equal(ENDPOINTS.lineItem(3), '/api/line-items/3');
  assert.equal(ENDPOINTS.libSubmit(7), '/api/projects/7/lib/submit');
  assert.equal(ENDPOINTS.programLineItems, undefined);
  assert.equal(ENDPOINTS.programLineItem, undefined);
});

test('the Line-item budget page follows the status from GET /projects/:id/lib, not the project list', () => {
  assert.match(leaderPage, /const lib = useApiData\(picker\.projectId \? ENDPOINTS\.lib\(picker\.projectId\) : null\);/);
  assert.match(leaderPage, /const view = libPageView\(lib\.data\?\.lib\?\.status\);/);
  assert.match(leaderPage, /const approved = view === 'balances';/);
  assert.doesNotMatch(leaderPage, /libApproved\(/);
  // The editor gets the same response (no second request, no other status).
  assert.match(leaderPage, /<LibEditor projectId=\{picker\.projectId\} state=\{lib\}/);
  // The old read-only empty text is gone everywhere.
  for (const path of ['./leader/LineItemBudget.jsx', '../components/projects/LibSection.jsx']) {
    assert.doesNotMatch(source(path), /The Program Leader adds them/, path);
  }
});

test('the Project Leader sees the Form B editor and Submit for approval until the LIB is approved', () => {
  assert.match(leaderPage, /!approved \? \(\s*\/\/[^\n]*\n\s*view && <LibEditor/);
  // Editor: Add line item and Submit only while it can be edited (Draft / Returned).
  assert.match(lib, /\{canEdit && \(\s*<div className="program-head-actions">\s*<button[^\n]*?>Add line item<\/button>/);
  assert.match(lib, /<LibSummary lib=\{lib\} labels=\{formB\?\.labels\} onSubmit=\{canEdit \? \(\) => openDialog\(\{ kind: 'submit' \}\) : null\} \/>/);
  assert.match(lib, /\{onSubmit && \([\s\S]*?<button[^>]*disabled=\{!lib\.can_submit\}[\s\S]*?Submit for approval/);
  // Row menus (Edit / Remove) only while editable; read-only otherwise.
  assert.match(lib, /<FormBTable formB=\{formB\} setup=\{canEdit \? setup : null\}/);
  // The return reason comes above the summary.
  assert.match(lib, /lib\.return_reason &&[\s\S]*?<LibSummary/);
  // The submit dialog still states the funder total against the grant.
  assert.match(lib, /grantCheckText\(lib\.funder_total, lib\.grant, peso\)/);
  // The signed Form B goes through the shared file control.
  assert.match(lib, /<FileField[\s\S]*?Signed Form B/);
});

test('the Project Leader dashboard shows the LIB card with Prepare LIB / Submit for approval', () => {
  assert.match(leaderDashboard, /<LibStatusCard lib=\{lib\.data\.lib\}/);
  assert.match(lib, /card\.action === 'submit' \? 'Submit for approval' : 'Prepare LIB'/);
  assert.match(lib, /card\.reason &&/);
});

test('the Program Leader sees Form B read-only, with Approve / Return in the shared review panel', () => {
  assert.match(programPage, /<FormBTable formB=\{formB\} \/>/);
  assert.doesNotMatch(programPage, /Add line item/);
  assert.doesNotMatch(programPage, /LineItemDialog/);
  assert.match(programPage, /Review LIB \(Approve \/ Return\)/);
  assert.match(programPage, /<ApprovalPanel approvalId=\{lib\.approval_id\}/);
  // The panel's LIB view: the Form B table (read-only) and totals against the grant.
  assert.match(panel, /lib: \['Line-Item Budget \(Form B\)', LibDetails\]/);
  assert.match(panel, /<FormBTable formB=\{details\.form_b\} \/>/);
  assert.match(panel, /grantCheckText\(totals\.funder, details\.grant, peso\)/);
});

test('Edit details makes the grant and total budget read-only, with a hint, once the LIB is locked', () => {
  const setup = source('../components/program/ProjectSetup.jsx');
  assert.match(setup, /const moneyLock = moneyLockHint\(setup\?\.lib\);/);
  assert.match(setup, /text\('total_approved_budget', 'Total budget \(₱\)', 'money', moneyLock \? \{ locked: true, hint: moneyLock \}/);
  assert.match(setup, /text\('funding_agency_amount', [^\n]*moneyLock \? \{ locked: true, hint: moneyLock \}/);
  assert.match(setup, /readOnly=\{extra\.locked\}/);
  // Not sent while locked; the other fields still are.
  assert.match(setup, /if \(moneyLock\) \{\s*delete body\.total_approved_budget;\s*delete body\.funding_agency_amount;/);
});

test('the LIB summary replaces the old totals block, and shows read-only once approved', () => {
  assert.match(lib, /const summary = libSummary\(lib, words\.funder, peso\);/);
  for (const gone of [/lib-totals/, /left to allocate/, /Against the total budget/, /Funder total against the grant/, /FundingWarnings/, /lib-submit-blocker/]) {
    assert.doesNotMatch(lib, gone);
  }
  assert.match(leaderPage, /<LibSummary lib=\{lib\.data\.lib\} labels=\{lib\.data\.form_b\?\.labels\} \/>/);
});

test('the Approvals list labels LIB approval requests', () => {
  assert.match(approvals, /lib_approval: 'LIB approval'/);
});

test('pages that record spending show the banner and hide the action until the LIB is approved', () => {
  const pages = {
    './assistant/AssistantExpenses.jsx': /libApproved\(picker\.project\) && \(\s*<div className="pl-head-actions">\s*<button[^\n]*?>Record expense/,
    './assistant/PurchaseRequests.jsx': /libApproved\(picker\.project\) && \(\s*<button[^\n]*?>New purchase request/,
    './assistant/AssistantPayroll.jsx': /!libApproved\(picker\.project\) \? \(/,
    './leader/Transactions.jsx': /libApproved\(picker\.project\) && \(/,
    './leader/MyRequests.jsx': /libApproved\(picker\.project\) && \(/,
  };
  for (const [path, hidden] of Object.entries(pages)) {
    const page = source(path);
    assert.match(page, /<LibBanner project=\{picker\.project\}/, path);
    assert.match(page, hidden, path);
  }
  assert.match(source('../components/LibBanner.jsx'), /\{LIB_NOT_APPROVED\}\./);
});
