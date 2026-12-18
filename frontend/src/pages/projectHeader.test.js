import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { breadcrumbItems, funderName, projectBadge, projectMetaLine, releaseCards } from '../lib/projectHeader.js';
import { switcherEyebrow, switcherName, switcherTooltip } from '../lib/workspaces.js';

// No JSX renderer is set up for node:test, so the pages are checked through their sources.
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

// ------------------------------------------------------------ rules

test('meta line: "<code> · Funded by <funder> · <start> – <end>"', () => {
  const format = (value) => `[${value}]`;
  const project = { code: 'RP-1', agency: 'DOST', start_date: '2026-01-01', end_date: '2026-12-31' };
  assert.equal(projectMetaLine(project, { format }), 'RP-1 · Funded by DOST · [2026-01-01] – [2026-12-31]');
  // A fuller funder name from the page wins; the Program Leader payload has `funder`.
  assert.equal(projectMetaLine(project, { funder: 'Department of Science', format }), 'RP-1 · Funded by Department of Science · [2026-01-01] – [2026-12-31]');
  assert.equal(funderName({ funder: 'PCAARRD', agency: 'x' }), 'PCAARRD');
  // Missing parts are left out.
  assert.equal(projectMetaLine({ code: 'RP-2' }, { format }), 'RP-2');
  assert.equal(projectMetaLine(null), '');
});

test('status badge: text plus icon; Archived wins over the lifecycle status', () => {
  assert.deepEqual(projectBadge({ status: 'Ongoing' }), { value: 'Ongoing', label: 'Ongoing', tone: 'healthy', icon: '▶' });
  assert.equal(projectBadge({ status: 'Completed' }).label, 'Completed');
  assert.equal(projectBadge({ status: 'Terminated' }).tone, 'risk');
  const archived = projectBadge({ status: 'Completed', archived: true });
  assert.equal(archived.label, 'Archived');
  assert.ok(archived.icon);
  assert.equal(projectBadge({}), null);
});

test('summary cards: Released, Spent and pending, Left to spend from the releases, "—" while loading', () => {
  assert.deepEqual(releaseCards({ released: 250000, spent_pending: 1234.5, left: 248765.5 }).map((card) => [card.label, card.value]), [
    ['Released', '₱250,000.00'],
    ['Spent and pending', '₱1,234.50'],
    ['Left to spend', '₱248,765.50'],
  ]);
  assert.deepEqual(releaseCards(null).map((card) => card.value), ['—', '—', '—']);
});

test('breadcrumb: Projects › <code> › <page>; the last item is the current page', () => {
  const items = breadcrumbItems({ code: 'RP-1', page: 'Payroll', overviewTo: '/dashboard/research-assistant?project=1' });
  assert.deepEqual(items.map((item) => item.label), ['Projects', 'RP-1', 'Payroll']);
  assert.equal(items[1].to, '/dashboard/research-assistant?project=1');
  assert.deepEqual(items.map((item) => item.current), [false, false, true]);
  // Program Leader project page: no page name, the code is current; Projects links to their list.
  const program = breadcrumbItems({ code: 'RP-1', projectsTo: '/program-projects' });
  assert.deepEqual(program.map((item) => item.label), ['Projects', 'RP-1']);
  assert.equal(program[0].to, '/program-projects');
  assert.equal(program[1].current, true);
});

test('switcher text: "Project · you are <Role>" and "<CODE> · <Title>"', () => {
  const ws = { code: 'RP-1', title: 'A long project title', role_label: 'Research Assistant' };
  assert.equal(switcherEyebrow(ws), 'Project · you are Research Assistant');
  assert.equal(switcherName(ws), 'RP-1 · A long project title');
  assert.equal(switcherTooltip(ws), 'RP-1 · A long project title (you are Research Assistant)');
  // No project chosen yet: the account role.
  assert.equal(switcherEyebrow(null, 'Researcher'), 'Project · you are Researcher');
  assert.equal(switcherName(null), 'Choose a project');
});

// ------------------------------------------------------------ pages

// Every page of a project for the Project Leader, Research Assistant,
// Finance/Admin and Researcher, with its page name.
const PROJECT_PAGES = [
  ['pages/dashboards/ProjectLeaderDashboard.jsx', 'Overview'],
  ['pages/dashboards/ResearchAssistantDashboard.jsx', 'Overview'],
  ['pages/dashboards/FinanceDashboard.jsx', 'Overview'],
  ['pages/dashboards/ResearcherDashboard.jsx', 'Overview'],
  ['pages/leader/LineItemBudget.jsx', 'Line-item budget'],
  ['pages/researcher/ResearcherBudget.jsx', 'Budget'],
  ['pages/leader/Transactions.jsx', '{transactionsTitle(roleCode)}'],
  ['pages/assistant/PurchaseRequests.jsx', 'Purchase requests'],
  ['pages/finance/FinancePurchaseRequests.jsx', 'Purchase requests'],
  ['pages/assistant/AssistantPayroll.jsx', 'Payroll'],
  ['pages/finance/FinancePayroll.jsx', 'Payroll'],
  ['pages/assistant/Documents.jsx', 'Documents'],
  ['pages/leader/Disbursements.jsx', 'List of disbursements'],
  ['pages/leader/MyRequests.jsx', 'Project requests'],
  ['pages/assistant/Tracking.jsx', 'Tracking'],
  ['pages/assistant/BalancingQuery.jsx', 'Balancing query'],
  ['pages/Reports.jsx', 'Reports'],
  ['pages/assistant/AssistantExpenses.jsx', 'Expenses and receipts'],
];

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test('every project page uses the one ProjectHeader: project title as the H1, the page name as an H2 below it', () => {
  for (const [path, name] of PROJECT_PAGES) {
    const page = source(path);
    assert.match(page, /import ProjectHeader from '(\.\.\/)+components\/ProjectHeader';/, path);
    assert.equal(page.match(/<ProjectHeader /g)?.length, 1, `${path}: one header`);
    const pageProp = name.startsWith('{') ? `page=${name}` : `page="${name}"`;
    assert.match(page, new RegExp(`<ProjectHeader project=\\{[^}]+\\} ${escape(pageProp)}`), path);
    assert.match(page, new RegExp(`<h2 className="page-h2">${escape(name)}</h2>`), path);
    // The header comes first; the page has no H1 of its own and no old project line.
    assert.ok(page.indexOf('<ProjectHeader ') < page.indexOf('<h2 className="page-h2">'), `${path}: header above the H2`);
    assert.doesNotMatch(page, /<h1|program-h1|ProjectLine|PageTitle|ReleasedLine/, path);
  }
});

test('the old project line and page title are gone; only ProjectHeader renders the project header', () => {
  assert.equal(existsSync(join(SRC, 'components/ProjectLine.jsx')), false);
  assert.equal(existsSync(join(SRC, 'components/PageTitle.jsx')), false);
  for (const file of sourceFiles()) {
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /ProjectLine|PageTitle|<ReleasedLine/, rel(file));
    if (!rel(file).endsWith('components/ProjectHeader.jsx')) {
      assert.doesNotMatch(text, /className="project-header"|className="ph-crumbs"/, rel(file));
    }
  }
  assert.doesNotMatch(source('styles/global.css'), /\.project-line/);
});

test('the header: breadcrumb nav, H1 with the title (whole on hover), status badge, meta line, three cards', () => {
  const header = source('components/ProjectHeader.jsx');
  assert.match(header, /<nav className="ph-crumbs" aria-label="Breadcrumb">/);
  assert.match(header, /aria-current=\{item\.current \? 'page' : undefined\}/);
  assert.match(header, /<h1 className="program-h1 ph-title" title=\{project\.title\}>\{project\.title\}<\/h1>/);
  assert.match(header, /badge && <ProgramPill value=\{badge\.value\} label=\{badge\.label\} tone=\{badge\.tone\} icon=\{badge\.icon\}/);
  assert.match(header, /<p className="ph-meta">\{projectMetaLine\(project, \{ funder \}\)\}<\/p>/);
  assert.match(header, /<ul className="ph-cards" aria-label="From the funder">/);
  // No new computation: the numbers are the balancing endpoint's releases.
  assert.doesNotMatch(source('lib/projectHeader.js'), /apiGet|useApiData|ENDPOINTS|\.reduce\(|[^=!]==?[^=]\s*\w+\s*[-+*/]\s*\w+/);
});

test('the greeting is only on the Overview pages, above the project header', () => {
  for (const [path, name] of PROJECT_PAGES) {
    const page = source(path);
    if (name === 'Overview') assert.match(page, /<ProjectHeader [^>]*\bgreeting\b/, path);
    else assert.doesNotMatch(page, /<ProjectHeader [^>]*\bgreeting\b/, path);
  }
  const header = source('components/ProjectHeader.jsx');
  assert.ok(header.indexOf('{greeting && <OverviewGreeting />}') < header.indexOf('<nav className="ph-crumbs"'), 'greeting above the breadcrumb');
});

test('Program Leader: only the project page uses the header; their other pages keep their own title', () => {
  const detail = source('pages/program/ProgramProjectDetail.jsx');
  assert.match(detail, /<ProjectHeader\s+project=\{\{ \.\.\.project, archived \}\}\s+projectsTo="\/program-projects"/);
  assert.doesNotMatch(detail, /<h1/);
  for (const [path, title] of [
    ['pages/program/ProgramProjects.jsx', 'Projects'],
    ['pages/program/ProgramApprovals.jsx', 'Approval requests'],
    ['pages/program/ProgramReports.jsx', 'Reports'],
    ['pages/program/ProgramAudit.jsx', 'Audit log'],
    ['pages/program/ProgramUsers.jsx', 'Users and roles'],
    ['pages/dashboards/ProgramLeaderDashboard.jsx', 'Overview'],
  ]) {
    const page = source(path);
    assert.doesNotMatch(page, /ProjectHeader/, path);
    assert.match(page, new RegExp(`<h1 className="program-h1">${title}</h1>`), path);
  }
});

test('mobile (390px): one summary card per row, the title cut to two lines', () => {
  const css = source('styles/global.css');
  assert.match(css, /\.ph-cards\{display:grid;grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  const mobile = css.slice(css.indexOf('/* Mobile (390px): one card per row'));
  assert.match(mobile, /\.ph-cards\{grid-template-columns:1fr\}/);
  assert.match(mobile, /\.ph-title\{[^}]*-webkit-line-clamp:2;line-clamp:2;overflow:hidden\}/);
});
