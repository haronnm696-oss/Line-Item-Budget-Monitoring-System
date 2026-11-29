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
  // The submit dialog shows the funder total against the grant and the allocated total against the budget.
  assert.match(lib, /libCheckTiles\(\{\s*funder: words\.funder,\s*funderTotal: lib\.funder_total,\s*grant: lib\.grant,\s*allocated: lib\.total,\s*totalBudget: lib\.total_budget,\s*\}, peso\)/);
  // The signed Form B goes through the shared file control.
  assert.match(lib, /<FileField[\s\S]*?Signed Form B/);
});

test('the submit dialog keeps its handlers, enabled state and file errors; only the layout changed', () => {
  // Same submit call, same payload, same disabled rule and loading text.
  assert.match(lib, /const data = await submitLib\(projectId, note\.trim\(\), file\);/);
  assert.match(lib, /if \(busy \|\| preparing \|\| fileProblem\) return;/);
  assert.match(lib, /<button type="submit" className="program-btn primary" disabled=\{busy \|\| preparing \|\| Boolean\(fileProblem\)\}>\{busy \? 'Submitting…' : 'Submit for approval'\}<\/button>/);
  assert.match(lib, /<button type="button" className="program-btn" onClick=\{onClose\} disabled=\{busy\}>Cancel<\/button>/);
  // The Submit button on the summary still opens it only when the server allows it.
  assert.match(lib, /disabled=\{!lib\.can_submit\}/);
  // Header, counts, note placeholder, the drop zone fed by the same file handler, the lock hint.
  assert.match(lib, /LIB\{projectCode \? ` · \$\{projectCode\}` : ''\}[\s\S]*?Submit for approval/);
  assert.match(lib, /PS \{peso\(sectionTotal\(formB, 'PS'\)\)\} · MOOE \{peso\(sectionTotal\(formB, 'MOOE'\)\)\}/);
  assert.match(lib, /placeholder="e\.g\. Based on the MOA signed on January 15, 2026\."/);
  assert.match(lib, /variant="drop"[\s\S]*?onChange=\{\(prepared, problem\) => \{ setFile\(prepared\); setFileProblem\(problem\); \}\}/);
  assert.match(lib, /\(fileProblem \|\| errors\.file\) && <p className="program-error" role="alert">/);
  assert.match(lib, /You can't edit line items while the Program Leader reviews the LIB\./);
});

test('the drop zone sends a dropped file through the same handler as the file input', () => {
  const field = source('../components/FileField.jsx');
  // The picker and Remove call the same onChoose (= choose) as a drop.
  assert.match(field, /variant === 'drop'[\s\S]*?onChoose=\{choose\}/);
  assert.match(field, /<input ref=\{inputRef\} id=\{id\} className="file-field-input" type="file" accept=\{accept\} onChange=\{onChoose\}/);
  assert.match(field, /input\.files = transfer\.files;\s*onChoose\(\{ target: input \}\);/);
  assert.match(field, /function remove\(\) \{[\s\S]*?input\.value = '';\s*onChoose\(\{ target: input \}\);/);
  assert.match(field, /Drag a file here or <span className="file-drop-choose">choose a file<\/span>/);
  // The allowed types and size are the enforced ones (FILE_HINT), not new text.
  assert.match(field, /hint = FILE_HINT/);
  assert.match(field, /<span id=\{`\$\{id\}-hint`\} className="file-drop-hint">\{hint\}<\/span>/);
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
  // The panel's LIB view: check tiles and the compact Form B summary (read-only).
  assert.match(panel, /lib: \['Line-Item Budget \(Form B\)', LibDetails\]/);
  assert.match(panel, /<FormBSummaryTable formB=\{details\.form_b\} \/>/);
  assert.doesNotMatch(panel, /<FormBTable/);
  assert.match(panel, /libCheckTiles\(\{\s*funder: labels\.funder,\s*funderTotal: totals\.funder,\s*grant: details\.grant,\s*allocated: totals\.total,\s*totalBudget: details\.total_budget,\s*\}, peso\)/);
});

test('the LIB review header holds the project, requester and since-when; no field grid or Attachments section', () => {
  assert.match(panel, /`\$\{isLib \? 'LIB approval' : approval\.type_label\} · \$\{approval\.project\?\.code \?\? ''\}`/);
  assert.match(panel, /\(isLib \? approval\?\.project\?\.title : null\) \?\? approval\?\.title/);
  assert.match(panel, /`since \$\{relativeDays\(approval\.resubmitted_at \?\? approval\.created_at\)\}`/);
  assert.match(panel, /\{!isLib && \(\s*<dl className="ld-fields">/);
  assert.match(panel, /\{!isLib && \(\s*<>\s*<h3 className="ld-panel-sub">Attachments<\/h3>/);
  // An empty justification is hidden on a LIB (other requests still say so).
  assert.match(panel, /: !isLib && <div className="dm-note is-empty" role="note">No justification<\/div>/);
  assert.match(panel, /'Approving locks the LIB; changes then go through realignment\.'/);
  // The Signed Form B tile uses the existing download link of the documents.
  assert.match(panel, /<a href=\{apiUrl\(doc\.download_url\)\}/);
  assert.match(panel, /Not attached[\s\S]*?Optional/);
});

test('"Open full Form B" opens the project page Form B card in a new tab; the modal stays open', () => {
  assert.match(panel, /<Link className="lib-sum-link" to=\{fullFormBPath\(projectId\)\} target="_blank" rel="noopener noreferrer">\s*Open full Form B/);
  // No click handler on the link, so the modal (and a typed return reason) stays.
  const link = panel.slice(panel.indexOf('<Link className="lib-sum-link"'), panel.indexOf('</Link>', panel.indexOf('<Link className="lib-sum-link"')));
  assert.doesNotMatch(link, /onClick/);
  assert.doesNotMatch(panel, /onLeave/);
  assert.match(programPage, /<section className="program-card" id="form-b">/);
  assert.match(source('../App.jsx'), /<Route path="\/program-projects\/:id" element=\{<ProgramProjectDetail \/>\} \/>/);
});

test('the project page scrolls to Form B for #form-b, once, after the data has loaded', () => {
  assert.match(programPage, /if \(location\.hash !== '#form-b' \|\| !data \|\| scrolledFor\.current === id\) return;\s*scrolledFor\.current = id;\s*document\.getElementById\('form-b'\)\?\.scrollIntoView\(\{ behavior: 'smooth', block: 'start' \}\);\s*\}, \[data, id, location\.hash\]\);/);
});

test('expense groups expand with a button (aria-expanded), all collapsed at first', () => {
  const summary = source('../components/projects/LibChecks.jsx');
  assert.match(summary, /useState\(\(\) => new Set\(\)\)/);
  assert.match(summary, /<button type="button" className="lib-sum-toggle" aria-expanded=\{expanded\} onClick=\{\(\) => toggle\(group\.key\)\}>/);
  assert.match(summary, /\{expanded \? '▾' : '▸'\}/);
  assert.match(summary, /\{expanded && group\.items\.map\(/);
});

test('Approve and Return keep the same handlers, payload, reason rule and disabled states', () => {
  assert.match(panel, /await decideApproval\(approval\.id, \{ decision, remarks: decision === 'returned' \? reason\.trim\(\) : '' \}\);/);
  assert.match(panel, /if \(decision === 'returned' && !reason\.trim\(\)\) \{\s*setActionError\('A reason is required to return a request\.'\);/);
  assert.match(panel, /disabled=\{busy\} onClick=\{\(\) => \{ setReturning\(true\); setActionError\(''\); \}\}>Return<\/button>/);
  assert.match(panel, /<button type="button" className="program-btn primary" disabled=\{busy\} onClick=\{\(\) => decide\('approved'\)\}>/);
  assert.match(panel, /<button type="button" className="program-btn primary" disabled=\{busy\} onClick=\{\(\) => decide\('returned'\)\}>/);
  assert.match(panel, /const actions = approval\?\.can_decide \? \(returning \?/);
  // Return is outlined red on a LIB only.
  assert.match(panel, /className=\{`program-btn\$\{isLib \? ' is-danger-outline' : ''\}`\}/);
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
