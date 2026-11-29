import assert from 'node:assert/strict';
import test from 'node:test';

import {
  amountOrDash, checkTile, formBSummary, fullFormBPath, groupLabel,
  libCheckTiles, relativeDays, sectionTotal, toggleGroup,
} from './libChecks.js';

const peso = (n) => `₱${Number(n).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

test('a check tile matches when the value equals its target', () => {
  const tile = checkTile('DOST vs MOA grant', 1000000, 1000000, peso);
  assert.equal(tile.state, 'match');
  assert.equal(tile.status, '✓ Matches');
  assert.equal(tile.value, '₱1,000,000.00');
});

test('a check tile is off by the difference, over or short', () => {
  assert.deepEqual(
    [checkTile('x', 1200, 1000, peso).status, checkTile('x', 750.5, 1000, peso).status],
    ['✗ Off by ₱200.00', '✗ Off by ₱249.50'],
  );
  assert.equal(checkTile('x', 1200, 1000, peso).state, 'off');
  // Cent rounding never reads as a mismatch.
  assert.equal(checkTile('x', 0.1 + 0.2, 0.3, peso).state, 'match');
});

test('a tile without its target is hidden, not guessed', () => {
  assert.equal(checkTile('x', 100, null, peso), null);
  assert.equal(checkTile('x', 100, 0, peso), null);
  const tiles = libCheckTiles({ funder: 'DOST', funderTotal: 500, grant: null, allocated: 800, totalBudget: 800 }, peso);
  assert.deepEqual(tiles.map((tile) => tile.label), ['Allocated vs total budget']);
});

test('the two LIB tiles: funder vs MOA grant and allocated vs total budget', () => {
  const tiles = libCheckTiles({ funder: 'DOST', funderTotal: 500, grant: 500, allocated: 800, totalBudget: 1000 }, peso);
  assert.deepEqual(tiles.map((tile) => [tile.label, tile.state, tile.status]), [
    ['DOST vs MOA grant', 'match', '✓ Matches'],
    ['Allocated vs total budget', 'off', '✗ Off by ₱200.00'],
  ]);
  assert.equal(libCheckTiles({ funderTotal: 1, grant: 1 }, peso)[0].label, 'Funder vs MOA grant');
});

const formB = {
  labels: { funder: 'DOST', implementing_agency: 'MSU' },
  sections: [
    {
      type: 'PS', label: 'Personal Services', subtotal: { implementing_agency: 0, funder: 300, total: 300 },
      cost_types: [{
        cost_type: 'direct', label: 'Direct cost', subtotal: {},
        groups: [{
          name: 'Honoraria', subtotal: { implementing_agency: 0, funder: 300, total: 300 },
          items: [{ id: 1, name: 'Project Leader', funder_amount: 100, implementing_agency_amount: 0, allocated: 100 }],
          subgroups: [{ name: 'RA', items: [{ id: 2, name: 'RA 1' }, { id: 3, name: 'RA 2' }], subtotal: {} }],
        }],
      }],
    },
    {
      type: 'MOOE', label: 'Maintenance', subtotal: { implementing_agency: 50, funder: 150, total: 200 },
      cost_types: [
        { cost_type: 'direct', label: 'Direct', subtotal: {}, groups: [{ name: 'Supplies', subtotal: {}, items: [{ id: 4, name: 'Paper' }], subgroups: [] }] },
        { cost_type: 'indirect', label: 'Indirect', subtotal: {}, groups: [{ name: 'Supplies', subtotal: {}, items: [{ id: 5, name: 'Ink' }], subgroups: [] }] },
      ],
    },
  ],
  grand_total: { implementing_agency: 50, funder: 450, total: 500 },
};

test('the summary has one row per section and per expense group, with item counts', () => {
  const summary = formBSummary(formB);
  assert.equal(summary.itemCount, 5);
  assert.deepEqual(summary.sections.map((section) => section.type), ['PS', 'MOOE']);
  const honoraria = summary.sections[0].groups[0];
  assert.equal(groupLabel(honoraria), 'Honoraria · 3 items');
  assert.deepEqual(honoraria.items.map((item) => item.name), ['Project Leader', 'RA 1', 'RA 2']);
  // Same group name under Direct and Indirect: two rows with different keys.
  const keys = summary.sections[1].groups.map((group) => group.key);
  assert.equal(new Set(keys).size, 2);
  assert.equal(groupLabel(summary.sections[1].groups[0]), 'Supplies · 1 item');
  assert.deepEqual(summary.grandTotal, formB.grand_total);
  assert.deepEqual(formBSummary(null), { sections: [], itemCount: 0, grandTotal: null });
});

test('groups start collapsed; a click expands one and a second click collapses it', () => {
  const start = new Set();
  const opened = toggleGroup(start, 'PS|direct|Honoraria');
  assert.equal(start.size, 0, 'the previous state is not changed');
  assert.equal(opened.has('PS|direct|Honoraria'), true);
  const both = toggleGroup(opened, 'MOOE|direct|Supplies');
  assert.deepEqual([...both].sort(), ['MOOE|direct|Supplies', 'PS|direct|Honoraria']);
  assert.equal(toggleGroup(both, 'PS|direct|Honoraria').has('PS|direct|Honoraria'), false);
});

test('zero amounts show a dash', () => {
  assert.equal(amountOrDash(0, peso), '—');
  assert.equal(amountOrDash(undefined, peso), '—');
  assert.equal(amountOrDash('1500', peso), '₱1,500.00');
});

test('PS / MOOE totals for the submit dialog', () => {
  assert.equal(sectionTotal(formB, 'PS'), 300);
  assert.equal(sectionTotal(formB, 'MOOE'), 200);
  assert.equal(sectionTotal(null, 'PS'), 0);
});

test('"Open full Form B" goes to the project page Form B (an existing route)', () => {
  assert.equal(fullFormBPath(7), '/program-projects/7#form-b');
});

test('relative time for the header line', () => {
  const now = Date.parse('2026-11-29T12:00:00Z');
  assert.equal(relativeDays('2026-11-29T08:00:00Z', now), 'today');
  assert.equal(relativeDays('2026-11-28T08:00:00Z', now), 'yesterday');
  assert.equal(relativeDays('2026-11-26T08:00:00Z', now), '3 days ago');
  assert.equal(relativeDays('2026-12-01T08:00:00Z', now), 'today');
  assert.equal(relativeDays(null, now), '');
});
