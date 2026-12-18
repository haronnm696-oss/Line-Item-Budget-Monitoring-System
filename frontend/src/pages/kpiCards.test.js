import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { budgetSplitText, remainingPct } from '../lib/projectKpis.js';

// One KPI card look everywhere: the Program Leader Overview's card, now the
// shared components/program/KpiCard.jsx. No JSX renderer is set up for
// node:test, so pages are checked as source.
const SRC = fileURLToPath(new URL('..', import.meta.url));
const source = (path) => readFileSync(join(SRC, path), 'utf8');

const OVERVIEWS = [
  'pages/dashboards/ProgramLeaderDashboard.jsx',
  'pages/dashboards/ProjectLeaderDashboard.jsx',
  'pages/dashboards/ResearcherDashboard.jsx',
  'pages/dashboards/ResearchAssistantDashboard.jsx',
  'pages/dashboards/FinanceDashboard.jsx',
  'pages/program/ProgramProjectDetail.jsx',
];

test('every Overview and the project page use the shared KpiCard, never inline card markup', () => {
  for (const page of OVERVIEWS) {
    const text = source(page);
    assert.match(text, /import KpiCard, \{ KPI_ICONS[^}]*\} from '\.\.\/\.\.\/components\/program\/KpiCard';/, page);
    assert.match(text, /<KpiCard\b/, page);
    assert.doesNotMatch(text, /className="[^"]*\bpl-kpi(?=[\s"])|pl-kpi-(value|label|head|sub|hero)|pd-kpi-value/, page);
  }
});

test('KpiCard keeps the Overview card classes (maroon featured card, gold bar on it)', () => {
  const card = source('components/program/KpiCard.jsx');
  assert.match(card, /`program-card pl-kpi\$\{to \? ' ra-kpi' : ''\}\$\{split \? ' ra-kpi-split' : ''\}\$\{featured \? ' pl-kpi-hero' : ''\}/);
  assert.match(card, /className=\{`pl-track\$\{featured \? ' pl-track-gold' : ''\}`\}/);
  assert.match(card, /<span className="pl-kpi-ic">\{icon\}<\/span>/);
});

test('Program Leader Overview: all four cards are links that keep the selected funder', () => {
  const page = source('pages/dashboards/ProgramLeaderDashboard.jsx');
  assert.match(page, /const links = programOverviewLinks\(funder\);/);
  const grid = page.slice(page.indexOf('<div className="pl-kpi-grid">'), page.indexOf('{pending > 0 && ('));
  const cards = grid.split('<KpiCard').slice(1);
  assert.equal(cards.length, 4);
  ['budget', 'spent', 'remaining', 'approvals'].forEach((key, index) => {
    assert.ok(cards[index].includes(`icon={KPI_ICONS.${key}}`), key);
    assert.ok(cards[index].includes(`to={links.${key}}`), key);
    // A Tip is a button, which cannot sit inside a link: that card is split.
    assert.equal(/^\s*split$/m.test(cards[index]), cards[index].includes('<Tip>'), key);
  });
});

test('Project Leader Overview: all four cards are links that keep the current project', () => {
  const page = source('pages/dashboards/ProjectLeaderDashboard.jsx');
  assert.match(page, /const links = leaderOverviewLinks\(picker\.projectId\);/);
  assert.match(page, /links=\{links\}/);
  const grid = page.slice(page.indexOf('<div className="pl-kpi-grid kpi-grid-5">'), page.indexOf('function AlertRow'));
  const cards = grid.split('<KpiCard').slice(1);
  assert.equal(cards.length, 4);
  // The funder's releases sit right after Remaining (the header shows no summary bar here).
  assert.match(cards[2], /<ReleasesKpi releases=\{releases\} funder=\{funder\} \/>/);
  // The fourth card is "In routing" (nothing waits for the leader's review any more).
  [['budget', 'budget'], ['spent', 'spent'], ['remaining', 'remaining'], ['time', 'routing']].forEach(([icon, link], index) => {
    assert.ok(cards[index].includes(`icon={KPI_ICONS.${icon}}`), icon);
    assert.ok(cards[index].includes(`to={links.${link}}`), link);
    assert.equal(/^\s*split$/m.test(cards[index]), cards[index].includes('<Tip>'), link);
  });
});

test('Researcher Overview: all four cards are links that keep the current project', () => {
  const page = source('pages/dashboards/ResearcherDashboard.jsx');
  assert.match(page, /const links = researcherOverviewLinks\(picker\.projectId\);/);
  const grid = page.slice(page.indexOf('<div className="pl-kpi-grid kpi-grid-5">'), page.indexOf('<div className="pl-row pl-row-trend">'));
  const cards = grid.split('<KpiCard').slice(1);
  assert.equal(cards.length, 4);
  assert.match(cards[2], /<ReleasesKpi releases=\{funds\.releases\} funder=\{data\.project\?\.funder\} \/>/);
  ['budget', 'spent', 'remaining', 'verified'].forEach((key, index) => {
    assert.ok(cards[index].includes(`icon={KPI_ICONS.${key}}`), key);
    assert.ok(cards[index].includes(`to={links.${key}}`), key);
    assert.equal(/^\s*split$/m.test(cards[index]), cards[index].includes('<Tip>'), key);
  });
});

test('the releases KPI card: "Available from releases" with the tip, "Released by <funder>" under it', () => {
  const card = source('components/ReleasesKpi.jsx');
  assert.match(card, /icon=\{KPI_ICONS\.released\}/);
  assert.match(card, /label=\{<Tip text=\{RELEASES_TIP\}>\{kpi\.label\}<\/Tip>\}/);
  // A Tip is a button: the card is not a link.
  assert.doesNotMatch(card, /\bto=/);
  // Every Overview and the Program Leader's project page show it; RA and Finance too.
  for (const page of OVERVIEWS.filter((path) => !path.includes('ProgramLeaderDashboard'))) {
    assert.match(source(page), /<ReleasesKpi releases=\{funds\.releases\}|<ReleasesKpi releases=\{releases\}/, page);
  }
  // Five cards in a row on a wide screen, then 3, 2, 1.
  const css = source('styles/global.css');
  assert.match(css, /\.pl-kpi-grid\.kpi-grid-5,\.ld-page \.pl-kpi-grid\.kpi-grid-5\{grid-template-columns:repeat\(5,minmax\(0,1fr\)\);gap:14px\}/);
  assert.match(css, /\.ld-page \.pl-kpi-grid\.ra-kpi-grid\{grid-template-columns:repeat\(4,minmax\(0,1fr\)\)\}/);
});

test('linked KPI cards show a focus outline', () => {
  const css = source('styles/global.css');
  assert.match(css, /\.program-shell a\.ra-kpi:focus-visible\{outline:2px solid var\(--pg-brand\);outline-offset:2px\}/);
  assert.match(css, /\.program-shell \.ra-kpi-link:focus-visible\{outline:2px solid var\(--pg-brand\);outline-offset:2px\}/);
});

test('project page: Total budget is the featured card; labels and subtexts as on the Overview', () => {
  const page = source('pages/program/ProgramProjectDetail.jsx');
  const grid = page.slice(page.indexOf('<div className="pl-kpi-grid kpi-grid-5">'), page.indexOf('<ProjectDocumentsSection'));
  const cards = grid.split('<KpiCard').slice(1);
  assert.equal(cards.length, 4);
  const [budget, spent, remaining, time] = cards;
  assert.match(remaining, /<ReleasesKpi releases=\{funds\.releases\} funder=\{project\.funder\} \/>/);

  assert.match(budget, /^\s*featured\b/);
  assert.match(budget, /icon=\{KPI_ICONS\.budget\}\s*label="Total budget"\s*value=\{peso\(project\.budget\)\}/);
  assert.match(budget, /sub=\{budgetSplitText\(setup, project\)\}/);
  assert.match(budget, /bar=\{project\.spent_pct\}/);

  assert.doesNotMatch(spent, /featured/);
  assert.match(spent, /icon=\{KPI_ICONS\.spent\}\s*label=\{<Tip>Spent<\/Tip>\}\s*value=\{peso\(project\.spent\)\}/);
  assert.match(spent, /sub=\{`\$\{formatPct\(project\.spent_pct\)\} of the budget`\}\s*bar=\{project\.spent_pct\}/);

  assert.match(remaining, /icon=\{KPI_ICONS\.remaining\}\s*label="Remaining balance"\s*value=\{peso\(project\.remaining\)\}/);
  assert.match(remaining, /sub=\{`\$\{formatPct\(remainingPct\(project\)\)\} still available`\}/);
  assert.doesNotMatch(remaining, /bar=/);

  assert.match(time, /icon=\{KPI_ICONS\.time\}\s*label="Time elapsed"\s*value=\{formatPct\(project\.time_pct\)\}/);
  assert.match(time, /sub=\{`\$\{project\.elapsed_days\} of \$\{project\.total_days\} days`\}\s*bar=\{project\.time_pct\}/);
});

test('the Total budget line: funder short name + MSU counterpart, counterpart hidden at 0', () => {
  const setup = { labels: { funder: 'DOST', implementing_agency: 'MSU' }, funding_totals: { funder: 2500000, implementing_agency: 678376, total: 3178376 } };
  assert.equal(budgetSplitText(setup, { funder: 'DOST' }), 'DOST ₱2,500,000.00 + MSU counterpart ₱678,376.00');
  const noCounterpart = { ...setup, funding_totals: { funder: 1000, implementing_agency: 0, total: 1000 } };
  assert.equal(budgetSplitText(noCounterpart, {}), 'DOST ₱1,000.00');
  // No setup / totals: no line.
  assert.equal(budgetSplitText(null, { funder: 'DOST' }), null);
  // No label: the project's funder short name.
  assert.equal(budgetSplitText({ funding_totals: { funder: 5, implementing_agency: 0 } }, { funder: 'PCAARRD' }), 'PCAARRD ₱5.00');
});

test('the Total budget split is joined with "+" on every Overview', () => {
  for (const page of ['ProjectLeaderDashboard', 'ResearcherDashboard']) {
    assert.match(source(`pages/dashboards/${page}.jsx`), /kpis\.funder_share\)\} \+ \$\{[^}]*\} counterpart \$\{peso\(/, page);
  }
});

test('Researcher Overview: a transaction without a reference shows a dash', () => {
  assert.match(source('pages/dashboards/ResearcherDashboard.jsx'), /\{row\.reference_no \|\| '—'\}/);
});

test('remaining percent of the budget (display only)', () => {
  assert.equal(remainingPct({ budget: 200, remaining: 50 }), 25);
  assert.equal(remainingPct({ budget: 0, remaining: 0 }), 0);
});
