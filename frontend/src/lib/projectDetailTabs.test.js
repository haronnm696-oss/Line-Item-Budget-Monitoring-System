import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DETAIL_SUB_TABS, DETAIL_TABS, detailTabCounts, detailTabSearch, nextTabKey, projectTabPath, readDetailTab,
} from './projectDetailTabs.js';

const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const page = source('pages/program/ProgramProjectDetail.jsx');

/** The JSX of one top-level tab panel of the project page. */
function panel(key) {
  const start = page.indexOf(`<TabPanel idPrefix="pd" tabKey="${key}" current={tab}>`);
  assert.notEqual(start, -1, `panel ${key}`);
  const next = page.indexOf('<TabPanel idPrefix="pd" tabKey=', start + 1);
  return page.slice(start, next === -1 ? page.indexOf('{setup && dialog?.kind', start) : next);
}

/** The JSX of one sub-tab panel (Team / Spending). */
function subPanel(prefix, key) {
  const start = page.indexOf(`<TabPanel idPrefix="${prefix}" tabKey="${key}" current={sub}>`);
  assert.notEqual(start, -1, `sub-panel ${prefix} ${key}`);
  return page.slice(start, page.indexOf('</TabPanel>', start));
}

test('tabs in order; Line-item budget first', () => {
  assert.deepEqual(DETAIL_TABS.map((tab) => tab.label), ['Line-item budget', 'Releases', 'Team', 'Spending', 'Disbursements', 'Documents', 'Activity']);
  assert.deepEqual(DETAIL_SUB_TABS.team.map((tab) => tab.label), ['Members', 'Personnel']);
  assert.deepEqual(DETAIL_SUB_TABS.spending.map((tab) => tab.label), ['Paid expenses', 'Purchase requests']);
});

test('Line-item budget is the default, also for a missing or unknown ?tab', () => {
  assert.deepEqual(readDetailTab(''), { tab: 'budget', sub: null });
  assert.deepEqual(readDetailTab('?tab=nope'), { tab: 'budget', sub: null });
  assert.deepEqual(readDetailTab('?tab=BUDGET'), { tab: 'budget', sub: null });
  assert.deepEqual(readDetailTab(new URLSearchParams('sub=personnel')), { tab: 'budget', sub: null });
});

test('?tab=releases opens Releases; every tab can be opened from the URL', () => {
  assert.deepEqual(readDetailTab('?tab=releases'), { tab: 'releases', sub: null });
  for (const { key } of DETAIL_TABS) assert.equal(readDetailTab(`?tab=${key}`).tab, key);
});

test('sub-tabs: from ?sub, else the first one; a sub of another tab is ignored', () => {
  assert.deepEqual(readDetailTab('?tab=team'), { tab: 'team', sub: 'members' });
  assert.deepEqual(readDetailTab('?tab=team&sub=personnel'), { tab: 'team', sub: 'personnel' });
  assert.deepEqual(readDetailTab('?tab=team&sub=requests'), { tab: 'team', sub: 'members' });
  assert.deepEqual(readDetailTab('?tab=spending'), { tab: 'spending', sub: 'expenses' });
  assert.deepEqual(readDetailTab('?tab=spending&sub=requests'), { tab: 'spending', sub: 'requests' });
  assert.deepEqual(readDetailTab('?tab=releases&sub=personnel'), { tab: 'releases', sub: null });
});

test('old #anchors open their tab; ?tab wins over an anchor', () => {
  assert.deepEqual(readDetailTab('', '#personnel-title'), { tab: 'team', sub: 'personnel' });
  assert.deepEqual(readDetailTab('', '#releases'), { tab: 'releases', sub: null });
  assert.deepEqual(readDetailTab('', '#project-docs-title'), { tab: 'documents', sub: null });
  assert.deepEqual(readDetailTab('', '#unknown'), { tab: 'budget', sub: null });
  assert.deepEqual(readDetailTab('?tab=activity', '#releases'), { tab: 'activity', sub: null });
});

test('detailTabSearch keeps other parameters and drops a sub that does not belong', () => {
  assert.equal(detailTabSearch('?project=7&tab=team&sub=personnel', 'releases').toString(), 'project=7&tab=releases');
  assert.equal(detailTabSearch('?tab=budget', 'team', 'personnel').toString(), 'tab=team&sub=personnel');
  assert.equal(detailTabSearch('', 'spending', 'requests').toString(), 'tab=spending&sub=requests');
  assert.equal(detailTabSearch('', 'spending', 'bogus').toString(), 'tab=spending');
  assert.equal(detailTabSearch('', 'bogus').toString(), 'tab=budget');
  assert.equal(projectTabPath(12, 'team', 'personnel'), '/program-projects/12?tab=team&sub=personnel');
});

test('badge numbers: tab totals add their sub-tabs; no badge until a count has loaded', () => {
  const counts = detailTabCounts({ releases: 3, members: 4, personnel: 2, expenses: 5, requests: 1, documents: 6 });
  assert.deepEqual(counts, {
    budget: null, releases: 3, team: 6, spending: 6, disbursements: null, documents: 6, activity: null,
    members: 4, personnel: 2, expenses: 5, requests: 1,
  });
  const loading = detailTabCounts({ releases: 0, members: 2, personnel: null, expenses: 0, requests: null, documents: null });
  assert.equal(loading.releases, 0, 'zero shows as 0');
  assert.equal(loading.team, null, 'waits for Personnel');
  assert.equal(loading.members, 2);
  assert.equal(loading.spending, null);
  assert.equal(loading.documents, null);
});

test('arrow keys move between tabs and wrap; Home / End jump; other keys do nothing', () => {
  const keys = DETAIL_TABS.map((tab) => tab.key);
  assert.equal(nextTabKey(keys, 'budget', 'ArrowRight'), 'releases');
  assert.equal(nextTabKey(keys, 'budget', 'ArrowLeft'), 'activity');
  assert.equal(nextTabKey(keys, 'activity', 'ArrowRight'), 'budget');
  assert.equal(nextTabKey(keys, 'team', 'Home'), 'budget');
  assert.equal(nextTabKey(keys, 'team', 'End'), 'activity');
  assert.equal(nextTabKey(keys, 'team', 'Enter'), null);
});

test('DetailTabs: tablist / tab / tabpanel roles, aria-selected, roving tabindex, arrow keys', () => {
  const tabs = source('components/program/DetailTabs.jsx');
  assert.match(tabs, /role="tablist" aria-label=\{label\} onKeyDown=\{onKeyDown\}/);
  assert.match(tabs, /role="tab"/);
  assert.match(tabs, /aria-selected=\{selected\}/);
  assert.match(tabs, /tabIndex=\{selected \? 0 : -1\}/);
  assert.match(tabs, /aria-controls=\{`\$\{idPrefix\}-panel-\$\{tab\.key\}`\}/);
  assert.match(tabs, /const next = nextTabKey\(keys, current, event\.key\);/);
  assert.match(tabs, /\{count != null && <span className="pd-tab-count">\{count\}<\/span>\}/);
  // Every panel stays mounted and is only hidden: switching never reloads a section.
  assert.match(tabs, /role="tabpanel"/);
  assert.match(tabs, /hidden=\{tabKey !== current\}/);
});

test('the page reads the tab from the URL and writes it back (refresh, Back, shared links)', () => {
  assert.match(page, /const \{ tab, sub \} = readDetailTab\(searchParams, location\.hash\);/);
  assert.match(page, /setSearchParams\(detailTabSearch\(searchParams, nextTab, nextSub\), \{ state: location\.state, preventScrollReset: true \}\)/);
  assert.match(page, /<DetailTabs label="Project sections" idPrefix="pd" tabs=\{DETAIL_TABS\} current=\{tab\} counts=\{counts\}/);
  // Saving a dialog reloads the data (and the releases KPI) but keeps the URL, so the same tab stays open.
  assert.match(page, /function saved\(message\) \{\s*setDialog\(null\);\s*setNotice\(message\);\s*setReloadKey\(\(value\) => value \+ 1\);\s*refreshFunds\(\);\s*\}/);
});

test('header stays above the tabs: the header (with its KPI row), then the tab row', () => {
  const tabRow = page.indexOf('<DetailTabs label="Project sections"');
  const head = page.indexOf('<ProjectHeader');
  assert.ok(head > 0 && head < tabRow);
  // The KPI row is the header's (ProjectKpiRow); Time elapsed is its 6th card, in the same grid.
  assert.doesNotMatch(page, /className="pl-kpi-grid|kpiExtra=/);
  assert.match(page, /funds=\{funds\}\s*kpiMore=\{\(\s*<KpiCard\s*className="kpi-time"\s*icon=\{KPI_ICONS\.time\}\s*label="Time elapsed"/);
  assert.match(page, /\{headline && <span className="pd-runs">\{headline\}<\/span>\}/);
});

test('Line-item budget tab: Form B, LIB status, Locked, Review LIB', () => {
  const budget = panel('budget');
  assert.match(budget, /Line-item budget \(Form B\)/);
  assert.match(budget, /<LibPill status=\{lib\.status\} \/>/);
  assert.match(budget, /Review LIB \(Approve \/ Return\)/);
  assert.match(budget, /Locked/);
  // Read-only; red rows while the LIB is Draft / Returned (no setup, so no Fix).
  assert.match(budget, /<FormBTable formB=\{formB\} issues \/>/);
});

test('Releases tab: Add release, Split, the per-row menus', () => {
  const releases = panel('releases');
  assert.match(releases, />Add release<\/button>/);
  assert.match(releases, /Split 70% \/ 30%/);
  assert.match(releases, /<RowMenu name=\{tranche\.name\}/);
});

test('Team tab: Members (Add member, Users and roles) and Personnel sub-tabs', () => {
  const team = panel('team');
  assert.match(team, /<DetailTabs label="Team" idPrefix="pd-team" variant="underline" tabs=\{DETAIL_SUB_TABS\.team\} current=\{sub\}/);
  const members = subPanel('pd-team', 'members');
  assert.match(members, />Add member<\/button>/);
  assert.match(members, />Users and roles<\/Link>/);
  assert.match(subPanel('pd-team', 'personnel'), /<PersonnelSection key=\{teamVersion\} projectId=\{project\.id\} teamCount=\{team\.length\} formB=\{formB\} onCount=\{setPersonnelCount\} \/>/);
});

test('Spending tab: Paid expenses and Purchase requests sub-tabs', () => {
  assert.match(panel('spending'), /<DetailTabs label="Spending" idPrefix="pd-spending" variant="underline"/);
  assert.match(subPanel('pd-spending', 'expenses'), /Recent paid expenses/);
  assert.match(subPanel('pd-spending', 'requests'), /<PurchaseRequestsSection projectId=\{project\.id\} onCount=\{setRequestCount\} \/>/);
});

test('Disbursements tab: the read-only List of disbursements of the project, with In routing', () => {
  const disbursements = panel('disbursements');
  assert.match(disbursements, /<DisbursementsView\s+projectId=\{project\.id\}\s+role="PRG"/);
  // Program Leader sees the routing tab and the payroll names (the server sends them).
  assert.doesNotMatch(disbursements, /showRouting=\{false\}/);
  assert.deepEqual(readDetailTab('?tab=disbursements'), { tab: 'disbursements', sub: null });
  assert.deepEqual(readDetailTab('', '#disbursements'), { tab: 'disbursements', sub: null });
});

test('Documents tab and Activity tab', () => {
  assert.match(panel('documents'), /<ProjectDocumentsSection projectId=\{project\.id\} onCount=\{setDocumentCount\} \/>/);
  const activity = panel('activity');
  assert.match(activity, /Recent activity/);
  assert.match(activity, />Audit log<\/Link>/);
});

test('badge counts come from the payload and from the sections that load their own lists', () => {
  assert.match(page, /releases: tranches\.length,\s*members: team\.length,\s*personnel: personnelCount,\s*expenses: expenses\.length,\s*requests: requestCount,\s*documents: documentCount,/);
  for (const path of ['components/personnel/PersonnelSection.jsx', 'components/projects/PurchaseRequestsSection.jsx', 'components/projects/ProjectDocumentsSection.jsx']) {
    assert.match(source(path), /useReportCount\(onCount, list\.status === 'ready' \? \w+\.length : null\);/, path);
  }
});

test('the old #personnel-title link now opens Team > Personnel', () => {
  const manage = source('components/program/ProgramUserManage.jsx');
  assert.match(manage, /to=\{projectTabPath\(assignment\.project_id, 'team', 'personnel'\)\}/);
  assert.doesNotMatch(manage, /#personnel-title/);
});

test('tab styles: grey segmented box, white chosen tab, maroon badge, underline sub-tabs, wrap on narrow screens', () => {
  const css = source('styles/global.css');
  assert.match(css, /\.pd-tabs\{display:flex;flex-wrap:wrap;[^}]*border-radius:12px;background:var\(--pg2-track\)\}/);
  assert.match(css, /\.pd-tabs \.pd-tab\.is-active\{background:#fff;border-color:var\(--line-strong\)/);
  assert.match(css, /\.pd-tab\.is-active \.pd-tab-count\{background:var\(--pg2-brand\);color:#fff\}/);
  assert.match(css, /\.pd-subtabs \.pd-tab\.is-active\{color:var\(--pg2-brand\);border-bottom-color:var\(--pg2-brand\)\}/);
  assert.match(css, /\.pd-tab-panel\[hidden\]\{display:none\}/);
  assert.match(css, /\.pd-tab\{[^}]*min-height:44px/);
  assert.match(css, /\.pd-tab:focus-visible\{outline:2px solid var\(--pg2-brand\);outline-offset:2px\}/);
});
