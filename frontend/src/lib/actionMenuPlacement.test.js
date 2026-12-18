import test from 'node:test';
import assert from 'node:assert/strict';
import { actionMenuPlacement } from './actionMenuPlacement.js';

// The record modal at 1440px, its "Download" button near the bottom of the
// panel, and the 180×102 "PDF / CSV" menu.
const dialog = { left: 340, right: 1100, top: 254, bottom: 945 };
const download = { left: 362, right: 476, top: 798, bottom: 842 };
const menu = { width: 180, height: 102 };

const place = (overrides = {}) => actionMenuPlacement({
  button: download, menu, bounds: dialog, align: 'start', ...overrides,
});

test('a left-edge button opens its menu to the right, inside the modal', () => {
  // Left follows the button (362), never the 180px-wide right edge (476).
  assert.equal(place().left, 362);
});

test('a menu tight at the bottom opens above the button instead of being cut', () => {
  // 842 + 6 + 102 = 950 would pass the modal's bottom edge (945 − 8 = 937).
  assert.deepEqual(place(), { top: 690, left: 362 });
});

test('a short menu that fits below stays below the button', () => {
  const short = { ...menu, height: 60 };
  assert.deepEqual(place({ menu: short }), { top: 848, left: 362 });
});

test('an end-aligned menu is clamped to the modal instead of running off its left edge', () => {
  // 476 − 180 = 296 is left of the modal's 8px inner margin (348).
  assert.equal(place({ align: 'end' }).left, 348);
});

test('a menu near the right edge keeps 8px of the bounds free', () => {
  const rightEdge = { left: 1290, right: 1436, top: 100, bottom: 144 };
  const viewport = { left: 0, right: 1440, top: 0, bottom: 1200 };
  assert.equal(place({ button: rightEdge, bounds: viewport, align: 'end' }).left, 1252);
});

test('a menu near the left edge never crosses it', () => {
  const leftEdge = { left: 2, right: 46, top: 100, bottom: 144 };
  const viewport = { left: 0, right: 390, top: 0, bottom: 844 };
  // On a 390px phone the start menu keeps 8px and stays fully visible.
  assert.equal(place({ button: leftEdge, bounds: viewport }).left, 8);
});

test('a menu taller than the room either way is pinned to the top margin', () => {
  const tight = { left: 40, right: 400, top: 120, bottom: 160 };
  const low = { left: 0, right: 600, top: 0, bottom: 300 };
  const tall = { width: 180, height: 280 };
  // Below 166 + 280 > 292; above 120 − 6 − 280 < 8 → pinned to 300 − 280 − 8.
  assert.deepEqual(place({ button: tight, bounds: low, menu: tall }), { top: 12, left: 40 });
});
