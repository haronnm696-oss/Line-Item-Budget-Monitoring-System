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
});

test('the submit dialog sends no file: the encoded line items are the Form B', () => {
  // Note only; same disabled rule and loading text.
  assert.match(lib, /const data = await submitLib\(projectId, note\.trim\(\)\);/);
  assert.match(lib, /if \(busy\) return;/);
  assert.match(lib, /<button type="submit" className="program-btn primary" disabled=\{busy\}>\{busy \? 'Submitting…' : 'Submit for approval'\}<\/button>/);
  assert.match(lib, /<button type="button" className="program-btn" onClick=\{onClose\} disabled=\{busy\}>Cancel<\/button>/);
  // The Submit button on the summary still opens it only when the server allows it.
  assert.match(lib, /disabled=\{!lib\.can_submit\}/);
  // Header, counts, note placeholder, the lock hint.
  assert.match(lib, /LIB\{projectCode \? ` · \$\{projectCode\}` : ''\}[\s\S]*?Submit for approval/);
  assert.match(lib, /PS \{peso\(sectionTotal\(formB, 'PS'\)\)\} · MOOE \{peso\(sectionTotal\(formB, 'MOOE'\)\)\}/);
  assert.match(lib, /placeholder="e\.g\. Based on the MOA signed on January 15, 2026\."/);
  assert.match(lib, /You can't edit line items while the Program Leader reviews the LIB\./);
  // No upload in the dialog, and the API call never sends one.
  for (const gone of [/FileField/, /Signed Form B/, /setFile/, /fileProblem/, /preparing/]) {
    assert.doesNotMatch(lib, gone);
  }
  const api = source('../api/leader.js');
  const submit = api.slice(api.indexOf('export function submitLib'), api.indexOf('\n}\n', api.indexOf('export function submitLib')));
  assert.match(submit, /export function submitLib\(projectId, note\) \{/);
  assert.match(submit, /client\.post\(ENDPOINTS\.libSubmit\(projectId\), \{ note: note \|\| null \}\)/);
  assert.doesNotMatch(submit, /FormData|file/);
});

test('FileField is a drag-and-drop zone by default; a drop goes through the same handler as a pick', () => {
  const field = source('../components/FileField.jsx');
  assert.match(field, /Drag a file here or <span className="file-drop-choose">/);
  assert.match(field, /onDrop=\{onDrop\}/);
  assert.match(field, /input\.files = transfer\.files;\s*choose\(\{ target: input \}\);/);
  assert.match(source('../styles/global.css'), /\.file-drop\{/);
  // The allowed types and size show under the zone (lib/fileRules), not in the label.
  assert.match(field, /hint = FILE_HINT/);
  assert.match(field, /<FormHint>\{hintText\}<\/FormHint>/);
  // The link variant stays (profile photo).
  assert.match(field, /variant === 'link'/);
});

test('the Project Leader dashboard shows the LIB card with Prepare LIB / Submit for approval', () => {
  assert.match(leaderDashboard, /<LibStatusCard lib=\{lib\.data\.lib\}/);
  assert.match(lib, /card\.action === 'submit' \? 'Submit for approval' : 'Prepare LIB'/);
  assert.match(lib, /card\.reason &&/);
});

test('the Program Leader sees Form B read-only, with Approve / Return in the shared review panel', () => {
  assert.match(programPage, /<FormBTable formB=\{formB\} issues \/>/);
  assert.doesNotMatch(programPage, /Add line item/);
  assert.doesNotMatch(programPage, /LineItemDialog/);
  assert.match(programPage, /Review LIB \(Approve \/ Return\)/);
  assert.match(programPage, /<ApprovalPanel approvalId=\{lib\.approval_id\}/);
  // The panel's LIB view: check tiles and the two Form B tabs (read-only).
  assert.match(panel, /lib: \['Line-Item Budget \(Form B\)', LibDetails\]/);
  assert.match(panel, /<FormBSummaryTable formB=\{formB\} \/>/);
  assert.match(panel, /<FormBFullTable formB=\{formB\} \/>/);
  assert.doesNotMatch(panel, /<FormBTable/);
  assert.match(panel, /libCheckTiles\(\{\s*funder: labels\.funder,\s*funderTotal: totals\.funder,\s*grant: details\.grant,\s*allocated: totals\.total,\s*totalBudget: details\.total_budget,\s*\}, peso\)/);
});

test('the LIB review header holds the project, requester and since-when; no field grid or Attachments section', () => {
  assert.match(panel, /`\$\{isLib \? 'LIB approval' : approval\.type_label\} · \$\{approval\.project\?\.code \?\? ''\}`/);
  assert.match(panel, /\(isLib \? approval\?\.project\?\.title : null\) \?\? approval\?\.title/);
  assert.match(panel, /`since \$\{relativeDays\(approval\.resubmitted_at \?\? approval\.created_at\)\}`/);
  assert.match(panel, /\{!isLib && \(\s*<dl className="ld-fields">/);
  assert.match(panel, /\{!isLib && \(\s*<>\s*<h3 className="ld-panel-sub">Attachments<\/h3>/);
  // Other requests still say "No justification"; a LIB shows one NOTE line, hidden when empty.
  assert.match(panel, /: <div className="dm-note is-empty" role="note">No justification<\/div>/);
  assert.match(panel, /const libNote = isLib \? libNoteText\(approval\?\.justification\) : null;/);
  assert.match(panel, /libNote && <p className="lib-note" title=\{libNote\}><span className="lib-note-label">Note<\/span> “\{libNote\}”<\/p>/);
  assert.match(panel, /'Approving locks the LIB; changes then go through realignment\.'/);
});

test('the LIB review shows the 2 check tiles only, compact; an old attachment is a small link', () => {
  const details = panel.slice(panel.indexOf('function LibDetails'), panel.indexOf('const DETAILS'));
  // Exactly the two tiles from libCheckTiles, in the compact one-row style.
  assert.match(details, /<CheckTiles compact>\s*\{tiles\.map\(\(tile\) => <CheckTile key=\{tile\.label\} tile=\{tile\} compact \/>\)\}\s*<\/CheckTiles>/);
  assert.equal((details.match(/<CheckTile /g) ?? []).length, 1, 'no extra tile beside the two checks');
  assert.doesNotMatch(panel, /Signed Form B|SignedFormBTile|Not attached/);
  // An older request's file: "Attachment: {name}" under the tiles, through the secure download.
  assert.match(details, /<\/CheckTiles>\s*\)\}\s*<LibAttachments documents=\{documents\} \/>/);
  assert.match(panel, /Attachment:\{' '\}[\s\S]*?<a href=\{apiUrl\(doc\.download_url\)\} title=\{doc\.file_name\}>\{doc\.file_name\}<\/a>/);
  assert.match(panel, /if \(documents\.length === 0\) return null;/);
  // Compact tile: label and amount left, state right.
  const tiles = source('../components/projects/LibChecks.jsx');
  assert.match(tiles, /<div className="lib-check-main">\s*<div className="lib-check-label">\{tile\.label\}<\/div>\s*<div className="lib-check-value">\{tile\.value\}<\/div>\s*<\/div>\s*<div className="lib-check-status">\{tile\.status\}<\/div>/);
});

test('Summary is the default tab; Full Form B lists every item with its computation', () => {
  assert.match(panel, /const \[tab, setTab\] = useState\('summary'\);/);
  assert.match(panel, /const LIB_TABS = \[\['summary', 'Summary'\], \['full', 'Full Form B'\]\];/);
  assert.match(panel, /role="tablist"/);
  assert.match(panel, /role="tab"[\s\S]*?aria-selected=\{tab === key\}/);
  assert.match(panel, /key === 'full' \? `\$\{text\} · \$\{itemCount\} \$\{itemCount === 1 \? 'item' : 'items'\}` : text/);
  assert.match(panel, /\{tab === 'summary' \? <FormBSummaryTable formB=\{formB\} \/> : <FormBFullTable formB=\{formB\} \/>\}/);
  const tables = source('../components/projects/LibChecks.jsx');
  // Full Form B: category · cost type → group → every item, name plus computation and the three amounts.
  assert.match(tables, /const full = formBFull\(formB\);/);
  assert.match(tables, /\{group\.items\.map\(\(item, index\) => \{\s*const computation = itemComputationText\(item, peso\);/);
  assert.match(tables, /<div className="lib-item-name">\{item\.name\}<\/div>\s*\{computation && <div className="lib-item-computation">\{computation\}<\/div>\}/);
  assert.match(tables, /amountOrDash\(item\.implementing_agency_amount, peso\)[\s\S]*?amountOrDash\(item\.funder_amount, peso\)[\s\S]*?amountOrDash\(item\.allocated, peso\)/);
  assert.match(tables, /<GrandTotal totals=\{full\.grandTotal\} \/>/);
  // Summary groups no longer expand (the items are on the other tab).
  assert.doesNotMatch(tables, /aria-expanded|lib-sum-toggle|toggleGroup/);
  assert.doesNotMatch(panel, /Click a group to see its items/);
});

test('"Print / export Form B" (Full Form B tab only) runs the existing Export Form B action', () => {
  assert.match(panel, /\{tab === 'full' && projectId != null && \(\s*<button type="button" className="program-btn sm lib-export" disabled=\{exporting\} onClick=\{exportFormB\}>\s*\{exporting \? 'Preparing…' : 'Print \/ export Form B'\}/);
  assert.match(panel, /import \{ exportFormBPdf \} from '\.\.\/\.\.\/lib\/formBExport';/);
  assert.match(panel, /await exportFormBPdf\(projectId\);/);
  // The same function the Reports page runs for Export Form B (where the project page button leads).
  const reports = source('./Reports.jsx');
  assert.match(reports, /import \{ exportFormBPdf as printFormB \} from '\.\.\/lib\/formBExport';/);
  assert.match(reports, /await printFormB\(listRow\.id, escapeHtml\);/);
  assert.match(programPage, /to=\{`\/program-reports\?project=\$\{encodeURIComponent\(project\.code\)\}&report=form-b&format=pdf`\}>\s*Export Form B/);
  const exporter = source('../lib/formBExport.js');
  assert.match(exporter, /const doc = await fetchFormB\(projectId\);\s*printHtmlDocument\(/);
});

test('the review modal never links to another page', () => {
  assert.doesNotMatch(panel, /from 'react-router-dom'/);
  assert.doesNotMatch(panel, /<Link\b|target="_blank"|fullFormBPath|Open full Form B|window\.open|navigate\(/);
  assert.doesNotMatch(source('../lib/libChecks.js'), /fullFormBPath|#form-b/);
});

test('the project page opens the same review modal; the #form-b anchor and scroll are gone', () => {
  assert.match(programPage, /onClick=\{\(\) => openDialog\(\{ kind: 'reviewLib' \}\)\}>Review LIB \(Approve \/ Return\)<\/button>/);
  assert.match(programPage, /\{dialog\?\.kind === 'reviewLib' && lib\?\.approval_id && \(\s*<ApprovalPanel approvalId=\{lib\.approval_id\} onClose=\{\(\) => setDialog\(null\)\} onDecided=\{saved\} \/>/);
  // The Approvals page opens the very same component.
  assert.match(approvals, /import ApprovalPanel from '\.\.\/\.\.\/components\/program\/ApprovalPanel';/);
  assert.doesNotMatch(programPage, /form-b'|id="form-b"|scrollIntoView|scrolledFor/);
});

test('only the table area scrolls, with a sticky header row, at a fixed modal size', () => {
  assert.match(panel, /<div className="lib-tab-panel" id="lib-tab-panel" role="tabpanel"/);
  const css = source('../styles/global.css');
  assert.match(css, /\.lib-tab-panel\{flex:1 1 auto;min-height:160px;overflow:auto;/);
  assert.match(css, /\.lib-tab-panel \.lib-sum-table thead th\{position:sticky;top:0;/);
  // Group and item names: sentence case, 13px, no letter-spacing.
  assert.match(css, /\.program-shell \.lib-sum-table tbody th,\.program-shell \.lib-sum-table tfoot th\{\s*text-align:left;font-size:13px;font-weight:500;letter-spacing:0;text-transform:none;/);
  const modal = source('../styles/detail-modal.css');
  assert.match(modal, /\.dm-lib\{width:min\(860px,94vw\);height:min\(88vh,860px\)\}/);
  // The tables have no scroll wrapper of their own (that would break the sticky header).
  assert.doesNotMatch(source('../components/projects/LibChecks.jsx'), /program-scroll/);
});

test('Approve and Return keep the same handlers, payload, reason rule and disabled states', () => {
  assert.match(panel, /await decideApproval\(approval\.id, \{ decision, remarks: decision === 'returned' \? reason\.trim\(\) : '' \}\);/);
  assert.match(panel, /decision === 'returned' && !reason\.trim\(\) \? \{ remarks: 'A reason is required to return a request\.' \} : \{\}/);
  assert.match(panel, /if \(busy \|\| !problems\.check\(decision\)\) return;/);
  assert.match(panel, /disabled=\{busy\} onClick=\{\(\) => \{ setReturning\(true\); problems\.reset\(\); \}\}>Return<\/button>/);
  // Approve opens the confirmation (Approve LIB: Review → Confirm); its button decides.
  assert.match(panel, /<button type="button" className="program-btn primary" disabled=\{busy\} onClick=\{\(\) => \{ problems\.reset\(\); setConfirming\(true\); \}\}>/);
  assert.match(panel, /onConfirm=\{\(_reason, fail\) => decide\('approved', fail\)\}/);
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

test('the MOA grant is required, next to Total budget and out of the optional More details', () => {
  const setup = source('../components/program/ProjectSetup.jsx');
  assert.match(setup, /const GRANT_LABEL = 'Grant from the funder \(₱\)';/);
  assert.match(setup, /text\('funding_agency_amount', GRANT_LABEL, 'money', [^\n]*hint: 'Per the MOA\.'/);
  const budget = setup.indexOf("text('total_approved_budget'");
  const grant = setup.indexOf("text('funding_agency_amount'");
  const moreBox = setup.indexOf('<section className="ps-more">');
  assert.ok(budget > 0 && grant > budget && grant < moreBox, 'grant right after Total budget, before More details');
  assert.doesNotMatch(setup, /Grant amount from the funder \(per MOA\)/);
  assert.match(setup, /grantFieldError\(form\.funding_agency_amount/);
  // MOA number and date stay optional, inside More details.
  const moaNumber = setup.indexOf("text('moa_number'");
  assert.ok(moaNumber > moreBox, 'MOA number inside More details');
  const detail = source('./program/ProgramProjectDetail.jsx');
  assert.match(detail, /\{setup && !setup\.funder_grant && \(/);
  assert.match(detail, /\{GRANT_NOT_ENTERED\}/);
});

test('the LIB summary replaces the old totals block, and shows read-only once approved', () => {
  assert.match(lib, /const summary = libSummary\(lib, words\.funder, peso\);/);
  for (const gone of [/lib-totals/, /left to allocate/, /Against the total budget/, /Funder total against the grant/, /FundingWarnings/, /lib-submit-blocker/]) {
    assert.doesNotMatch(lib, gone);
  }
  assert.match(leaderPage, /<LibSummary lib=\{lib\.data\.lib\} labels=\{formB\?\.labels\} \/>/);
  assert.match(leaderPage, /const formB = lib\.data\?\.form_b \?\? null;/);
});

test('the Approvals list labels LIB approval requests', () => {
  assert.match(approvals, /lib_approval: 'LIB approval'/);
});

test('pages that record spending show the banner and hide the action until the LIB is approved', () => {
  // canRecordSpending = LIB approved and the project not For closeout / Completed / Terminated
  // (lib/projectStatus.js). Release requests keep the LIB rule only: liquidation stays allowed.
  const pages = {
    './assistant/PurchaseRequests.jsx': /canRecordSpending\(picker\.project\) && \(\s*<button[^\n]*?>New purchase request/,
    './assistant/AssistantPayroll.jsx': /spendingBlocked\(picker\.project\) \? \([\s\S]*?: !libApproved\(picker\.project\) \? \(/,
    './leader/MyRequests.jsx': /libApproved\(picker\.project\) && \(/,
  };
  for (const [path, hidden] of Object.entries(pages)) {
    const page = source(path);
    assert.match(page, /<LibBanner project=\{picker\.project\}/, path);
    assert.match(page, hidden, path);
  }
  // Expenses are no longer recorded by hand: neither page has a record button any more.
  assert.doesNotMatch(source('./assistant/AssistantExpenses.jsx'), />Record expense</);
  assert.doesNotMatch(source('./leader/Transactions.jsx'), /Record transaction|RecordExpenseDialog/);
  assert.match(source('../components/LibBanner.jsx'), /\{LIB_NOT_APPROVED\}\./);
});
