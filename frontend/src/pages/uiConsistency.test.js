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
  'components/leader/RecordExpenseDialog.jsx',
  'components/leader/BudgetRequestDialog.jsx',
  'components/leader/ReturnDialog.jsx',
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
  const RECORD_PAGES = ['Transactions', 'Reports', 'Audit log'];
  for (const [role, groups] of Object.entries(ROLE_NAV)) {
    for (const group of groups) {
      if (group.items.some((item) => RECORD_PAGES.includes(item.label))) {
        assert.equal(group.label, 'Records', `${role}: ${group.label}`);
        assert.ok(group.items.every((item) => RECORD_PAGES.includes(item.label)), `${role}: only records in Records`);
      }
    }
  }
  const labels = (role) => ROLE_NAV[role].map((group) => group.label ?? null);
  assert.deepEqual(labels('PRG'), [null, 'Review', 'Records', 'Administration']);
  assert.deepEqual(labels('PL'), [null, 'Project', 'Review', 'Records']);
  assert.deepEqual(labels('FIN'), [null, 'Verify', 'Records']);
  assert.deepEqual(labels('RA'), [null, 'Encode', 'My work']);
  assert.deepEqual(labels('RES'), [null, 'View', 'Records']);
});

test('every Overview page is titled "Overview" with the project line (Program Leader: All projects)', () => {
  assert.match(source('pages/dashboards/ProgramLeaderDashboard.jsx'), /<h1 className="program-h1">Overview<\/h1>\s*<p className="program-sub">All projects<\/p>/);
  for (const page of ['ProjectLeaderDashboard', 'ResearchAssistantDashboard', 'FinanceDashboard']) {
    const text = source(`pages/dashboards/${page}.jsx`);
    assert.match(text, /<h1 className="program-h1">Overview<\/h1>\s*<ProjectLine picker=\{picker\} project=\{data\?\.project \?\? picker\.project\} \/>/, page);
  }
  assert.match(source('pages/dashboards/ResearcherDashboard.jsx'), /<PageTitle title="Overview" readOnly \/>\s*<ProjectLine picker=\{picker\} project=\{data\?\.project \?\? picker\.project\} \/>/);
});

test('muted second line under the subtitle: same style as the Project Leader\'s (pl-meta)', () => {
  assert.match(source('pages/dashboards/ProjectLeaderDashboard.jsx'), /<p className="program-sub pl-meta">/);
  // Research Assistant: the project's Project Leader.
  assert.match(
    source('pages/dashboards/ResearchAssistantDashboard.jsx'),
    /<ProjectLine picker=\{picker\} project=\{data\?\.project \?\? picker\.project\} \/>\s*\{data\?\.project\?\.project_leader && <p className="program-sub pl-meta">Project Leader: \{data\.project\.project_leader\}<\/p>\}/,
  );
  // Program Leader: "{n} projects" under "All projects".
  const program = source('pages/dashboards/ProgramLeaderDashboard.jsx');
  assert.match(program, /<p className="program-sub">All projects<\/p>\s*<p className="program-sub pl-meta">\{projectCount\} project\{projectCount === 1 \? '' : 's'\}<\/p>/);
  assert.match(program, /const projectCount = data\?\.meta\?\.project_count \?\? projects\.length;/);
});

test('Finance/Admin returns (not rejects) items; Status/Type filter labels', () => {
  const queue = source('pages/finance/VerificationQueue.jsx');
  assert.match(queue, /\['rejected', 'Returned by you'\]/);
  assert.doesNotMatch(queue, /Rejected by you/);
  const actions = source('components/finance/useVerifyActions.jsx');
  assert.match(actions, /confirmLabel="Return"/);
  // Same endpoint as before.
  assert.match(actions, /STEP_URL\[item\.type\]\(item\.id, 'reject'\)/);
  assert.match(source('components/finance/FinanceRecordPanel.jsx'), /onClick=\{\(\) => actions\.reject\(item\)\}>Return<\/button>/);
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

test('empty states offer the page\'s main action, with the same rule as the header button', () => {
  assert.match(source('components/LoadState.jsx'), /\{emptyAction && <div className="pa-empty-action">\{emptyAction\}<\/div>\}/);
  // canRecordSpending: LIB approved and the project not For closeout / Completed / Terminated.
  assert.match(source('pages/assistant/PurchaseRequests.jsx'), /emptyAction=\{projectId && canRecordSpending\(picker\.project\) && \(/);
  assert.match(source('pages/leader/MyRequests.jsx'), /emptyAction=\{picker\.projectId && libApproved\(picker\.project\) && \(/);
  assert.match(source('pages/leader/Transactions.jsx'), /emptyAction=\{isLeader && !hasFilters && picker\.projectId && canRecordSpending\(picker\.project\) && \(/);
  // The button may sit in a fragment with its "no funds released" hint (releasedFunds.test.js).
  assert.match(source('pages/assistant/AssistantExpenses.jsx'), /\{projectId && canRecordSpending\(picker\.project\) && \(\s*(?:<>\s*)?<button[^\n]*>Record expense<\/button>/);
});
