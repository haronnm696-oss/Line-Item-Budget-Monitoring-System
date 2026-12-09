/*
 * The Program Leader's project page (pages/program/ProgramProjectDetail.jsx)
 * shows its sections in tabs. The chosen tab lives in the URL
 * (?tab=…&sub=…), so a refresh, the Back button and a shared link open the
 * same tab. A missing or unknown value opens the Line-item budget tab.
 */

export const DETAIL_TABS = [
  { key: 'budget', label: 'Line-item budget' },
  { key: 'releases', label: 'Releases' },
  { key: 'team', label: 'Team' },
  { key: 'spending', label: 'Spending' },
  // The List of disbursements of the project (read only) and what is in routing.
  { key: 'disbursements', label: 'Disbursements' },
  { key: 'documents', label: 'Documents' },
  { key: 'activity', label: 'Activity' },
];

export const DEFAULT_TAB = 'budget';

/** The sub-tabs of a tab (underline tabs), first one is the default. */
export const DETAIL_SUB_TABS = {
  team: [
    { key: 'members', label: 'Members' },
    { key: 'personnel', label: 'Personnel' },
  ],
  spending: [
    { key: 'expenses', label: 'Verified expenses' },
    { key: 'requests', label: 'Purchase requests' },
  ],
};

/*
 * Anchors that pointed into the long page before it had tabs
 * (e.g. Users and roles linked to #personnel-title). Old links and
 * bookmarks still open the right tab.
 */
const HASH_TABS = {
  'personnel-title': { tab: 'team', sub: 'personnel' },
  personnel: { tab: 'team', sub: 'personnel' },
  team: { tab: 'team', sub: 'members' },
  members: { tab: 'team', sub: 'members' },
  releases: { tab: 'releases' },
  tranches: { tab: 'releases' },
  'form-b': { tab: 'budget' },
  budget: { tab: 'budget' },
  'project-docs-title': { tab: 'documents' },
  documents: { tab: 'documents' },
  'purchase-requests': { tab: 'spending', sub: 'requests' },
  expenses: { tab: 'spending', sub: 'expenses' },
  activity: { tab: 'activity' },
  disbursements: { tab: 'disbursements' },
};

const isTab = (key) => DETAIL_TABS.some((tab) => tab.key === key);

/**
 * The tab and sub-tab to show: from ?tab / ?sub, else from an old anchor
 * (#personnel-title), else the Line-item budget. `sub` is null for a tab
 * without sub-tabs; an unknown sub falls back to that tab's first one.
 */
export function readDetailTab(search, hash = '') {
  const params = search instanceof URLSearchParams ? search : new URLSearchParams(search ?? '');
  let tab = params.get('tab');
  let sub = params.get('sub');
  if (!isTab(tab)) {
    const fromHash = HASH_TABS[String(hash ?? '').replace(/^#/, '')];
    tab = fromHash?.tab ?? DEFAULT_TAB;
    sub = fromHash?.sub ?? null;
  }
  const subs = DETAIL_SUB_TABS[tab];
  if (!subs) return { tab, sub: null };
  return { tab, sub: subs.some((item) => item.key === sub) ? sub : subs[0].key };
}

/**
 * The query string for a tab, keeping the page's other parameters. The
 * sub-tab is kept only when it belongs to the new tab.
 */
export function detailTabSearch(search, tab, sub = null) {
  const params = new URLSearchParams(search instanceof URLSearchParams ? search.toString() : search ?? '');
  params.set('tab', isTab(tab) ? tab : DEFAULT_TAB);
  const subs = DETAIL_SUB_TABS[tab];
  if (subs && subs.some((item) => item.key === sub)) params.set('sub', sub);
  else params.delete('sub');
  return params;
}

/** The project page's own path for a tab: e.g. Users and roles → Personnel. */
export function projectTabPath(projectId, tab, sub = null) {
  return `/program-projects/${projectId}?${detailTabSearch('', tab, sub).toString()}`;
}

const known = (value) => (Number.isFinite(value) ? value : null);
const sum = (...values) => (values.every((value) => value != null) ? values.reduce((a, b) => a + b, 0) : null);

/**
 * Badge numbers per tab and sub-tab. A count that has not loaded yet is
 * null (no badge); a tab that adds two counts waits for both.
 * Disbursements and Activity have no badge.
 */
export function detailTabCounts({ releases, members, personnel, expenses, requests, documents }) {
  const r = known(releases);
  const m = known(members);
  const p = known(personnel);
  const e = known(expenses);
  const q = known(requests);
  const d = known(documents);
  return {
    budget: null,
    releases: r,
    team: sum(m, p),
    spending: sum(e, q),
    disbursements: null,
    documents: d,
    activity: null,
    members: m,
    personnel: p,
    expenses: e,
    requests: q,
  };
}

/** The key one arrow press moves to (wraps around); Home and End jump. */
export function nextTabKey(keys, current, key) {
  const index = Math.max(0, keys.indexOf(current));
  if (key === 'ArrowRight') return keys[(index + 1) % keys.length];
  if (key === 'ArrowLeft') return keys[(index - 1 + keys.length) % keys.length];
  if (key === 'Home') return keys[0];
  if (key === 'End') return keys[keys.length - 1];
  return null;
}
