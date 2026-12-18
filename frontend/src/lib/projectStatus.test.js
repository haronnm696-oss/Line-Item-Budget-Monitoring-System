import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PROJECT_STATUSES, STATUS_PILLS, canRecordSpending, checklistRows, closeoutReady, extensionErrors, isClosedProject,
  lifecycleHeadline, lifecycleMenuItems, lifecycleTimeline, liquidationAllowed, noSpendingText, reopenErrors, spendingBlocked, statusKey, statusPill, statusText,
  terminationErrors,
} from './projectStatus.js';

const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('the six statuses, in lifecycle order', () => {
  assert.deepEqual(PROJECT_STATUSES, ['Planning', 'Ongoing', 'Extended', 'For closeout', 'Completed', 'Terminated']);
});

test('each status pill has text plus an icon, never color alone', () => {
  assert.deepEqual(
    Object.fromEntries(PROJECT_STATUSES.map((label) => [label, STATUS_PILLS[label].tone])),
    { Planning: 'neutral', Ongoing: 'healthy', Extended: 'healthy', 'For closeout': 'amber', Completed: 'neutral', Terminated: 'risk' },
  );
  for (const label of PROJECT_STATUSES) assert.ok(STATUS_PILLS[label].icon, label);
  // ProgramPill knows the same presets.
  const pill = source('components/program/ProgramPill.jsx');
  assert.match(pill, /Extended: \['healthy', '↗'\]/);
  assert.match(pill, /'For closeout': \['amber', '◷'\]/);
  assert.match(pill, /Terminated: \['risk', '✕'\]/);
  assert.match(pill, /Closeout: \['amber', '◷'\]/);
});

test('Extended shows "Extended to {date}"; the other statuses their label', () => {
  const extended = { status: 'Extended', status_key: 'extended', status_note: 'Extended to Mar 31, 2027' };
  assert.equal(statusText(extended), 'Extended to Mar 31, 2027');
  assert.deepEqual(statusPill(extended), { label: 'Extended to Mar 31, 2027', tone: 'healthy', icon: '↗' });
  assert.equal(statusText({ status: 'For closeout', status_key: 'for_closeout', status_note: null }), 'For closeout');
  assert.equal(statusText({ status: 'Completed', status_note: 'Completed Dec 1, 2026' }), 'Completed');
  assert.equal(statusText(null), '');
  assert.equal(statusKey({ status: 'For closeout' }), 'for_closeout');
});

test('spending is blocked for For closeout, Completed and Terminated; liquidation only once Completed', () => {
  const approved = (key) => ({ lib_status: 'approved', status_key: key });
  assert.equal(canRecordSpending(approved('ongoing')), true);
  assert.equal(canRecordSpending(approved('extended')), true);
  assert.equal(canRecordSpending(approved('planning')), true);
  for (const key of ['for_closeout', 'completed', 'terminated']) {
    assert.equal(spendingBlocked({ status_key: key }), true, key);
    assert.equal(canRecordSpending(approved(key)), false, key);
  }
  assert.equal(canRecordSpending({ lib_status: 'draft', status_key: 'ongoing' }), false);
  assert.equal(liquidationAllowed({ status_key: 'for_closeout' }), true);
  assert.equal(liquidationAllowed({ status_key: 'terminated' }), true);
  assert.equal(liquidationAllowed({ status_key: 'completed' }), false);
  assert.equal(noSpendingText({ status: 'For closeout' }), 'This project is for closeout; no new spending can be recorded.');
  assert.equal(isClosedProject({ status_key: 'terminated' }), true);
  assert.equal(isClosedProject({ status_key: 'for_closeout' }), false);
});

test('the timeline: start, end (struck when extended), extended end, completed or terminated', () => {
  const steps = lifecycleTimeline({
    status_key: 'terminated', start_date: '2026-01-01', end_date: '2026-12-31', extended_end_date: '2027-03-31',
    extension_reference: 'DOST letter 12', terminated_at: '2027-02-01', terminated_by: 'Dr. PL',
  });
  assert.deepEqual(steps.map((step) => step.key), ['start', 'end', 'extended', 'terminated']);
  assert.equal(steps[1].superseded, true);
  assert.equal(steps[2].note, 'DOST letter 12');
  assert.equal(steps[3].note, 'by Dr. PL');
  assert.deepEqual(lifecycleTimeline({ status_key: 'ongoing', start_date: 'a', end_date: 'b' }).map((s) => s.key), ['start', 'end']);
  assert.deepEqual(lifecycleTimeline(null), []);
});

test('the closeout checklist: ✓ / ✗ and Mark completed only when all pass', () => {
  const checks = [{ key: 'terminal_report', ok: true }, { key: 'nothing_pending', ok: false }, { key: 'liquidations', ok: true }];
  assert.deepEqual(checklistRows(checks).map((row) => row.mark), ['✓', '✗', '✓']);
  assert.equal(closeoutReady(checks), false);
  assert.equal(closeoutReady(checks.map((check) => ({ ...check, ok: true }))), true);
  assert.equal(closeoutReady([]), false);
});

test('dialog checks match the server rules', () => {
  assert.deepEqual(extensionErrors({ end_date: '', reference: '' }, '2026-12-31'), {
    end_date: 'Enter the new end date.', reference: 'Enter the reference (e.g. the funder letter number).',
  });
  assert.equal(extensionErrors({ end_date: '2026-12-31', reference: 'X' }, '2026-12-31').end_date, 'The new end date must be after the current end date.');
  assert.deepEqual(extensionErrors({ end_date: '2027-01-01', reference: 'X' }, '2026-12-31'), {});
  assert.equal(extensionErrors({ end_date: '22222-01-01', reference: 'X' }, null).end_date, 'Enter a date between 2000 and 2100.');

  assert.equal(terminationErrors({ terminated_at: '2026-12-02', reason: 'x' }, '2026-12-01').terminated_at, 'The termination date cannot be in the future.');
  assert.equal(terminationErrors({ terminated_at: '2025-12-31', reason: 'x' }, '2026-12-01', '2026-01-01').terminated_at, 'The termination date cannot be before the start date.');
  assert.equal(terminationErrors({ terminated_at: '2026-12-01', reason: ' ' }, '2026-12-01').reason, 'Enter the reason for terminating the project.');
  assert.deepEqual(terminationErrors({ terminated_at: '2026-12-01', reason: 'Funder withdrew' }, '2026-12-01', '2026-01-01'), {});

  assert.deepEqual(reopenErrors({ reason: '' }), { reason: 'Enter the reason for reopening the project.' });
  assert.deepEqual(reopenErrors({ reason: 'Mistake' }), {});
});

test('the Projects page Status filter lists every status', () => {
  assert.match(source('pages/program/ProgramProjects.jsx'), /PROJECT_STATUSES\.map\(\(value\) => <option key=\{value\} value=\{value\}>\{value\}<\/option>\)/);
});

test('the header More menu keeps the lifecycle confirm dialogs; the Project status card is gone from the page', () => {
  const menu = source('components/program/ProjectLifecycleMenu.jsx');
  // Lifecycle actions, then Archive / Restore (two-step ArchiveDialog, lib/projectArchive.js).
  assert.match(menu, /const items = \[\.\.\.lifecycleMenuItems\(lifecycle\), \.\.\.archiveMenuItems\(lifecycle\)\];/);
  assert.match(menu, /<ArchiveDialog kind=\{dialog\}/);
  assert.match(menu, /buttonContent=\{<>More <span aria-hidden="true">▾<\/span><\/>\}/);
  for (const title of ['Record no-cost extension', 'Mark project completed', 'Terminate project', 'Reopen project']) {
    assert.match(menu, new RegExp(`<Dialog title="${title}"`));
  }
  const page = source('pages/program/ProgramProjectDetail.jsx');
  assert.match(page, /<ProjectLifecycleMenu projectId=\{project\.id\} project=\{project\} lifecycle=\{data\.lifecycle\} onSaved=\{saved\} \/>/);
  assert.doesNotMatch(page, /ProjectStatusCard/);
  // Header buttons in order: Edit details · More ▾ · Export Form B.
  const edit = page.indexOf('>Edit details</button>');
  const more = page.indexOf('<ProjectLifecycleMenu');
  const exportB = page.indexOf('Export Form B');
  assert.ok(edit > 0 && edit < more && more < exportB, 'Edit details, More, Export Form B');
});

const DAY = (iso) => `[${iso}]`;

test('lifecycleHeadline: "Runs until …", or the status text when it is not running', () => {
  const ongoing = { status_key: 'ongoing', current_end_date: '2026-12-31' };
  assert.equal(lifecycleHeadline(ongoing, null, DAY), 'Runs until [2026-12-31]');
  assert.equal(lifecycleHeadline({ status_key: 'extended', current_end_date: '2027-03-31' }, null, DAY), 'Runs until [2027-03-31]');
  assert.equal(lifecycleHeadline({ status_key: 'planning', start_date: '2027-01-15' }, null, DAY), 'Starts on [2027-01-15]');
  assert.equal(lifecycleHeadline({ status_key: 'for_closeout', current_end_date: '2026-11-30' }, null, DAY), 'Ended on [2026-11-30]');
  assert.equal(lifecycleHeadline({ status_key: 'completed', completed_at: '2026-12-01' }, null, DAY), 'Completed on [2026-12-01]');
  assert.equal(lifecycleHeadline({ status_key: 'terminated', terminated_at: '2026-10-02' }, null, DAY), 'Terminated on [2026-10-02]');
  // No lifecycle in the payload: the project's own status and end date.
  assert.equal(lifecycleHeadline(null, { status: 'Ongoing', end_date: '2026-06-30' }, DAY), 'Runs until [2026-06-30]');
});

test('More menu: Record extension and Terminate only while running; Mark completed / Reopen per lifecycle', () => {
  const keys = (lifecycle) => lifecycleMenuItems(lifecycle).map((item) => item.key);
  const running = { extend: true, terminate: true, complete: false, reopen: false };
  assert.deepEqual(keys({ status_key: 'ongoing', actions: running }), ['extend', 'terminate']);
  assert.deepEqual(keys({ status_key: 'extended', actions: running }), ['extend', 'terminate']);

  const terminate = lifecycleMenuItems({ actions: running }).find((item) => item.key === 'terminate');
  assert.equal(terminate.label, 'Terminate');
  assert.equal(terminate.danger, true);
  assert.equal(lifecycleMenuItems({ actions: running })[0].label, 'Record extension');

  // For closeout: extension and terminate still allowed, plus Mark completed (disabled until the checks pass).
  const checks = [{ key: 'report', ok: true }, { key: 'pending', ok: false }];
  const closeout = { status_key: 'for_closeout', checks, actions: { extend: true, terminate: true, complete: true, reopen: false } };
  assert.deepEqual(keys(closeout), ['extend', 'complete', 'terminate']);
  const complete = lifecycleMenuItems(closeout).find((item) => item.key === 'complete');
  assert.equal(complete.disabled, true);
  assert.match(complete.note, /closeout checks/);
  const ready = lifecycleMenuItems({ ...closeout, checks: checks.map((check) => ({ ...check, ok: true })) });
  assert.equal(ready.find((item) => item.key === 'complete').disabled, false);

  // Completed / Terminated: only Reopen. Planning: nothing (no More button).
  const closed = { extend: false, terminate: false, complete: false, reopen: true };
  assert.deepEqual(keys({ status_key: 'completed', actions: closed }), ['reopen']);
  assert.deepEqual(keys({ status_key: 'terminated', actions: closed }), ['reopen']);
  assert.deepEqual(keys({ status_key: 'planning', actions: { extend: false, terminate: false, complete: false, reopen: false } }), []);
  assert.deepEqual(keys(null), []);
});
