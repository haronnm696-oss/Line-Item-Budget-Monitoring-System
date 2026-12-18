import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  archiveIntro, archiveMenuItems, archivedFilterLabel, archivedNote, isArchived, reportProjectLabel, withoutArchived,
} from './projectArchive.js';
import { archiveConfirm, recordsText, summaryRows } from './confirmSummaries.js';
import { formatDate } from './datetime.js';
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

test('step 1 says what happens and only opens the review (it never saves)', () => {
  const archive = archiveIntro('archive');
  assert.equal(archive.title, 'Archive project');
  assert.equal(archive.reviewLabel, 'Review archive');
  const text = archive.lines.join(' ');
  assert.match(text, /read-only/);
  assert.match(text, /Archived/);
  assert.match(text, /List of disbursements/);
  assert.match(text, /Nothing is deleted/);
  assert.equal(archiveIntro('restore').reviewLabel, 'Review restore');
  assert.match(archiveIntro('restore').lines.join(' '), /changed again/);
});

const PROJECT = { code: 'RP-2026-101', title: 'Coastal survey' };
const RECORDS = { line_items: 12, releases: 2, expenses: 20, payroll: 1, purchase_requests: 0, budget_requests: 0, liquidations: 0, documents: 5, total: 40 };
const rowsOf = (confirm) => Object.fromEntries(summaryRows(confirm.summary).map((row) => [row.label, row.value]));

test('archive review: the shared ConfirmDialog with project, status, completion date and records', () => {
  const confirm = archiveConfirm('archive', {
    project: PROJECT,
    lifecycle: { status: 'Completed', status_key: 'completed', completed_at: '2026-11-30', records: RECORDS },
    reason: '  Closed last year. ',
  });
  assert.equal(confirm.review, true, 'Review → Confirm (step 2 of 2, Back)');
  assert.equal(confirm.confirmLabel, 'Archive project');
  assert.equal(confirm.danger, true);
  const rows = rowsOf(confirm);
  assert.equal(rows.Project, 'RP-2026-101 · Coastal survey');
  assert.equal(rows.Status, 'Completed');
  assert.equal(rows['Completed on'], formatDate('2026-11-30'));
  assert.equal(rows.Records, '40 records (12 line items, 2 releases, 20 expenses, 1 payroll, 5 documents)');
  assert.equal(rows.Reason, 'Closed last year.');
  assert.match(confirm.note, /Nothing is deleted/);
});

test('a terminated project shows its termination date; restore says when it was archived', () => {
  const lifecycle = {
    status: 'Terminated', status_key: 'terminated', terminated_at: '2026-10-01', completed_at: null,
    archived: true, archived_at: '2026-12-18T02:00:00+00:00', archived_by: 'Dr. Cruz', records: { total: 1, expenses: 1 },
  };
  const archive = rowsOf(archiveConfirm('archive', { project: PROJECT, lifecycle }));
  assert.equal(archive['Terminated on'], formatDate('2026-10-01'));
  assert.ok(!('Completed on' in archive));
  assert.ok(!('Reason' in archive), 'no reason typed: no row');

  const restore = archiveConfirm('restore', { project: PROJECT, lifecycle });
  assert.equal(restore.confirmLabel, 'Restore project');
  assert.equal(restore.review, true);
  assert.equal(restore.danger, false);
  const rows = rowsOf(restore);
  assert.equal(rows.Records, '1 record (1 expense)');
  assert.equal(rows.Archived, `${formatDate('2026-12-18T02:00:00+00:00')} by Dr. Cruz`);
});

test('records text', () => {
  assert.equal(recordsText({ total: 0 }), 'No records');
  assert.equal(recordsText(null), '');
});

test('the menu wires Archive / Restore to the shared ConfirmDialog, with Review first', () => {
  const menu = readFileSync(new URL('../components/program/ProjectLifecycleMenu.jsx', import.meta.url), 'utf8');
  assert.match(menu, /\{\.\.\.archiveConfirm\(kind, \{ project, lifecycle, reason \}\)\}/);
  // The review opens from the form's submit; only the ConfirmDialog's onConfirm saves.
  assert.match(menu, /function ArchiveDialog[\s\S]*setReviewing\(true\)[\s\S]*function confirm\(\) \{\s*setReviewing\(false\);\s*save\('post', url/);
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
