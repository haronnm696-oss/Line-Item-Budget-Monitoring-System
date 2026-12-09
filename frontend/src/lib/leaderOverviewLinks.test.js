import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { leaderOverviewLinks } from './leaderOverviewLinks.js';
import { DISBURSEMENT_TABS } from './disbursements.js';

test('every link keeps the current project', () => {
  assert.deepEqual(leaderOverviewLinks(7), {
    budget: '/budget?project=7',
    spent: '/transactions?project=7',
    remaining: '/budget?project=7',
    routing: '/disbursements?tab=routing&project=7',
    disbursements: '/disbursements?project=7',
  });
});

test('no project: no project param', () => {
  assert.deepEqual(leaderOverviewLinks(null), {
    budget: '/budget',
    spent: '/transactions',
    remaining: '/budget',
    routing: '/disbursements?tab=routing',
    disbursements: '/disbursements',
  });
});

test('"routing" is a tab of the List of disbursements', () => {
  assert.ok(DISBURSEMENT_TABS.some(([value]) => value === 'routing'));
});

test('the Overview has no "waiting for you" card: in routing and the newest disbursements instead', () => {
  const page = readFileSync(new URL('../pages/dashboards/ProjectLeaderDashboard.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(page, /waiting for you|to_review|links\.review/i);
  assert.match(page, /links\.routing/);
  assert.match(page, /kpis\?\.in_routing/);
  assert.match(page, /<RecentDisbursements /);
});
