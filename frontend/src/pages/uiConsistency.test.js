import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ROLE_NAV } from '../layouts/roleNav.js';

// UI consistency pass: one form field style, one name for one thing, the
// same sidebar groups and Overview titles for every role. No JSX renderer is
// set up for node:test, so components are checked as source.
const SRC = fileURLToPath(new URL('..', import.meta.url));
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const source = (path) => readFileSync(join(SRC, path), 'utf8');

function files(dir, pattern) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path, pattern);
    return pattern.test(name) ? [path] : [];
  });
}

// Every form and modal touched by the pass.
const FORM_COMPONENTS = [
  'components/FormField.jsx',
  'components/FileField.jsx',
  'components/AcademicUnitFields.jsx',
  'components/ChangePasswordCard.jsx',
  'components/program/ProjectSetup.jsx',
  'components/program/ProgramAddUserModal.jsx',
  'components/program/ProgramAssignUserModal.jsx',
  'components/program/ProgramUserManage.jsx',
  'components/program/ApprovalPanel.jsx',
  'components/program/RegistrationReviewPanel.jsx',
  'components/personnel/PersonnelSection.jsx',
  'components/projects/ProjectDocumentsSection.jsx',
  'components/projects/LibSection.jsx',
  'components/projects/FormBImport.jsx',
  'components/assistant/EnterExpenseCheckDialog.jsx',
  'components/leader/BudgetRequestDialog.jsx',
  'components/assistant/PurchaseRequestDialog.jsx',
  'components/assistant/UploadDialog.jsx',
  'components/assistant/ConfirmDialog.jsx',
  'pages/assistant/AssistantPayroll.jsx',
  'pages/finance/FinancePurchaseRequests.jsx',
];

/** Visible text of every field label in a component's source. */
function labelTexts(text) {
  const found = [];
  for (const match of text.matchAll(/<(?:label|FormLabel)\b[^>]*>([^<{]+)</g)) found.push(match[1].trim());
  for (const match of text.matchAll(/\blabel="([^"]+)"/g)) found.push(match[1].trim());
  return found.filter(Boolean);
}

/** "PROJECT TITLE"-style labels; a lone acronym ("PS", "CSV") is fine. */
function uppercaseOnly(label) {
  const words = label.replace(/[^A-Za-z ]/g, ' ').split(/\s+/).filter(Boolean);
  return words.length >= 2 && words.every((word) => word === word.toUpperCase());
}

// Dialogs whose submit is a plain button, not a <form>.
const SUBMIT_WITHOUT_FORM = [
  'components/program/ApprovalPanel.jsx',
  'components/program/RegistrationReviewPanel.jsx',
  'components/projects/FormBImport.jsx',
];

// Inputs with nothing to submit as a form: list filters and searches, and
// the Profile photo picker (saved as soon as a photo is chosen).
const NO_SUBMIT = [
  'pages/AuditTrail.jsx',
  // Only a choice (radio): the check is entered in IssueCheckDialog, which has its summary.
  'components/disbursements/AddDisbursementDialog.jsx',
  'pages/Profile.jsx',
  'pages/Projects.jsx',
  'pages/Reports.jsx',
  'pages/leader/Transactions.jsx',
  'pages/program/ProgramAudit.jsx',
  'pages/program/ProgramProjects.jsx',
  'pages/program/ProgramUsers.jsx',
];

// Shared controls, used inside the forms.
const CONTROLS = [
  'components/AcademicUnitFields.jsx',
  'components/ContactNumberInput.jsx',
  'components/FileField.jsx',
  'components/MoneyInput.jsx',
  'components/auth/CodeInput.jsx',
];

test('every form and dialog with a submit shows the error summary', () => {
  const count = (text, pattern) => (text.match(pattern) ?? []).length;
  for (const path of files(SRC, /\.jsx$/)) {
    const name = path.slice(SRC.length).replaceAll('\\', '/');
    const text = readFileSync(path, 'utf8');
    const summaries = count(text, /<ErrorSummary\b/g);
    const forms = count(text, /<form\b/g);
    assert.ok(summaries >= forms, `${name}: ${forms} forms, ${summaries} error summaries`);
    // A new place with inputs either has a summary or is listed above with its reason.
    if (/<(?:input|textarea|FileField)\b/.test(text) && summaries === 0) {
      assert.ok([...NO_SUBMIT, ...CONTROLS].includes(name), `${name}: no error summary`);
    }
  }
  for (const path of SUBMIT_WITHOUT_FORM) assert.match(source(path), /<ErrorSummary\b/, path);
});

test('wrong fields are marked in CSS through aria-invalid, and the summary moves the focus only after a submit', () => {
  const css = source('styles/global.css');
  assert.match(css, /\[aria-invalid="true"\]/);
  assert.match(css, /#FFF8F7/i);
  const summary = source('components/ErrorSummary.jsx');
  assert.match(summary, /if \(!shown \|\| !\(submitted \|\| refused\)\) return;/);
  assert.match(summary, /<button type="button" className="error-summary-link"/);
  assert.match(css, /\.error-summary-link\{[^}]*min-height:44px/);
});

test('no field label in the touched forms is uppercase-only', () => {
  for (const path of FORM_COMPONENTS) {
    for (const label of labelTexts(source(path))) {
      assert.equal(uppercaseOnly(label), false, `${path}: "${label}"`);
    }
  }
});

test('field labels are sentence case, 13px semibold, never uppercase or letter-spaced', () => {
  const css = source('styles/global.css');
  const rule = (selector) => {
    const start = css.indexOf(`${selector}{`);
    assert.notEqual(start, -1, selector);
    return css.slice(start, css.indexOf('}', start));
  };
  for (const selector of ['.program-shell .program-field>label,.program-shell .program-label', '.form-label,.program-shell .form-label,.program-shell .program-field>label.form-label']) {
    const body = rule(selector);
    assert.doesNotMatch(body, /text-transform:\s*uppercase/, selector);
    assert.match(body, /font-size:13px/, selector);
    assert.match(body, /font-weight:600/, selector);
  }
  assert.match(rule('.form-label-required'), /color:var\(--pg-risk\)/);
  assert.match(rule('.form-label-optional'), /font-weight:400/);
  assert.match(css, /\.form-hint,\.program-shell \.form-hint\{[^}]*font-size:12px/);
});

test('the shared FormField: red "*" when required, grey " (optional)", helper text under the control', () => {
  const field = source('components/FormField.jsx');
  assert.match(field, /<span className="form-label-required" aria-hidden="true"> \*<\/span>/);
  assert.match(field, /<span className="form-label-optional"> \(optional\)<\/span>/);
  assert.match(field, /\{control\}\s*\{hint && !error && <FormHint/);
  // The old inline markers are gone from the forms.
  for (const path of FORM_COMPONENTS) {
    const text = source(path);
    assert.doesNotMatch(text, /<span className="ld-required">required/, path);
    assert.doesNotMatch(text, /<span className="ld-muted">optional/, path);
    assert.doesNotMatch(text, /label=["{`][^"}`]*\((optional|required)\)/, path);
  }
});

test('"Personnel Services" and "Maintenance &" appear nowhere in src or the report templates', () => {
  const targets = [
    ...files(SRC, /\.(jsx?|css)$/).filter((path) => !path.endsWith('uiConsistency.test.js')),
    ...files(join(ROOT, 'backend/app/Services'), /Report.*\.php$/),
    ...files(join(ROOT, 'backend/app/Http/Controllers'), /Report.*\.php$/),
    ...files(join(ROOT, 'backend/resources/views'), /\.php$/),
  ];
  assert.ok(targets.some((path) => path.endsWith('FormBReportService.php')), 'backend report templates are checked');
  for (const path of targets) {
    const text = readFileSync(path, 'utf8');
    assert.doesNotMatch(text, /Personnel Services/i, path);
    assert.doesNotMatch(text, /Maintenance (&|&amp;) Other/i, path);
  }
});

test('sidebar: the records group is "Records" for every role; work groups keep their verb', () => {
  // The List of disbursements is a record too: in Records for the Researcher,
  // in the work group (Review / Monitor) for the Project Leader and Finance/Admin.
  const RECORD_PAGES = ['Transactions', 'Reports', 'Audit log', 'List of disbursements'];
  for (const [role, groups] of Object.entries(ROLE_NAV)) {
    for (const group of groups) {
      if (group.items.some((item) => RECORD_PAGES.slice(0, 3).includes(item.label))) {
        assert.equal(group.label, 'Records', `${role}: ${group.label}`);
        assert.ok(group.items.every((item) => RECORD_PAGES.includes(item.label)), `${role}: only records in Records`);
      }
    }
  }
  const labels = (role) => ROLE_NAV[role].map((group) => group.label ?? null);
  assert.deepEqual(labels('PRG'), [null, 'Review', 'Records', 'Administration']);
  assert.deepEqual(labels('PL'), [null, 'Project', 'Review', 'Records']);
  assert.deepEqual(labels('FIN'), [null, 'Monitor', 'Records']);
  assert.deepEqual(labels('RA'), [null, 'Encode', 'Project records']);
  assert.deepEqual(labels('RES'), [null, 'View', 'Records']);
});

test('every Overview page: the project header with the greeting, then the H2 "Overview" (Program Leader: All projects)', () => {
  assert.match(source('pages/dashboards/ProgramLeaderDashboard.jsx'), /<h1 className="program-h1">Overview<\/h1>\s*<p className="program-sub">All projects<\/p>/);
  for (const page of ['ProjectLeaderDashboard', 'ResearchAssistantDashboard', 'FinanceDashboard', 'ResearcherDashboard']) {
    const text = source(`pages/dashboards/${page}.jsx`);
    assert.match(text, /<ProjectHeader project=\{picker\.project\} page="Overview"[^>]*funder=\{data\?\.project\?\.funder\} greeting summary=\{false\}/, page);
    assert.match(text, /<\/ProjectHeader>\s*<div className="pl-head">\s*<div>\s*<h2 className="page-h2">Overview<\/h2>|greeting summary=\{false\} \/>\s*<div className="pl-head">\s*<div>\s*<h2 className="page-h2">Overview<\/h2>/, page);
    assert.doesNotMatch(text, /program-h1/, page);
  }
});

test('muted second line under the subtitle: same style as the Project Leader\'s (pl-meta)', () => {
  // Research Assistant: the project's Project Leader, inside the project header.
  assert.match(
    source('pages/dashboards/ResearchAssistantDashboard.jsx'),
    /greeting summary=\{false\}>\s*\{data\?\.project\?\.project_leader && <p className="program-sub pl-meta">Project Leader: \{data\.project\.project_leader\}<\/p>\}\s*<\/ProjectHeader>/,
  );
  // Program Leader: "{n} projects" under "All projects".
  const program = source('pages/dashboards/ProgramLeaderDashboard.jsx');
  assert.match(program, /<p className="program-sub">All projects<\/p>\s*<p className="program-sub pl-meta">\{projectCount\} project\{projectCount === 1 \? '' : 's'\}<\/p>/);
  assert.match(program, /const projectCount = data\?\.meta\?\.project_count \?\? projects\.length;/);
});

test('Finance/Admin has no verification queue; Status filter label', () => {
  assert.equal(existsSync(join(SRC, 'pages/finance/VerificationQueue.jsx')), false);
  assert.equal(existsSync(join(SRC, 'components/finance/useVerifyActions.jsx')), false);
  assert.match(source('pages/finance/FinancePurchaseRequests.jsx'), /<label htmlFor="fin-pr-status">Status<\/label>/);
});

test('Reports: every Download button has the same outlined style; no abbreviated amounts in tables', () => {
  const reports = source('pages/Reports.jsx');
  assert.match(reports, /const DOWNLOAD_BUTTON = 'program-btn';/);
  assert.equal(reports.match(/downloadMenu\(r, DOWNLOAD_BUTTON,/g).length, 2);
  assert.doesNotMatch(source('pages/program/ProgramReports.jsx'), /program-btn primary/);
  for (const page of ['pages/program/ProgramProjects.jsx', 'pages/dashboards/ProgramLeaderDashboard.jsx']) {
    assert.doesNotMatch(source(page), /compactPeso/, page);
  }
});

test('the page\'s main action is in the header only, not again in the empty state', () => {
  for (const [path, label] of [
    ['pages/leader/MyRequests.jsx', />\s*Submit budget request\s*<\/button>/g],
    ['pages/assistant/PurchaseRequests.jsx', />\s*New purchase request\s*<\/button>/g],
  ]) {
    const page = source(path);
    const buttons = [...page.matchAll(label)];
    assert.equal(buttons.length, 1, path);
    assert.ok(buttons[0].index < page.indexOf('<LoadState'), `${path}: in the header`);
  }
});

test('Finance Purchase requests: the instruction is on its own line under the page name', () => {
  assert.match(
    source('pages/finance/FinancePurchaseRequests.jsx'),
    /<h2 className="page-h2">Purchase requests<\/h2>\s*\{projectId && <p className="program-sub pl-meta">Read-only\. The Research Assistant routes each request and enters the Cashier&apos;s check\.<\/p>\}/,
  );
});

test('Payroll: the PS line item picker says when it is used', () => {
  const page = source('pages/assistant/AssistantPayroll.jsx');
  assert.match(page, /id="ra-payroll-line-hint">Each person is charged to the line item on their Special Order\. This one is used only for people without one\.<\/p>/);
});

test('RA Overview recent rows: one fixed badge track on desktop, the card collapse under 900px', () => {
  const css = source('styles/global.css');
  // Fixed track (widest stage pill measured at 167px, "Approved (before routing)"): badge, date and amount line up row to row.
  assert.match(css, /\.ra-recent-row\{display:grid;grid-template-columns:minmax\(0,1fr\) 170px 110px 130px;/);
  assert.match(css, /\.ra-recent-row \.program-pill\{margin-top:0;justify-self:start\}/);
  // Under 900px the rows collapse to cards exactly as before.
  assert.match(css, /\.ra-recent-row\{grid-template-columns:minmax\(0,1fr\) auto;row-gap:6px\}/);
});

test('RA Overview balancing: the Line item picker on its own row, a 4-or-5-card grid that never leaves a card alone', () => {
  const css = source('styles/global.css');
  const check = source('components/assistant/BalancingCheck.jsx');
  // The picker stacks above the grid, capped so the select is not full-bleed.
  assert.match(css, /\.ra-balance-row\{display:grid;grid-template-columns:1fr;gap:12px;align-items:start\}/);
  assert.match(css, /\.ra-balance-row \.ra-balance-line\{margin:0;max-width:340px\}/);
  // "Older, waiting" still renders only while there is any (Option B), and the grid knows which count it has.
  assert.match(check, /\{legacy > 0 && \(/);
  assert.match(check, /className=\{`ra-balance-grid\$\{legacy > 0 \? ' is-legacy' : ''\}`\}/);
  // Desktop: 4 cards in 4 columns, 5 in 5 — no orphaned 4+1.
  assert.match(css, /\.ra-balance-grid\{display:grid;grid-template-columns:repeat\(4,minmax\(0,1fr\)\);gap:10px;margin-top:12px\}/);
  assert.match(css, /\.ra-balance-grid\.is-legacy\{grid-template-columns:repeat\(5,minmax\(0,1fr\)\)\}/);
  // 900–1200px: 2 columns for 4 cards (2+2), 3 for 5 (3+2) — never a lone card.
  assert.match(css, /@media \(max-width: 1200px\)\{\s*\.ra-balance-grid\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}\s*\.ra-balance-grid\.is-legacy\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\)\}\s*\}/);
  // ≤900px keeps two columns for both states (the existing rule, selector extended).
  assert.match(css, /\.ra-balance-grid,\.ra-balance-grid\.is-legacy\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}/);
  // Available: subtle green tint; the value stays text + icon, colour is extra.
  assert.match(css, /\.ra-balance-grid \.ra-balance\.is-available\{border-color:#BFE3CD;background:#F2F9F5\}/);
});
