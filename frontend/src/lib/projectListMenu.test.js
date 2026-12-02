import test from 'node:test';
import assert from 'node:assert/strict';
import { PROJECT_DETAILS_SAVED, projectListMenuItems } from './projectListMenu.js';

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

test('saved message', () => {
  assert.equal(PROJECT_DETAILS_SAVED, '✓ Project details saved.');
});
