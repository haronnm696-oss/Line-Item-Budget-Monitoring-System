import test from 'node:test';
import assert from 'node:assert/strict';
import {
  archiveMenuItems, archiveSteps, archivedFilterLabel, archivedNote, isArchived, projectName, reportProjectLabel, withoutArchived,
} from './projectArchive.js';
import { lifecycleMenuItems } from './projectStatus.js';
import { projectListMenuItems } from './projectListMenu.js';

const keys = (items) => items.map((item) => item.key);

test('Archive is offered only for a completed or terminated project the server allows', () => {
  assert.deepEqual(archiveMenuItems({ status_key: 'completed', actions: { archive: true } }), [{ key: 'archive', label: 'Archive project' }]);
  assert.deepEqual(keys(archiveMenuItems({ status_key: 'terminated', actions: { archive: true } })), ['archive']);
  // Ongoing (or any running status): no Archive at all.
  assert.deepEqual(archiveMenuItems({ status_key: 'ongoing', actions: { archive: false }, archive_blocker: 'Only a completed or terminated project can be archived.' }), []);
  assert.deepEqual(archiveMenuItems({ status_key: 'for_closeout', actions: {} }), []);
  assert.deepEqual(archiveMenuItems(null), []);
});

test('a closed project with something pending shows Archive disabled with the reason', () => {
  const [item] = archiveMenuItems({ status_key: 'terminated', actions: { archive: false }, archive_blocker: 'This project still has 1 pending request.' });
  assert.equal(item.key, 'archive');
  assert.equal(item.disabled, true);
  assert.equal(item.note, 'This project still has 1 pending request.');
});

test('an archived project offers Restore only, and no lifecycle action', () => {
  const lifecycle = {
    status_key: 'completed', archived: true,
    actions: { extend: false, complete: false, terminate: false, reopen: false, archive: false, restore: true },
  };
  assert.deepEqual(keys(archiveMenuItems(lifecycle)), ['restore']);
  assert.deepEqual(lifecycleMenuItems(lifecycle), []);
});

test('archive and restore each need two confirmations, the last one naming the project', () => {
  const project = { code: 'RP-2026-101', title: 'Coastal survey' };
  for (const kind of ['archive', 'restore']) {
    const steps = archiveSteps(kind, project);
    assert.equal(steps.length, 2, `${kind} has two steps`);
    assert.equal(steps[0].confirmLabel, 'Continue');
    assert.match(steps[1].lines.join(' '), /RP-2026-101 · Coastal survey/);
    assert.match(steps[1].lines.join(' '), /audit log/);
    assert.notEqual(steps[1].confirmLabel, 'Continue');
  }
  assert.equal(archiveSteps('archive', project)[1].confirmLabel, 'Archive project');
  assert.equal(archiveSteps('restore', project)[1].confirmLabel, 'Restore project');
  // Step 1 says what archiving does: read-only, where it stays, nothing deleted.
  const first = archiveSteps('archive', project)[0].lines.join(' ');
  assert.match(first, /read-only/);
  assert.match(first, /Archived/);
  assert.match(first, /List of disbursements/);
  assert.match(first, /Nothing is deleted/);
});

test('project names fall back sensibly', () => {
  assert.equal(projectName({ code: 'X-1' }), 'X-1');
  assert.equal(projectName({}), 'this project');
});

test('archived rows are recognised, filtered and labelled', () => {
  const list = [{ id: 1, archived: false }, { id: 2, archived: true }, { id: 3 }];
  assert.deepEqual(withoutArchived(list).map((row) => row.id), [1, 3]);
  assert.deepEqual(withoutArchived(null), []);
  assert.equal(isArchived({ archived: true }), true);
  assert.equal(isArchived(undefined), false);
  assert.equal(reportProjectLabel({ title: 'Coastal survey', code: 'RP-1', archived: true }), 'Coastal survey (RP-1) · Archived');
  assert.equal(reportProjectLabel({ title: 'Coastal survey', code: 'RP-1' }), 'Coastal survey (RP-1)');
  assert.equal(archivedFilterLabel(3), 'Archived · 3');
  assert.equal(archivedFilterLabel(undefined), 'Archived · 0');
});

test('the read-only note says when and by whom', () => {
  const fmt = (value) => `D(${value.slice(0, 10)})`;
  assert.equal(
    archivedNote({ archived: true, archived_at: '2026-12-18T02:00:00+00:00', archived_by: 'Dr. Cruz' }, fmt),
    'Archived on D(2026-12-18) by Dr. Cruz. This project is read-only; restore it to make changes.',
  );
  assert.equal(archivedNote({ archived: false }, fmt), null);
});

test('an archived row on the Projects list has no Edit details', () => {
  const onEdit = () => {};
  assert.ok(keys(projectListMenuItems({ id: 1, code: 'A' }, { onEdit })).includes('edit'));
  const archived = keys(projectListMenuItems({ id: 1, code: 'A', archived: true }, { onEdit }));
  assert.ok(!archived.includes('edit'));
  assert.ok(archived.includes('view') && archived.includes('audit') && archived.includes('form-b'));
});
