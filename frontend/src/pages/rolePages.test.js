import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// No JSX renderer is set up for node:test, so these check the component sources.
const SRC = fileURLToPath(new URL('..', import.meta.url));
const source = (path) => readFileSync(join(SRC, path), 'utf8');

function sourceFiles(dir = SRC) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(jsx?|tsx?)$/.test(name) && !/\.test\.js$/.test(name) ? [path] : [];
  });
}

const rel = (path) => path.slice(SRC.length).replace(/\\/g, '/');

test('the top bar has the workspace switcher left of the bell, and no project <select>', () => {
  const shell = source('layouts/RoleShell.jsx');
  const header = shell.slice(shell.indexOf('<header className="program-topbar">'), shell.indexOf('</header>'));
  assert.ok(header.length > 0);
  assert.doesNotMatch(header, /<select|topBarExtra/);
  assert.match(header, /<WorkspaceSwitcher \/>\s*<NotificationBell \/>/);
  const layout = source('layouts/RoleLayout.jsx');
  assert.doesNotMatch(layout, /TopBarProjectPicker|topBarExtra/);
  assert.doesNotMatch(source('styles/global.css'), /topbar-project/);
  for (const file of sourceFiles()) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /TopBarProjectPicker|ProjectSelect/, rel(file));
  }
  // Sidebar links carry ?project= for every role, so the choice follows the user.
  assert.match(layout, /navTo=\{\(to\) => withProject\(to, current\.projectId\)\}/);
});

// Every page of the Research Assistant, Finance/Admin and Researcher menus
// whose title has a project line (Reports has its own Project field for the report).
const ROLE_PAGES = [
  'pages/dashboards/ResearchAssistantDashboard.jsx',
  'pages/assistant/AssistantExpenses.jsx',
  'pages/assistant/PurchaseRequests.jsx',
  'pages/assistant/AssistantPayroll.jsx',
  'pages/assistant/Documents.jsx',
  'pages/assistant/Tracking.jsx',
  'pages/assistant/BalancingQuery.jsx',
  'pages/dashboards/FinanceDashboard.jsx',
  'pages/leader/Disbursements.jsx',
  'pages/finance/FinancePayroll.jsx',
  'pages/leader/Transactions.jsx',
  'pages/dashboards/ResearcherDashboard.jsx',
  'pages/researcher/ResearcherBudget.jsx',
  'pages/leader/MyRequests.jsx',
];

test('every role page shows the shared project line, not its own', () => {
  for (const path of ROLE_PAGES) {
    const page = source(path);
    assert.match(page, /import ProjectLine from '\.\.\/\.\.\/components\/ProjectLine';/, path);
    const head = page.slice(page.indexOf('<div className="pl-head">'), page.indexOf('<LoadState'));
    assert.match(head, /<ProjectLine\s+picker=\{picker\}/, path);
    assert.doesNotMatch(head, /className="program-sub"/, `${path} writes its own project line`);
  }
});

test('the project line keeps title, code and status, with no "Switch project" menu', () => {
  const line = source('components/ProjectLine.jsx');
  assert.doesNotMatch(line, /ActionMenu|Switch project|chooseProject/);
  assert.match(line, /parts\.join\(' · '\)/);
  assert.match(line, /<ProgramPill value=\{project\.status\}/);
  assert.doesNotMatch(source('styles/global.css'), /project-switch/);
  // The page is about the project: its title and code are bold, in the primary text colour.
  assert.match(source('styles/global.css'), /\.project-line > span:first-child\{font-weight:600;color:var\(--pg2-ink, var\(--pg-ink\)\)\}/);
});

test('project pages say "Project …", not "My …" (the URL /my-requests stays)', () => {
  const nav = source('layouts/roleNav.js');
  assert.match(nav, /\{ to: '\/my-requests', label: 'Project requests'/);
  assert.match(nav, /label: 'Project records',/);
  assert.match(source('pages/leader/MyRequests.jsx'), /<h1 className="program-h1">Project requests<\/h1>\s*<ProjectLine picker=\{picker\} \/>/);
  assert.match(source('pages/dashboards/ProjectLeaderDashboard.jsx'), /program-card-title">Project requests</);
  const ra = source('pages/dashboards/ResearchAssistantDashboard.jsx');
  // Every Research Assistant sees the whole project; each row says who prepared it.
  assert.match(ra, /program-card-title">Latest project records<\/div>/);
  assert.match(source('pages/assistant/PurchaseRequests.jsx'), /caption="Project purchase requests"/);
  assert.match(source('pages/assistant/AssistantExpenses.jsx'), /program-card-title">Project expenses<\/div>/);
  for (const path of ['pages/dashboards/ResearchAssistantDashboard.jsx', 'pages/assistant/PurchaseRequests.jsx', 'pages/assistant/AssistantExpenses.jsx']) {
    assert.doesNotMatch(source(path), /by you|Encoded by|Recorded by you/, path);
  }
  assert.match(source('components/assistant/SubmissionTable.jsx'), /<th scope="col">Prepared by<\/th>/);
  for (const path of ['layouts/roleNav.js', 'pages/leader/MyRequests.jsx', 'pages/dashboards/ProjectLeaderDashboard.jsx', 'pages/dashboards/ResearchAssistantDashboard.jsx', 'pages/assistant/PurchaseRequests.jsx', 'pages/assistant/AssistantExpenses.jsx']) {
    assert.doesNotMatch(source(path), /['">]My [a-z]/, path);
  }
});

test('the workspace switcher: "<CODE>" alone when the project role is the account role, "<CODE> · <Role>" only when it differs, labelled "Working on <CODE> as <Role>", one ActionMenu, headings, role pills', () => {
  const switcher = source('components/WorkspaceSwitcher.jsx');
  // No visible "Working on:"; it is the aria-label and hover text.
  assert.doesNotMatch(switcher, /Working on: /);
  assert.match(switcher, /return `Working on \$\{workspace\.code\} as \$\{workspace\.role_label\}`;/);
  assert.match(switcher, /buttonLabel=\{workspace \? workingOn\(workspace\)/);
  // The role text renders only when the project role differs from the account role — both chip variants.
  assert.match(switcher, /<b className="ws-switch-code">\{workspace\.code\}<\/b>\s*\{workspace\.role !== user\?\.account_role && \(\s*<span className="ws-switch-role"> · \{workspace\.role_label\}<\/span>\s*\)\}/);
  assert.match(switcher, /<b className="ws-switch-code">\{only\.code\}<\/b>\s*\{only\.role !== user\?\.account_role && \(\s*<span className="ws-switch-role"> · \{only\.role_label\}<\/span>\s*\)\}/);
  assert.match(switcher, /<ActionMenu/);
  assert.match(switcher, /heading: 'Your projects'/);
  assert.match(switcher, /heading: 'Past projects'/);
  // Each row: code (bold), title (ellipsis), role pill on the right (the system's pill).
  assert.match(switcher, /<b>\{workspace\.code\}<\/b> <span className="ws-option-title">\{workspace\.title\}<\/span>/);
  assert.match(switcher, /className=\{`pu-role \$\{workspace\.role_slug\}`\}/);
  // Hidden with no workspaces (Program Leader); plain text with one.
  assert.match(switcher, /if \(!workspaces\?\.length\) return null;/);
  assert.match(switcher, /workspaces\.length === 1 && workspace/);
  // Nothing to add a project or change a role.
  assert.doesNotMatch(switcher, /Add project|Change role|api\/program|assignToProject|updateProgramUserRole/);
  const css = source('styles/global.css');
  assert.match(css, /\.ws-option-text\{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap\}/);
  // The button never truncates; the greeting gives way instead (shown whole or hidden).
  assert.doesNotMatch(css, /\.ws-switch-btn,\.ws-switch-static\{[^}]*max-width/);
  assert.match(css, /\.program-topbar-title\.is-clipped\{visibility:hidden\}/);
  assert.match(source('layouts/RoleShell.jsx'), /className=\{`program-topbar-title\$\{greetingFits \? '' : ' is-clipped'\}`\}/);
  // Mobile: the whole code in a smaller font, the role hidden on the button only.
  assert.match(css, /\.ws-switch-role\{display:none\}/);
  assert.match(css, /\.ws-switch-btn,\.ws-switch-static\{gap:4px;padding:0 8px;font-size:12px\}/);
  const menu = source('components/ActionMenu.jsx');
  assert.match(menu, /aria-label=\{buttonLabel\}/);
  assert.match(menu, /role=\{radio \? 'menuitemradio' : 'menuitem'\}/);
  assert.match(menu, /aria-checked=\{radio \? Boolean\(option\.checked\) : undefined\}/);
  assert.match(menu, /className="pu-menu-heading"/);
});

test('the profile pill and dropdown head show the account role; the switcher owns the project role', () => {
  const shell = source('layouts/RoleShell.jsx');
  assert.match(shell, /import \{ ROLE_MAP \} from '\.\.\/lib\/roles';/);
  assert.match(shell, /const accountRoleLabel = ROLE_MAP\[user\?\.account_role\]\?\.label \?\? roleInfo\?\.label \?\? fallbackName;/);
  assert.match(shell, /<span>\{accountRoleLabel\}<\/span>/);
  assert.match(shell, /<em>\{accountRoleLabel\}<\/em>/);
  // The active (workspace) role no longer labels the profile.
  assert.doesNotMatch(shell, /roleLabel = roleInfo\?\.label/);
});

test('the Research Assistant Overview has no header action buttons', () => {
  const page = source('pages/dashboards/ResearchAssistantDashboard.jsx');
  const head = page.slice(page.indexOf('<div className="pl-head">'), page.indexOf('{actions.feedback'));
  assert.ok(head.length > 0);
  assert.doesNotMatch(head, /pl-head-actions|<button|program-btn/);
  for (const label of ['Upload document', 'Purchase request', 'Upload payroll', 'Record expense']) {
    assert.doesNotMatch(head, new RegExp(`>\\s*${label}\\s*<`));
  }
  assert.doesNotMatch(page, /UploadDocumentDialog|RecordExpenseDialog|PurchaseRequestDialog/);
});

test('the Overview has no bottom "Missing receipts" card; its KPI opens Expenses and receipts', () => {
  const page = source('pages/dashboards/ResearchAssistantDashboard.jsx');
  assert.doesNotMatch(page, /function MissingReceipts|<MissingReceipts/);
  assert.match(page, /<Kpi to=\{`\/expenses\$\{q\}`\} label="Missing receipts"/);
});

test('the standalone "Upload document" dialog is gone', () => {
  for (const file of sourceFiles()) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /UploadDocumentDialog/, rel(file));
  }
});

test('no raw browser file input: only FileField renders one, visually hidden', () => {
  const offenders = sourceFiles()
    .filter((file) => !rel(file).endsWith('components/FileField.jsx'))
    .filter((file) => /type=["'{]+file\b|type:\s*['"]file['"]|createElement\(\s*['"]input['"]/.test(readFileSync(file, 'utf8')))
    .map(rel);
  assert.deepEqual(offenders, []);
  assert.match(source('components/FileField.jsx'), /className="file-field-input" type="file"/);
  assert.match(source('styles/global.css'), /\.file-field-input\{position:absolute;width:1px;height:1px/);
});

test('New purchase request uses the shared FileField', () => {
  assert.match(source('components/assistant/PurchaseRequestDialog.jsx'), /<FileField\s+id="ra-pr-file"/);
});

test('free-text record fields turn off browser suggestions', () => {
  const check = source('components/assistant/EnterExpenseCheckDialog.jsx');
  assert.match(check, /id="ex-check-no"[^>]*autoComplete="off"/);
  const purchase = source('components/assistant/PurchaseRequestDialog.jsx');
  for (const id of ['ra-pr-supplier', 'ra-pr-purpose']) {
    assert.match(purchase, new RegExp(`id="${id}"[^>]*autoComplete="off"`), id);
  }
  // Each item row's description.
  assert.match(purchase, /id=\{id\('desc'\)\}[^>]*autoComplete="off"/);
});

test('the Researcher Overview has no Reports card; Transaction summary is full width', () => {
  const page = source('pages/dashboards/ResearcherDashboard.jsx');
  assert.doesNotMatch(page, /program-card-title">Reports</);
  assert.doesNotMatch(page, /format=pdf|format=csv|res-export/);
  assert.match(page, /program-card-title">Transaction summary</);
  // Not in a two-column row any more.
  assert.doesNotMatch(page, /pl-row-charts/);
});

// The Researcher's menu: a plain PageTitle (no eyebrow, no read-only badge).
const RESEARCHER_PAGES = [
  ['pages/dashboards/ResearcherDashboard.jsx', /<PageTitle title="[^"]+" \/>/],
  ['pages/researcher/ResearcherBudget.jsx', /<PageTitle title="Budget" \/>/],
  ['pages/leader/Transactions.jsx', /<PageTitle title=\{transactionsTitle\(roleCode\)\} \/>/],
  ['pages/Reports.jsx', /<PageTitle title="Reports" \/>/],
];

test('no Researcher page shows a "Read-only access" badge', () => {
  for (const [path, title] of RESEARCHER_PAGES) {
    const page = source(path);
    assert.match(page, title, path);
    assert.doesNotMatch(page, /Read-only access|res-readonly|<PageTitle[^>]*readOnly/, path);
  }
  const pageTitle = source('components/PageTitle.jsx');
  assert.doesNotMatch(pageTitle, /Read-only access|res-readonly|readOnly/);
  assert.match(pageTitle, /<h1 className="program-h1">\{title\}<\/h1>/);
  assert.doesNotMatch(source('styles/global.css'), /\.res-readonly|\.res-title/);
});

test('the Reports page hides the Project field with one project and shows no payroll register to Researchers', () => {
  const page = source('pages/Reports.jsx');
  assert.match(page, /const showProjectField = showReportProjectField\(roleCode, projectsStatus, projectList\.length\);/);
  assert.match(page, /\{showProjectField && <div \{\.\.\.fieldProps\}>\s*<label htmlFor="report-param-project">/);
  assert.doesNotMatch(page, /REPORT_TYPES\.(map|find)/);
  assert.match(page, /const registerKey = listRow && seesRegister \?/);
});

test('the Researcher Budget reuses the Form B table read-only, with Remaining', () => {
  const page = source('pages/researcher/ResearcherBudget.jsx');
  assert.match(page, /<FormBTable formB=\{formB\} remaining \/>/);
  assert.doesNotMatch(page, /setup=|RowMenu/);
  // The Program Leader's project page is read-only too: the Project Leader prepares the LIB.
  assert.match(source('pages/program/ProgramProjectDetail.jsx'), /<FormBTable formB=\{formB\} issues \/>/);
  // Duplicate in the row menus only while Draft or Returned (lib/libStatus canAddLineItems).
  assert.match(source('components/projects/LibSection.jsx'), /<FormBTable formB=\{formB\} setup=\{canEdit \? setup : null\} onOpen=\{openDialog\} duplicate=\{canAdd\} issues \/>/);
});

test('the approved Line-item budget page reuses the same Form B table, with Spent / Pending / Available', () => {
  const page = source('pages/leader/LineItemBudget.jsx');
  assert.match(page, /import FormBTable from '\.\.\/\.\.\/components\/projects\/FormBTable';/);
  assert.match(page, /<FormBTable formB=\{formB\} balances=\{rows\} \/>/);
  // No second table of its own any more.
  assert.doesNotMatch(page, /<table|ld-budget-table|function Cells/);
  assert.doesNotMatch(page, /setup=|RowMenu/);
  // The Researcher's page uses the same component.
  assert.match(source('pages/researcher/ResearcherBudget.jsx'), /import FormBTable from '\.\.\/\.\.\/components\/projects\/FormBTable';/);

  // The shared table: Pending and Available instead of Remaining when it gets balances.
  const table = source('components/projects/FormBTable.jsx');
  assert.match(table, /export default function FormBTable\(\{ formB, setup = null, onOpen, remaining = false, duplicate = false, balances = null, issues = false \}\)/);
  assert.match(table, /<th scope="col" className="num">Pending<\/th>/);
  assert.match(table, /<Tip text="Available = allocated − spent − pending">Available<\/Tip>/);
  assert.match(table, /const span = 5 \+ \(opts\.balances \? 2 : opts\.remaining \? 1 : 0\) \+ \(opts\.setup \? 1 : 0\);/);
  // The computation line and the sub-totals stay (same rows for every page).
  assert.match(table, /className="fb-computation"/);
  assert.match(table, /label=\{`Sub-total, \$\{group\.name\}`\}/);
});

test('Form B sets PS and MOOE apart: coloured banner with totals, stripe, tinted Total row', () => {
  const table = source('components/projects/FormBTable.jsx');
  // Each section is its own tbody, classed by its type (fb-band-ps / fb-band-mooe).
  assert.match(table, /<tbody className=\{`fb-band fb-band-\$\{String\(section\.type\)\.toLowerCase\(\)\}`\}>/);
  // The banner stays a rowgroup header and carries the section totals, like the Total row.
  assert.match(table, /className="fb-section"\s+scope="rowgroup"[\s\S]*?totals=\{section\.subtotal\}/);
  assert.match(table, /<th scope=\{scope\}>\{label\}<\/th>/);
  // The line under each banner title.
  assert.match(table, /PS: 'Honoraria · paid through Payroll'/);
  assert.match(table, /MOOE: 'Paid through purchase requests'/);
  assert.match(table, /<span className="fb-band-note">\{note\}<\/span>/);
  // A gap before every section after the first.
  assert.match(table, /gap=\{index > 0\}/);

  const css = source('styles/global.css');
  assert.match(css, /\.fb-band-ps tr\.fb-section > \*\{background:#6F1D2A;color:#FFFFFF\}/);
  assert.match(css, /\.fb-band-mooe tr\.fb-section > \*\{background:#BE9A3E;color:#2E2206\}/);
  assert.match(css, /\.fb-band-ps tr:not\(\.fb-section\):not\(\.fb-gap\) > :first-child\{box-shadow:inset 4px 0 0 #6F1D2A\}/);
  assert.match(css, /\.fb-band-mooe tr:not\(\.fb-section\):not\(\.fb-gap\) > :first-child\{box-shadow:inset 4px 0 0 #BE9A3E\}/);
  assert.match(css, /\.fb-band-ps tr\.fb-sub-section > \*\{[^}]*background:#F8E7E4;color:#6F1D2A;border-top:1\.5px solid #6F1D2A\}/);
  assert.match(css, /\.fb-band-mooe tr\.fb-sub-section > \*\{[^}]*background:#F8EFD8;color:#6B4A0E;border-top:1\.5px solid #BE9A3E\}/);
});

test('the Project Leader only views: no review queue, no approve, return or cancel', () => {
  // The review queue and its panel are gone; the List of disbursements is read only.
  for (const file of sourceFiles()) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /from '[^']*\/(RecordPanel|useReviewActions|ReviewRow|Submissions)'/, rel(file));
  }
  const leader = source('api/leader.js');
  assert.doesNotMatch(leader, /payrollBatchStep|purchaseRequestStep|decideItem|fetchReviewItem|STEP_URL/);
  const view = source('components/disbursements/DisbursementsView.jsx');
  assert.doesNotMatch(view, /apiWrite|<button[^>]*>\s*(Approve|Return|Verify|Cancel)/);
});

test('only the maker Research Assistant cancels a purchase request or payroll, with a reason', () => {
  const actions = source('components/assistant/useRecordActions.jsx');
  assert.match(actions, /routingUrl\(item\.type, item\.id, 'cancel'\), \{ reason \}/);
  assert.match(actions, /<ConfirmDialog[\s\S]*reasonLabel="Reason"/);
  assert.match(source('components/assistant/ConfirmDialog.jsx'), /if \(reasonLabel && !reason\.trim\(\)\)/);
  // The button follows the server's can_cancel (true for the maker only).
  assert.match(source('components/assistant/AssistantRecordPanel.jsx'), /item\.can_cancel && \(/);
});

test('the Research Assistant routes purchase requests and payroll and enters the check', () => {
  const panel = source('components/assistant/AssistantRecordPanel.jsx');
  for (const flag of ['can_route', 'can_issue_check', 'can_back_to_draft', 'can_undo_step', 'can_set_numbers']) {
    assert.match(panel, new RegExp(`item\\.${flag} && \\(`), flag);
  }
  assert.match(panel, /<RoutingTimeline routing=\{item\.routing\} \/>/);
  // No "Submitted" on a routed record: "Routing started" (routed_at) when it has started.
  assert.match(panel, /\{!routable && <div><dt>Submitted<\/dt>/);
  assert.match(panel, /\{routable && item\.routing\?\.routed_at && <div><dt>Routing started<\/dt><dd>\{formatDateTime\(item\.routing\.routed_at\)\}/);
  // A purchase request offers MOOE line items only.
  assert.match(source('components/assistant/PurchaseRequestDialog.jsx'), /const lineItems = purchaseRequestLineItems\(/);
  assert.match(source('pages/assistant/PurchaseRequests.jsx'), /const lines = purchaseRequestLineItems\(/);
  const actions = source('components/assistant/useRecordActions.jsx');
  assert.match(actions, /<RoutingStepDialog record=\{modal\.item\}/);
  assert.match(actions, /<IssueCheckDialog record=\{modal\.item\}/);
  assert.match(actions, /routingUrl\(item\.type, item\.id, 'back-to-draft'\), \{ remarks: reason \}/);
  assert.match(actions, /apiWrite\('delete', routingStepUrl\(/);
  // Purchase requests and payroll are never submitted, and payroll files are no longer uploaded.
  assert.doesNotMatch(actions, /purchaseRequestStep\(id, 'submit'\)|payrollBatchStep\(id, 'submit'\)|payroll_file/);
  const payroll = source('pages/assistant/AssistantPayroll.jsx');
  assert.doesNotMatch(payroll, /Upload payroll file|Submit batch|Net pay|row\.net/);
  assert.match(payroll, /<RoutingTimeline routing=\{record\.routing\} \/>/);
  assert.match(payroll, /actions\.issueCheck\(record\)/);
});

test('Finance/Admin reads purchase requests and payroll but never acts on them', () => {
  const page = source('pages/finance/FinancePurchaseRequests.jsx');
  assert.doesNotMatch(page, /apiWrite|NumbersDialog/);
  assert.doesNotMatch(source('pages/finance/FinancePayroll.jsx'), /apiWrite|can_verify|net pay|useVerifyActions/);
});
