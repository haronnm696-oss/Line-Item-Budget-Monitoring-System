import test from 'node:test';
import assert from 'node:assert/strict';
import { PROJECT_DETAILS_SAVED, SAVED_NOTICE_MS, menuPlacement, projectListMenuItems } from './projectListMenu.js';

const project = { id: 7, code: 'RP-2026/010', title: 'Seaweed study' };

test('row menu: "Edit details" is the second item, right after View details', () => {
  const items = projectListMenuItems(project, { detailState: { from: '/program-projects' }, onEdit: () => {} });
  assert.deepEqual(items.map((item) => item.label), [
    'View details', 'Edit details', 'Export Form B', 'View approvals', 'View audit log',
  ]);
});

test('row menu: Edit details is an action with a pencil icon and a divider under it; the rest are links', () => {
  const onEdit = () => {};
  const [view, edit, ...rest] = projectListMenuItems(project, { detailState: { from: '/x' }, onEdit });
  assert.equal(edit.onSelect, onEdit);
  assert.equal(edit.to, undefined);
  assert.equal(edit.icon, 'pencil');
  assert.equal(edit.divider, true);
  assert.equal(view.to, '/program-projects/7');
  assert.deepEqual(view.state, { from: '/x' });
  for (const item of [view, ...rest]) {
    assert.equal(item.onSelect, undefined, item.label);
    assert.ok(item.to, item.label);
    assert.ok(!item.divider, item.label);
  }
  assert.equal(rest[0].to, '/program-reports?project=RP-2026%2F010&report=form-b&format=pdf');
  assert.equal(rest[1].to, '/program-approvals?project=7');
  assert.equal(rest[2].to, '/program-audit?project=7');
});

test('row menu: keys are unique', () => {
  const keys = projectListMenuItems(project, { onEdit: () => {} }).map((item) => item.key);
  assert.equal(new Set(keys).size, keys.length);
});

test('saved message, gone after about 4 seconds', () => {
  assert.equal(PROJECT_DETAILS_SAVED, '✓ Project details saved.');
  assert.equal(SAVED_NOTICE_MS, 4000);
});

// A 44px ⋯ button at the right edge of a 1200 × 800 window.
const button = (top) => ({ top, bottom: top + 44, right: 1180 });
const place = (top, menuHeight, viewportHeight = 800) => menuPlacement({
  rect: button(top), menuHeight, viewportWidth: 1200, viewportHeight,
});

test('menu placement: below the button when the real height fits', () => {
  // 5 items × 44px + divider + padding ≈ 245px; 800 − 144 − 4 − 8 = 644 free below.
  assert.deepEqual(place(100, 245), { right: 20, top: 148 });
});

test('menu placement: opens upward when it does not fit below (not a fixed 220px guess)', () => {
  // 120px free below: a 245px menu goes up, its bottom 4px above the button.
  const up = place(624, 245);
  assert.equal(up.top, undefined);
  assert.equal(up.bottom, 800 - 624 + 4);
  assert.equal(up.transformOrigin, 'bottom right');
  assert.equal(up.maxHeight, undefined);
  // The old check (564 + 220 = 784, not > 800) kept this one below, where it
  // ran to 568 + 245 = 813 px, past the window. The real height opens it upward.
  assert.ok(place(520, 245).bottom != null);
  // A shorter menu that does fit stays below.
  assert.equal(place(520, 100).top, 568);
});

test('menu placement: fits neither way → the roomier side, with a max height and scrolling', () => {
  const tight = place(150, 400, 500);
  // Below: 500 − 194 − 12 = 294; above: 150 − 12 = 138 → below, capped.
  assert.equal(tight.top, 198);
  assert.equal(tight.maxHeight, 294);
  assert.equal(tight.overflowY, 'auto');
});

test('menu placement: never closer than 8px to the right edge', () => {
  const placement = menuPlacement({ rect: { top: 100, bottom: 144, right: 1198 }, menuHeight: 200, viewportWidth: 1200, viewportHeight: 800 });
  assert.equal(placement.right, 8);
});
