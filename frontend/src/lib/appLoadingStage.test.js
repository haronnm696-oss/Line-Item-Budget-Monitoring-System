import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import {
  loadingStage,
  scheduleLoadingStages,
  scheduleColdStartHint,
  WAKING_AFTER_MS,
  SLOW_AFTER_MS,
} from './appLoadingStage.js';

test('loadingStage moves brand -> waking at 3 s -> slow at 90 s', () => {
  assert.equal(WAKING_AFTER_MS, 3000);
  assert.equal(SLOW_AFTER_MS, 90000);
  assert.equal(loadingStage(0), 'brand');
  assert.equal(loadingStage(2999), 'brand');
  assert.equal(loadingStage(3000), 'waking');
  assert.equal(loadingStage(89999), 'waking');
  assert.equal(loadingStage(90000), 'slow');
  assert.equal(loadingStage(600000), 'slow');
});

test('loadingStage stays on brand for lazy-route fallbacks', () => {
  assert.equal(loadingStage(5000, { serverStages: false }), 'brand');
  assert.equal(loadingStage(120000, { serverStages: false }), 'brand');
});

test('scheduleLoadingStages fires each stage on time (fake timers)', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const seen = [];
    scheduleLoadingStages((s) => seen.push(s));
    mock.timers.tick(2999);
    assert.deepEqual(seen, []);
    mock.timers.tick(1);
    assert.deepEqual(seen, ['waking']);
    mock.timers.tick(86999);
    assert.deepEqual(seen, ['waking']);
    mock.timers.tick(1);
    assert.deepEqual(seen, ['waking', 'slow']);
  } finally {
    mock.timers.reset();
  }
});

test('scheduleLoadingStages cancel stops later stages; no timers without server stages', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const seen = [];
    const cancel = scheduleLoadingStages((s) => seen.push(s));
    mock.timers.tick(3000);
    cancel();
    mock.timers.tick(100000);
    assert.deepEqual(seen, ['waking']);

    const none = [];
    scheduleLoadingStages((s) => none.push(s), { serverStages: false })();
    mock.timers.tick(100000);
    assert.deepEqual(none, []);
  } finally {
    mock.timers.reset();
  }
});

test('scheduleColdStartHint shows once at 3 s and ignores the 90 s stage', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let shown = 0;
    scheduleColdStartHint(() => { shown += 1; });
    mock.timers.tick(2999);
    assert.equal(shown, 0);
    mock.timers.tick(1);
    assert.equal(shown, 1);
    mock.timers.tick(200000);
    assert.equal(shown, 1);
  } finally {
    mock.timers.reset();
  }
});

test('scheduleColdStartHint never shows when the request finishes first', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let shown = 0;
    const cancel = scheduleColdStartHint(() => { shown += 1; });
    mock.timers.tick(1500);
    cancel();
    mock.timers.tick(200000);
    assert.equal(shown, 0);
  } finally {
    mock.timers.reset();
  }
});
