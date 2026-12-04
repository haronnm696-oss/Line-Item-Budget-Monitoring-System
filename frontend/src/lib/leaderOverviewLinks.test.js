import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { leaderOverviewLinks } from './leaderOverviewLinks.js';

test('every link keeps the current project', () => {
  assert.deepEqual(leaderOverviewLinks(7), {
    budget: '/budget?project=7',
    spent: '/transactions?project=7',
    remaining: '/budget?project=7',
    review: '/submissions?tab=waiting&project=7',
  });
});

test('no project: no project param', () => {
  assert.deepEqual(leaderOverviewLinks(null), {
    budget: '/budget',
    spent: '/transactions',
    remaining: '/budget',
    review: '/submissions?tab=waiting',
  });
});

test('"waiting" is a tab of the Submissions page', () => {
  const page = readFileSync(new URL('../pages/leader/Submissions.jsx', import.meta.url), 'utf8');
  const tabs = page.slice(page.indexOf('const TABS = ['), page.indexOf('];', page.indexOf('const TABS = [')));
  assert.match(tabs, /\['waiting', /);
});
