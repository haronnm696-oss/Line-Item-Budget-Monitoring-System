import test from 'node:test';
import assert from 'node:assert/strict';
import { createActivity, showsProgress } from './loadingActivity.js';
import { DONE_FOR_MS, progressPhase, SHOW_AFTER_MS } from './topProgress.js';

test('pending work is counted; each end counts once', () => {
  const activity = createActivity();
  const seen = [];
  activity.subscribe((count) => seen.push(count));
  const endA = activity.begin();
  const endB = activity.begin();
  endA();
  endA();
  assert.equal(activity.pending(), 1);
  endB();
  assert.equal(activity.pending(), 0);
  assert.deepEqual(seen, [1, 2, 1, 0]);
});

test('track() counts a promise until it settles, resolved or rejected', async () => {
  const activity = createActivity();
  const ok = activity.track(Promise.resolve('page'));
  const bad = activity.track(Promise.reject(new Error('chunk failed')));
  assert.equal(activity.pending(), 2);
  assert.equal(await ok, 'page');
  await assert.rejects(bad);
  await Promise.resolve();
  assert.equal(activity.pending(), 0);
});

test('unsubscribe stops the updates', () => {
  const activity = createActivity();
  const seen = [];
  const stop = activity.subscribe((count) => seen.push(count));
  stop();
  activity.begin();
  assert.deepEqual(seen, []);
});

test('data GETs move the bar; writes and background polls do not', () => {
  assert.equal(showsProgress('get', '/api/projects'), true);
  assert.equal(showsProgress('GET', '/api/projects/4/balancing'), true);
  assert.equal(showsProgress('post', '/api/projects/4/expenses'), false);
  assert.equal(showsProgress('get', '/api/notifications/unread-count'), false);
  assert.equal(showsProgress('get', '/api/notifications'), false);
  assert.equal(showsProgress('get', '/api/projects/4/leader-badges'), false);
  assert.equal(showsProgress('get', '/api/projects/4/assistant-badges'), false);
  assert.equal(showsProgress('get', '/api/program/registrations/count'), false);
  assert.equal(showsProgress('get', '/sanctum/csrf-cookie'), false);
});

test('the bar waits before showing, runs while work is pending, then fills and fades', () => {
  assert.ok(SHOW_AFTER_MS > 0 && SHOW_AFTER_MS <= 300);
  assert.ok(DONE_FOR_MS > 0);
  assert.equal(progressPhase({ pending: 1, visible: false }), 'wait');
  assert.equal(progressPhase({ pending: 2, visible: true }), 'running');
  assert.equal(progressPhase({ pending: 0, visible: true }), 'done');
  // Work that ended before the delay: nothing is shown.
  assert.equal(progressPhase({ pending: 0, visible: false }), 'idle');
});
