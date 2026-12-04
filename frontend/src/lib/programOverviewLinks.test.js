import assert from 'node:assert/strict';
import test from 'node:test';
import { programOverviewLinks } from './programOverviewLinks.js';

test('All funders: no funder param; Spent is sorted largest first; Approvals opens the Pending tab', () => {
  const expected = {
    budget: '/program-projects',
    spent: '/program-projects?sort=spent&dir=desc',
    remaining: '/program-projects',
    approvals: '/program-approvals?tab=pending',
  };
  assert.deepEqual(programOverviewLinks(''), expected);
  assert.deepEqual(programOverviewLinks(), expected);
});

test('a selected funding source is kept on every link as funder=<id>', () => {
  const expected = {
    budget: '/program-projects?funder=3',
    spent: '/program-projects?sort=spent&dir=desc&funder=3',
    remaining: '/program-projects?funder=3',
    approvals: '/program-approvals?tab=pending&funder=3',
  };
  // The select gives the id as text.
  assert.deepEqual(programOverviewLinks('3'), expected);
  assert.deepEqual(programOverviewLinks(3), expected);
});
