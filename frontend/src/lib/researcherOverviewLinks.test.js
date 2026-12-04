import assert from 'node:assert/strict';
import test from 'node:test';
import { canOpen } from '../routes/access.js';
import { researcherOverviewLinks } from './researcherOverviewLinks.js';

test('every link keeps the current project', () => {
  assert.deepEqual(researcherOverviewLinks(7), {
    budget: '/budget?project=7',
    spent: '/transactions?project=7',
    remaining: '/budget?project=7',
    verified: '/transactions?project=7',
  });
});

test('no project: no query', () => {
  assert.deepEqual(researcherOverviewLinks(null), {
    budget: '/budget',
    spent: '/transactions',
    remaining: '/budget',
    verified: '/transactions',
  });
});

test('the Researcher may open every linked page', () => {
  for (const link of Object.values(researcherOverviewLinks(7))) {
    assert.ok(canOpen('RES', link), link);
  }
});
