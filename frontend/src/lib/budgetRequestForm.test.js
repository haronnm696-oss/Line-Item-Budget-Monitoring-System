import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  LIQUIDATION_RELEASE_REQUIRED, NOTHING_RELEASED_TEXT, NO_RELEASES_TEXT, documentsAfter, fundReleaseOptions, initialForm, liquidationAmountError,
  liquidationAmountHint, liquidationNeedsRelease, liquidationReleaseOptions, liquidationTakenText, pendingTrancheIds,
  releaseBlockText, releaseBlocksSend, releaseField, requestFields, statusLabel,
} from './budgetRequestForm.js';

test('fund release: only the next unreleased release can be chosen; later ones say after which', () => {
  const unreleased = [
    { id: 7, name: 'Release 2', is_released: false },
    { id: 9, name: 'Release 3', is_released: false },
    { id: 4, name: 'Release 4', is_released: false },
  ];
  const options = fundReleaseOptions(unreleased);
  assert.deepEqual(options.map((o) => o.isNext), [true, false, false]);
  assert.deepEqual(options.map((o) => o.afterText), ['', ' (after Release 2)', ' (after Release 2)']);
  assert.deepEqual(fundReleaseOptions([]), []);
  assert.deepEqual(fundReleaseOptions(undefined), []);

  // The dialog disables every release that is not next.
  const dialog = readFileSync(new URL('../components/leader/BudgetRequestDialog.jsx', import.meta.url), 'utf8');
  assert.match(dialog, /fundReleaseOptions\(unreleased\)/);
  assert.match(dialog, /disabled=\{!t\.isNext/);
});

test('statuses read Returned / Withdrawn; a legacy rejected row reads Returned', () => {
  assert.equal(statusLabel('returned'), 'Returned');
  assert.equal(statusLabel('withdrawn'), 'Withdrawn');
  assert.equal(statusLabel('rejected'), 'Returned');
  assert.equal(statusLabel('pending'), 'Pending');
});

test('edit and resubmit starts from the returned request', () => {
  const form = initialForm({ type: 'fund_release', project_tranche_id: 4, amount: 250000, title: 'Release 2', justification: 'Fieldwork.' });
  assert.deepEqual(form, { type: 'fund_release', trancheId: '4', fromId: '', toId: '', fundingSource: 'funder', amount: '250,000.00', title: '', justification: 'Fieldwork.' });

  const realign = initialForm({ type: 'realignment', from_lib_category_id: 1, to_lib_category_id: 2, amount: 1000, justification: null });
  assert.equal(realign.fromId, '1');
  assert.equal(realign.fundingSource, 'funder');
  assert.equal(initialForm({ type: 'realignment', funding_source: 'implementing_agency' }).fundingSource, 'implementing_agency');
  assert.equal(realign.toId, '2');
  assert.equal(realign.justification, ''); // legacy rows may have none

  assert.equal(initialForm({ type: 'liquidation', title: 'October receipts', amount: 900 }).title, 'October receipts');
});

test('a new request starts from ?new= and ?tranche=', () => {
  assert.deepEqual(initialForm(null, { type: 'fund_release', trancheId: 7 }), {
    type: 'fund_release', trancheId: '7', fromId: '', toId: '', fundingSource: 'funder', amount: '', title: '', justification: '',
  });
});

test('request body per type', () => {
  const base = { trancheId: '4', fromId: '1', toId: '2', amount: '1000', title: ' Oct ', justification: ' Why ' };
  assert.deepEqual(requestFields({ ...base, type: 'fund_release' }), { justification: 'Why', project_tranche_id: 4, document_type: 'other' });
  assert.deepEqual(requestFields({ ...base, type: 'realignment' }), {
    justification: 'Why', from_lib_category_id: 1, to_lib_category_id: 2, amount: 1000, funding_source: 'funder', document_type: 'other',
  });
  assert.deepEqual(requestFields({ ...base, type: 'liquidation' }), {
    justification: 'Why', amount: 1000, title: 'Oct', project_tranche_id: '4', document_type: 'receipt',
  });
});

test('the request being edited does not block its own tranche', () => {
  const rows = [
    { id: 1, type: 'fund_release', status: 'pending', project_tranche_id: 4 },
    { id: 2, type: 'fund_release', status: 'returned', project_tranche_id: 5 },
    { id: 3, type: 'fund_release', status: 'withdrawn', project_tranche_id: 6 },
  ];
  assert.deepEqual([...pendingTrancheIds(rows)], ['4']);
  assert.deepEqual([...pendingTrancheIds(rows, 1)], []);
});

test('documents left after removals and new files', () => {
  const docs = [{ id: 1 }, { id: 2 }];
  assert.equal(documentsAfter(docs, [1, 2], []), 0);
  assert.equal(documentsAfter(docs, [1], [{}]), 2);
  assert.equal(documentsAfter(null, [], [{}]), 1);
});

test('a liquidation waits until something is released, then always names its release (as on the server)', () => {
  const field = (items) => releaseField(items);
  assert.equal(NOTHING_RELEASED_TEXT, 'Nothing has been released yet, so there is nothing to liquidate.');
  assert.equal(LIQUIDATION_RELEASE_REQUIRED, 'Choose the release this liquidation is for.');

  // Nothing scheduled, or scheduled but not released: blocked with the server's message.
  for (const items of [[], [{ id: 1, is_released: false }]]) {
    assert.equal(liquidationNeedsRelease(field(items)), true);
    assert.equal(releaseBlocksSend('liquidation', field(items)), true);
    assert.equal(releaseBlockText('liquidation', field(items)), NOTHING_RELEASED_TEXT);
  }
  // A fund release with scheduled releases is not blocked; a realignment never is.
  assert.equal(releaseBlockText('fund_release', field([{ id: 1, is_released: false }])), null);
  assert.equal(releaseBlockText('fund_release', field([])), NO_RELEASES_TEXT);
  assert.equal(releaseBlockText('realignment', field([])), null);

  // Something released: sendable.
  const some = field([{ id: 1, is_released: true }, { id: 2, is_released: false }]);
  assert.equal(liquidationNeedsRelease(some), false);
  assert.equal(releaseBlockText('liquidation', some), null);

  // Loading or failed lists never block (they show their own message).
  assert.equal(releaseBlocksSend('liquidation', releaseField([], { loading: true })), false);
  assert.equal(releaseBlocksSend('liquidation', releaseField([], { failed: true })), false);

  const dialog = readFileSync(new URL('../components/leader/BudgetRequestDialog.jsx', import.meta.url), 'utf8');
  assert.match(dialog, /if \(!trancheId\) next\.project_tranche_id = LIQUIDATION_RELEASE_REQUIRED;/);
  assert.match(dialog, /<FormLabel htmlFor="ld-liq-tranche" required>Release<\/FormLabel>/);
});

test('liquidation releases: released ones only, taken ones disabled, its own release stays open on a resubmit', () => {
  const items = [
    { id: 1, name: 'Release 1', amount: 250000, is_released: true, liquidation_status: 'approved' },
    { id: 2, name: 'Release 2', amount: 100000, is_released: true, liquidation_status: 'pending' },
    { id: 3, name: 'Release 3', amount: 50000, is_released: true, liquidation_status: null },
    { id: 4, name: 'Release 4', amount: 75000, is_released: false, liquidation_status: null },
    { id: 5, name: 'Release 5', amount: 10000, is_released: true },
  ];
  const options = liquidationReleaseOptions(items);
  assert.deepEqual(options.map((o) => [o.id, o.disabled, o.suffix]), [
    [1, true, ' (liquidated)'],
    [2, true, ' (liquidation pending)'],
    [3, false, ''],
    [5, false, ''],
  ]);

  // Editing the returned liquidation of Release 2 (id as number or string).
  for (const own of [2, '2']) {
    const edit = liquidationReleaseOptions(items, own);
    assert.deepEqual(edit.find((o) => o.id === 2), { ...items[1], disabled: false, suffix: '' });
    assert.equal(edit.find((o) => o.id === 1).disabled, true, 'other releases stay disabled');
  }
  assert.equal(liquidationReleaseOptions(items, '').find((o) => o.id === 2).disabled, true);

  assert.deepEqual(liquidationReleaseOptions(undefined), []);
  assert.equal(liquidationTakenText(items[0]), 'Release 1 already has a pending or approved liquidation.');
});

test('liquidation amount: the chosen release is the hint and the limit (server wording)', () => {
  const release = { id: 1, name: 'Release 1', amount: 250000 };
  assert.equal(liquidationAmountHint(release), 'Release 1: ₱250,000.00');
  assert.equal(liquidationAmountHint(null), '');

  assert.equal(liquidationAmountError('250,000.00', release), null);
  assert.equal(liquidationAmountError('₱250,000.01', release), 'The liquidation amount cannot be more than Release 1 (₱250,000.00).');
  assert.equal(liquidationAmountError('300000', { ...release, amount: '250000.50' }), 'The liquidation amount cannot be more than Release 1 (₱250,000.50).');
  // Blank or invalid amounts and no release chosen are left to the other checks.
  assert.equal(liquidationAmountError('', release), null);
  assert.equal(liquidationAmountError('abc', release), null);
  assert.equal(liquidationAmountError('999999', null), null);
});

test('release field: no releases scheduled asks for the Program Leader and blocks fund release and liquidation', () => {
  const field = releaseField([]);
  assert.equal(field.state, 'none');
  assert.equal(field.placeholder, NO_RELEASES_TEXT);
  assert.equal(field.placeholder, 'No releases scheduled yet. Ask the Program Leader to add them.');
  assert.equal(releaseBlocksSend('fund_release', field), true);
  assert.equal(releaseBlocksSend('liquidation', field), true);
  assert.equal(releaseBlocksSend('realignment', field), false);
  // A missing list (payload not loaded) is "none" too, never "All released".
  assert.equal(releaseField(undefined).state, 'none');
});

test('release field: some planned releases offer the unreleased ones', () => {
  const field = releaseField([
    { id: 1, name: 'Release 1', is_released: true },
    { id: 2, name: 'Release 2', is_released: false },
  ]);
  assert.equal(field.state, 'some');
  assert.equal(field.placeholder, 'Choose a release');
  assert.deepEqual(field.unreleased.map((t) => t.id), [2]);
  assert.equal(field.releases.length, 2);
  assert.equal(releaseBlocksSend('fund_release', field), false);
  assert.equal(releaseBlocksSend('liquidation', field), false);
});

test('release field: "All released" only when releases exist and every one is released', () => {
  const field = releaseField([
    { id: 1, is_released: true },
    { id: 2, is_released: true },
  ]);
  assert.equal(field.state, 'all-released');
  assert.equal(field.placeholder, 'All released');
  assert.equal(field.unreleased.length, 0);
  assert.equal(releaseBlocksSend('fund_release', field), false);
  assert.equal(releaseBlocksSend('liquidation', field), false);
});

test('release field: loading and failed lists say so, never "All released" or "none"', () => {
  assert.equal(releaseField([], { loading: true }).placeholder, 'Loading…');
  const failed = releaseField([], { failed: true });
  assert.equal(failed.state, 'error');
  assert.equal(releaseBlocksSend('fund_release', failed), false);
});
