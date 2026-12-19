import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { budgetSplit, projectKpiCards, remainingPercent } from '../lib/projectKpiRow.js';
import { RELEASES_TIP } from '../lib/projectHeader.js';

// One KPI card look everywhere: the shared components/program/KpiCard.jsx,
// and on every project page one KPI row (components/ProjectKpiRow.jsx)
// under the project header. No JSX renderer is set up for node:test, so
// pages are checked as source.
const SRC = fileURLToPath(new URL('..', import.meta.url));
const source = (path) => readFileSync(join(SRC, path), 'utf8');

/** Every project page of the Project Leader, Research Assistant, Finance/Admin and Researcher, and the Program Leader's project page. */
const PROJECT_PAGES = [
  // Project Leader
  'pages/dashboards/ProjectLeaderDashboard.jsx',
  'pages/leader/LineItemBudget.jsx',
  'pages/leader/Transactions.jsx',
  'pages/leader/Disbursements.jsx',
  'pages/leader/MyRequests.jsx',
  'pages/Reports.jsx',
  // Research Assistant
  'pages/dashboards/ResearchAssistantDashboard.jsx',
  'pages/assistant/PurchaseRequests.jsx',
  'pages/assistant/AssistantPayroll.jsx',
  'pages/assistant/Documents.jsx',
  'pages/assistant/Tracking.jsx',
  'pages/assistant/BalancingQuery.jsx',
  'pages/assistant/AssistantExpenses.jsx',
  // Finance/Admin
  'pages/dashboards/FinanceDashboard.jsx',
  'pages/finance/FinancePayroll.jsx',
  'pages/finance/FinancePurchaseRequests.jsx',
  // Researcher
  'pages/dashboards/ResearcherDashboard.jsx',
  'pages/researcher/ResearcherBudget.jsx',
  // Program Leader
  'pages/program/ProgramProjectDetail.jsx',
];

const kpis = {
  total_budget: 3178376, funder_share: 2500000, counterpart: 678376,
  total_spent: 317837.6, remaining: 2860538.4, utilization_pct: 10,
  in_routing: 2, in_routing_amount: 45000, funder: 'DOST', implementing_agency: 'MSU',
};
const releases = { released: 1000000, spent_pending: 400000, left: 600000 };

test('every project page uses the one ProjectKpiRow, through ProjectHeader; none builds its own KPI row', () => {
  for (const path of PROJECT_PAGES) {
    const page = source(path);
    assert.match(page, /<ProjectHeader\s/, path);
    // No page-made KPI grid, no old releases card or summary bar.
    assert.doesNotMatch(page, /className="pl-kpi-grid|<ReleasesKpi|summary=\{false\}|ph-summary/, path);
  }
  // The header always renders the row (no switch turns it off) and is its only user.
  const header = source('components/ProjectHeader.jsx');
  assert.match(header, /import ProjectKpiRow from '\.\/ProjectKpiRow';/);
  assert.match(header, /\n {6}<ProjectKpiRow kpis=\{shown\.kpis\} releases=\{shown\.releases\} loading=\{Boolean\(shown\.loading\)\} links=\{kpiLinks\} more=\{kpiMore\} extra=\{kpiExtra\} \/>\r?\n/);
  assert.doesNotMatch(header, /summary=|summary &&|ReleasesSummary|releaseCards/);
  for (const path of PROJECT_PAGES) assert.doesNotMatch(source(path), /import ProjectKpiRow|<ProjectKpiRow/, path);
  // The old pieces are gone.
  assert.equal(existsSync(join(SRC, 'components/ReleasesKpi.jsx')), false);
  assert.equal(existsSync(join(SRC, 'lib/projectKpis.js')), false);
});

test('KPI row: Total budget (maroon), Total spent, Remaining balance, Available from releases, In routing', () => {
  const cards = projectKpiCards(kpis, releases);
  assert.deepEqual(cards.map((card) => card.label), ['Total budget', 'Total spent', 'Remaining balance', 'Available from releases', 'In routing']);
  assert.deepEqual(cards.map((card) => Boolean(card.featured)), [true, false, false, false, false]);
  const [budget, spent, remaining, release, routing] = cards;
  assert.equal(budget.amount, 3178376);
  assert.equal(budget.sub, 'DOST ₱2,500,000.00 + MSU counterpart ₱678,376.00');
  assert.equal(budget.bar, 10);
  assert.equal(spent.sub, '10.0% of budget');
  assert.equal(spent.bar, 10);
  assert.equal(remaining.sub, '90.0% still available');
  assert.equal(remaining.bar, undefined);
  assert.equal(release.text, '₱600,000.00');
  assert.equal(release.sub, 'Released by DOST: ₱1,000,000.00');
  assert.equal(release.tip, 'releases');
  assert.equal(routing.count, 2);
  assert.equal(routing.sub, '₱45,000.00 moving through the offices');
  assert.equal(projectKpiCards({ ...kpis, in_routing: 0 }, releases)[4].sub, 'Nothing moving through the offices');
  // Older expenses waiting for their check are named too (the RA Tracking count).
  assert.equal(projectKpiCards({ ...kpis, in_routing: 0, awaiting_check: 2 }, releases)[4].sub, '0 moving through the offices · 2 waiting for the check');
  assert.equal(projectKpiCards({ ...kpis, awaiting_check: 1 }, releases)[4].sub, '2 moving through the offices · 1 waiting for the check');
  // The value is the total, so it never reads "0" while something waits for its check.
  const waitingOnly = projectKpiCards({ ...kpis, in_routing: 0, awaiting_check: 2 }, releases)[4];
  assert.deepEqual([waitingOnly.count, waitingOnly.sub], [2, '0 moving through the offices · 2 waiting for the check']);
  assert.equal(projectKpiCards({ ...kpis, awaiting_check: 1 }, releases)[4].count, 3);
  const nothing = projectKpiCards({ ...kpis, in_routing: 0, awaiting_check: 0 }, releases)[4];
  assert.deepEqual([nothing.count, nothing.sub], [0, 'Nothing moving through the offices']);
});

test('KPI row while loading: "—" for every figure, no lines and no bars', () => {
  const cards = projectKpiCards(null, null);
  assert.deepEqual(cards.map((card) => [card.amount ?? card.count ?? card.text ?? null, card.sub ?? null, card.bar ?? null]), [
    [null, null, null], [null, null, null], [null, null, null], ['—', null, null], [null, null, null],
  ]);
  const row = source('components/ProjectKpiRow.jsx');
  assert.match(row, /: '—'\);/);
});

test('the Total budget line and the remaining percent use the server\'s numbers and names', () => {
  assert.equal(budgetSplit({ funder_share: 5, counterpart: 0 }), 'Funder ₱5.00 + Implementing agency counterpart ₱0.00');
  assert.equal(remainingPercent({ total_budget: 200, remaining: 50 }), 25);
  assert.equal(remainingPercent({ total_budget: 0, remaining: 0 }), 0);
});

test('ProjectKpiRow: the shared KpiCard, exact values, tips on Total spent and the releases card', () => {
  const row = source('components/ProjectKpiRow.jsx');
  assert.match(row, /import KpiCard, \{ KPI_ICONS \} from '\.\/program\/KpiCard';/);
  assert.doesNotMatch(row, /AnimatedNumber/);
  assert.match(row, /const TIPS = \{ spent: SPENT_RULE, releases: RELEASES_TIP \};/);
  assert.equal(RELEASES_TIP, 'Based on the funds the funder has released so far, not the whole budget.');
  // A Tip is a button, which cannot sit inside a link: a linked card with a tip is split.
  assert.match(row, /split=\{Boolean\(to && card\.tip\)\}/);
  // Each card is marked (kpi-budget, kpi-spent…) so a phone keeps only those two bars.
  assert.match(row, /className=\{`kpi-\$\{card\.key\}`\}/);
  // One more card in the same grid (Program Leader: Time elapsed), after the five.
  assert.match(row, /className=\{`pl-kpi-grid project-kpi-row\$\{more \? ' has-more' : ''\}`\}/);
  assert.ok(row.indexOf('{more}') > row.indexOf('cards.map('));
  // The Overview's own cards: a second row of compact cards.
  assert.match(row, /\{extra && <div className="pl-kpi-grid project-kpi-extra">\{extra\}<\/div>\}/);
  // KpiCard takes the extra class.
  assert.match(source('components/program/KpiCard.jsx'), /\$\{extraClass \? ` \$\{extraClass\}` : ''\}`;/);
});

test('the Overviews\' own cards are the second row: RA Tracking, Drafts, Missing receipts; Finance Spent this month, Missing receipts', () => {
  const ra = source('pages/dashboards/ResearchAssistantDashboard.jsx');
  const raExtra = ra.slice(ra.indexOf('kpiExtra='), ra.indexOf('</ProjectHeader>'));
  assert.match(raExtra, /<TrackingKpi value=\{data\.kpis\.waiting\}[\s\S]*label="Drafts not yet routed"[\s\S]*label="Missing receipts"/);
  // Only Total budget is the maroon card.
  assert.doesNotMatch(ra, /\bfeatured\b/);

  const fin = source('pages/dashboards/FinanceDashboard.jsx');
  const finExtra = fin.slice(fin.indexOf('kpiExtra='), fin.indexOf('<div className="pl-head">'));
  assert.match(finExtra, /label=\{`Spent in \$\{kpis\.month_label \?\? 'this month'\}`\}[\s\S]*label="Missing receipts"/);
  assert.doesNotMatch(fin, /\bhero\b|featured/);
  assert.match(finExtra, /'No paid expenses yet'/);

  // Researcher: Recorded transactions.
  assert.match(source('pages/dashboards/ResearcherDashboard.jsx'), /kpiExtra=\{data && \(\s*<KpiCard\s*icon=\{KPI_ICONS\.verified\}\s*label="Recorded transactions"/);
  // Program Leader's project page: Time elapsed is the 6th card of the same grid, not a lone second row.
  const detail = source('pages/program/ProgramProjectDetail.jsx');
  assert.match(detail, /kpiMore=\{\(\s*<KpiCard\s*className="kpi-time"\s*icon=\{KPI_ICONS\.time\}\s*label="Time elapsed"/);
  assert.doesNotMatch(detail, /kpiExtra=/);
});

test('the Overviews\' KPI cards open their pages (links keep the project)', () => {
  assert.match(source('pages/dashboards/ProjectLeaderDashboard.jsx'), /kpiLinks=\{links\}/);
  assert.match(source('pages/dashboards/ResearcherDashboard.jsx'), /kpiLinks=\{links\}/);
  assert.match(source('pages/dashboards/FinanceDashboard.jsx'), /kpiLinks=\{\{\s*spent: `\/transactions\$\{q\}`,\s*routing: pageUrl\('\/disbursements', \{ tab: 'routing' \}, picker\.projectId\),\s*\}\}/);
});

test('KpiCard keeps the Overview card classes (maroon featured card, gold bar on it)', () => {
  const card = source('components/program/KpiCard.jsx');
  assert.match(card, /`program-card pl-kpi\$\{to \? ' ra-kpi' : ''\}\$\{split \? ' ra-kpi-split' : ''\}\$\{featured \? ' pl-kpi-hero' : ''\}/);
  assert.match(card, /className=\{`pl-track\$\{featured \? ' pl-track-gold' : ''\}`\}/);
  assert.match(card, /<span className="pl-kpi-ic">\{icon\}<\/span>/);
});

test('Program Leader Overview (all projects, not a project page): all four cards are links that keep the selected funder', () => {
  const page = source('pages/dashboards/ProgramLeaderDashboard.jsx');
  assert.match(page, /import KpiCard, \{ KPI_ICONS[^}]*\} from '\.\.\/\.\.\/components\/program\/KpiCard';/);
  assert.match(page, /const links = programOverviewLinks\(funder\);/);
  const grid = page.slice(page.indexOf('<div className="pl-kpi-grid">'), page.indexOf('{pending > 0 && ('));
  const cards = grid.split('<KpiCard').slice(1);
  assert.equal(cards.length, 4);
  ['budget', 'spent', 'remaining', 'approvals'].forEach((key, index) => {
    assert.ok(cards[index].includes(`icon={KPI_ICONS.${key}}`), key);
    assert.ok(cards[index].includes(`to={links.${key}}`), key);
    assert.equal(/^\s*split$/m.test(cards[index]), cards[index].includes('<Tip>'), key);
  });
});

/** The KPI row's CSS, from its first rule to the end of its ≤480px block. */
function kpiRowCss() {
  const css = source('styles/global.css');
  const start = css.indexOf('.project-kpis{');
  const phone = css.indexOf('@media (max-width: 480px){', start);
  return { css, all: css.slice(start, css.indexOf('\n}', phone) + 2), phone: css.slice(phone, css.indexOf('\n}', phone) + 2) };
}

test('layout: 5 cards at ≥1280px, 3 + 2 narrower, 2 columns at ≤768px; height follows the content, 16px padding', () => {
  const { css, all } = kpiRowCss();
  assert.match(all, /\.project-header \.project-kpis > \.pl-kpi-grid\{grid-template-columns:repeat\(5,minmax\(0,1fr\)\);gap:14px;align-items:stretch\}/);
  // No fixed or minimum height (the shared card has min-height:190px): stretch makes a row even, nothing more.
  assert.match(all, /\.project-header \.project-kpis \.pl-kpi\{min-height:0;padding:16px;text-align:left\}/);
  assert.doesNotMatch(all, /height:100%|min-height:[1-9]/);
  assert.match(all, /\.project-header \.project-kpis \.pl-kpi-label\{text-align:left\}/);
  assert.match(css, /@media \(max-width: 1279px\)\{\s*\.project-header \.project-kpis > \.pl-kpi-grid,\s*\.project-header \.project-kpis > \.pl-kpi-grid\.has-more\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\)\}/);
  assert.match(css, /@media \(max-width: 768px\)\{\s*\.project-header \.project-kpis > \.pl-kpi-grid,\s*\.project-header \.project-kpis > \.pl-kpi-grid\.has-more\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}/);
  // The thin summary bar and its short phone labels are gone, with the old page grids.
  assert.doesNotMatch(css, /\.ph-summary|\.ph-label-(short|full)|kpi-grid-5|ra-kpi-grid|fin-kpi-grid/);
});

test('Program Leader: 6 cards in one grid, 3 + 3, or 6 in a row at ≥1440px', () => {
  const { all } = kpiRowCss();
  assert.match(all, /\.project-header \.project-kpis > \.pl-kpi-grid\.has-more\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\)\}/);
  assert.match(all, /@media \(min-width: 1440px\)\{\s*\.project-header \.project-kpis > \.pl-kpi-grid\.has-more\{grid-template-columns:repeat\(6,minmax\(0,1fr\)\)\}/);
});

test('second row: compact cards, the value in one place (right of the label, one line, centered), a 20px value, a line below only when there is one', () => {
  const { all } = kpiRowCss();
  // A grid, not a wrapping flex row: a long label wraps in its own column and never pushes the value down.
  assert.match(all, /\.project-header \.project-kpi-extra \.pl-kpi\{display:grid;grid-template-columns:minmax\(0,1fr\) auto;align-items:center;/);
  assert.match(all, /\.project-header \.project-kpi-extra \.pl-kpi-head\{grid-column:1;grid-row:1\}/);
  assert.match(all, /\.project-header \.project-kpi-extra \.pl-kpi-value\{grid-column:2;grid-row:1;align-self:center;justify-self:end;margin:0;font-size:20px\}/);
  // The line and bar span the card below, so they never move the value.
  assert.match(all, /\.project-header \.project-kpi-extra \.pl-kpi-sub,\.project-header \.project-kpi-extra \.pl-track\{grid-column:1 \/ -1\}/);
  assert.doesNotMatch(all, /project-kpi-extra \.pl-kpi\{flex-direction:row;flex-wrap:wrap/);
  // KpiCard leaves the line out when there is none.
  assert.match(source('components/program/KpiCard.jsx'), /\{sub != null && sub !== '' && <div className="pl-kpi-sub">\{sub\}<\/div>\}/);
  // RA's second-row cards have no line.
  assert.match(source('pages/dashboards/ResearchAssistantDashboard.jsx'), /function Kpi\(\{ label, value, to, icon \}\) \{\s*return <KpiCard to=\{to\} icon=\{icon\} label=\{label\} value=\{count\(value\)\} \/>;/);
});

test('≤480px: 2 columns with Total budget full width on top, 20px value, 12px label, 12px padding, bars only on Total budget and Total spent', () => {
  const { phone } = kpiRowCss();
  assert.match(phone, /\.project-header \.project-kpis > \.pl-kpi-grid,\s*\.project-header \.project-kpis > \.pl-kpi-grid\.has-more\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\);gap:10px\}/);
  assert.match(phone, /\.project-header \.project-kpi-row > \.kpi-budget\{grid-column:1 \/ -1\}/);
  assert.match(phone, /\.project-header \.project-kpis \.pl-kpi\{padding:12px;/);
  assert.match(phone, /\.project-header \.project-kpis \.pl-kpi-value\{font-size:20px\}/);
  assert.match(phone, /\.project-header \.project-kpis \.pl-kpi-label\{font-size:12px\}/);
  assert.match(phone, /\.project-header \.project-kpis \.pl-kpi:not\(\.kpi-budget\):not\(\.kpi-spent\) \.pl-track\{display:none\}/);
  // Only those two cards carry a bar at all in the five (Remaining, releases and In routing have none).
  const cards = projectKpiCards(kpis, releases);
  assert.deepEqual(cards.filter((card) => card.bar != null).map((card) => card.key), ['budget', 'spent']);
});

test('a Tip label follows its text alignment: "Available from releases" stays left-aligned when it wraps', () => {
  const css = source('styles/global.css');
  // A <button> centers its text by default; the Tip button takes the card's alignment.
  assert.match(css, /\.tip-btn\{[^}]*text-align:inherit;/);
  assert.doesNotMatch(css, /\.pl-kpi-label\{[^}]*text-align:center/);
});

test('linked KPI cards show a focus outline', () => {
  const css = source('styles/global.css');
  assert.match(css, /\.program-shell a\.ra-kpi:focus-visible\{outline:2px solid var\(--pg-brand\);outline-offset:2px\}/);
  assert.match(css, /\.program-shell \.ra-kpi-link:focus-visible\{outline:2px solid var\(--pg-brand\);outline-offset:2px\}/);
});

test('Researcher Overview: a transaction without a reference shows a dash', () => {
  assert.match(source('pages/dashboards/ResearcherDashboard.jsx'), /\{row\.reference_no \|\| '—'\}/);
});
