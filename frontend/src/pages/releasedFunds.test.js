import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

import {
  NO_RELEASE_HINT, chargedToFunder, counterpartLineItems, counterpartOnlyHint, noFundsReleased, recordBlocked, releasedLineText, submitBlockReason,
} from '../lib/releaseRules.js';

// The rules run here; no JSX renderer is set up for node:test, so the pages
// are checked through their sources (as libApproval.test.js does).
const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

const hook = source('../lib/releasedFunds.js');
const component = source('../components/ReleasedFunds.jsx');
const pages = {
  raOverview: source('./dashboards/ResearchAssistantDashboard.jsx'),
  raExpenses: source('./assistant/AssistantExpenses.jsx'),
  raPayroll: source('./assistant/AssistantPayroll.jsx'),
  raPurchaseRequests: source('./assistant/PurchaseRequests.jsx'),
  plOverview: source('./dashboards/ProjectLeaderDashboard.jsx'),
  plTransactions: source('./leader/Transactions.jsx'),
  financeOverview: source('./dashboards/FinanceDashboard.jsx'),
};
const prDialog = source('../components/assistant/PurchaseRequestDialog.jsx');
const panel = source('../components/assistant/AssistantRecordPanel.jsx');

const NONE = { released: 0, spent_pending: 0, left: 0, has_release: false };
const SOME = { released: 10000, spent_pending: 4000, left: 6000, has_release: true };
const LABELS = { funder: 'DOST', implementing_agency: 'MSU' };
const funderOnly = { id: 1, name: 'Supplies', has_counterpart: false };
const shared = { id: 2, name: 'Travel', has_counterpart: true };
const honoraria = { id: 3, name: 'Honoraria', has_counterpart: true, honoraria: true };

// ------------------------------------------------------------ rules

test('the released line text and the "nothing released" rule', () => {
  assert.equal(
    releasedLineText({ released: 250000, spent_pending: 1234.5, left: 248765.5 }),
    'From the funder: released ₱250,000.00 · spent and pending ₱1,234.50 · left to spend ₱248,765.50',
  );
  // Loading or an error never blocks.
  assert.equal(noFundsReleased(null), false);
  assert.equal(noFundsReleased(NONE), true);
  assert.equal(noFundsReleased(SOME), false);
});

test('before a release, recording stays possible only when a line item has a counterpart', () => {
  assert.equal(recordBlocked(NONE, [funderOnly]), true);
  assert.equal(recordBlocked(NONE, [funderOnly, shared]), false);
  // A counterpart on an honoraria line does not count: honoraria are paid through Payroll.
  assert.equal(recordBlocked(NONE, [funderOnly, honoraria]), true);
  assert.equal(recordBlocked(NONE, []), true);
  // Released, or not loaded yet: never blocked.
  assert.equal(recordBlocked(SOME, [funderOnly]), false);
  assert.equal(recordBlocked(null, [funderOnly]), false);
  // Counterpart line items are those with a counterpart above 0 (from the amounts too).
  assert.deepEqual(counterpartLineItems([funderOnly, shared, honoraria, { id: 4, implementing_agency_amount: '0' }, { id: 5, implementing_agency_amount: '1500' }]).map((i) => i.id), [2, 5]);
  assert.equal(counterpartOnlyHint(LABELS), 'Only MSU counterpart can be spent until the first fund release.');
});

test('a funder draft cannot be submitted before a release or over what is left; a counterpart draft can', () => {
  const expense = (source, amount = 1000, extra = {}) => ({ type: 'expense', amount, edit: { funding_source: source, amount, ...extra } });
  // Nothing released.
  assert.equal(submitBlockReason(expense('funder'), NONE), NO_RELEASE_HINT);
  assert.equal(submitBlockReason({ type: 'payroll', amount: 8800 }, NONE), NO_RELEASE_HINT);
  assert.equal(submitBlockReason({ type: 'purchase_request', amount: 3500, edit: { funding_source: 'funder' } }, NONE), NO_RELEASE_HINT);
  assert.equal(submitBlockReason(expense('implementing_agency'), NONE), null);
  assert.equal(submitBlockReason({ type: 'purchase_request', amount: 3500, edit: { funding_source: 'implementing_agency' } }, NONE), null);
  // Released: up to what is left (6,000), the server's words above it.
  assert.equal(submitBlockReason(expense('funder', 6000), SOME), null);
  assert.equal(
    submitBlockReason(expense('funder', 6000.01), SOME),
    'This would bring spending to ₱10,000.01, more than the ₱10,000.00 released so far. Ask the Project Leader to request the next release.',
  );
  assert.equal(submitBlockReason({ type: 'payroll', amount: 8800 }, SOME)?.startsWith('This would bring spending to ₱12,800.00'), true);
  assert.equal(submitBlockReason(expense('implementing_agency', 50000), SOME), null);
  // A draft linked to a purchase request already counts as pending.
  assert.equal(submitBlockReason(expense('funder', 9000, { purchase_request_id: 7 }), SOME), null);
  assert.equal(submitBlockReason(expense('funder', 9000, { purchase_request_id: 7 }), NONE), NO_RELEASE_HINT);
  // Not loaded yet: the server decides.
  assert.equal(submitBlockReason(expense('funder'), null), null);
  assert.equal(chargedToFunder({ type: 'expense', edit: {} }), true);
});

// ------------------------------------------------------------ pages

test('the releases come from the balancing endpoint; the header summary bar shows them (no separate released line)', () => {
  assert.match(hook, /useApiData\(projectId \? ENDPOINTS\.balancing\(projectId\) : null\)/);
  assert.match(hook, /state\.data\?\.releases/);
  assert.match(hook, /recordBlocked: recordBlocked\(releases, lineItems\)/);
  assert.doesNotMatch(component, /ReleasedLine|released-line/);
  assert.match(component, /<p className="program-help no-release-hint">\{NO_RELEASE_HINT\}<\/p>/);
  // The project header loads them itself unless the page passes its own (or shows no summary bar).
  const header = source('../components/ProjectHeader.jsx');
  assert.match(header, /const own = useReleases\(summary && releases === undefined \? project\?\.id \?\? null : null\);/);
  assert.match(header, /releaseCards\(releases, funder\)/);
});

test('every spending page shows the releases in the project header; the Overviews in a KPI card', () => {
  for (const [name, page] of Object.entries(pages)) {
    assert.doesNotMatch(page, /<ReleasedLine/, name);
    if (name === 'plTransactions') {
      // Every role's Transactions: the header loads the releases.
      assert.match(page, /<ProjectHeader project=\{picker\.project\} page=\{transactionsTitle\(roleCode\)\} \/>/, name);
      continue;
    }
    if (name.endsWith('Overview')) {
      // No summary bar: the same numbers as the KPI card would show twice.
      assert.match(page, /<ProjectHeader project=\{picker\.project\} page="Overview"[^>]*summary=\{false\}/, name);
      // (The Project Leader's goes through its Kpis component: releases={funds.releases}.)
      assert.match(page, /<ReleasesKpi releases=\{funds\.releases\}|releases=\{funds\.releases\} \/>[\s\S]*<ReleasesKpi releases=\{releases\}/, name);
      assert.match(page, /const funds = useReleases\(/, name);
      continue;
    }
    assert.match(page, /<ProjectHeader project=\{picker\.project\} page="[^"]+" releases=\{funds\.releases\}/, name);
    assert.match(page, /const funds = useReleases\(/, name);
  }
});

test('expenses are no longer recorded by hand: no Record expense, Record transaction or expense dialog', () => {
  assert.doesNotMatch(pages.raExpenses, />Record expense<|RecordExpenseDialog|NoReleaseHint/);
  assert.doesNotMatch(pages.plTransactions, /Record transaction|RecordExpenseDialog|NoReleaseHint/);
  assert.equal(existsSync(new URL('../components/leader/RecordExpenseDialog.jsx', import.meta.url)), false);
});

test('the side panel has no Submit: an older expense waiting for its check gets "Enter check"', () => {
  assert.doesNotMatch(panel, /actions\.submit\(|submitBlockReason|submitHeld/);
  assert.match(panel, /item\.can_enter_check/);
  assert.match(panel, /actions\.enterExpenseCheck\(item\)/);
});

test('Prepare payroll stays disabled with the hint while nothing is released', () => {
  assert.match(pages.raPayroll, /disabled=\{busy !== null \|\| funds\.blocked\} onClick=\{prepare\}>\s*\{busy === 'prepare' \? 'Preparing…' : `Prepare[\s\S]*?<\/button>\s*<NoReleaseHint show=\{funds\.blocked\} \/>/);
  assert.doesNotMatch(pages.raPayroll, /disabled=\{busy !== null\} onClick=\{prepare\}/);
});

test('a purchase request can be saved before a release; the hint says routing waits for one', () => {
  assert.match(prDialog, /const noRelease = noFundsReleased\(balancing\.data\?\.releases\);/);
  // Nothing is submitted any more: saving (draft or ready for routing) never waits for a release.
  assert.match(prDialog, /<button type="submit" className="program-btn primary" disabled=\{busy \|\| preparing \|\| \(editing && documents === null\)\}>/);
  assert.match(prDialog, /<NoReleaseHint show=\{noRelease\} \/>/);
  assert.match(prDialog, /onClick=\{\(\) => run\(false\)\} disabled=\{busy \|\| preparing \|\| \(editing && documents === null\)\}>/);
  assert.doesNotMatch(prDialog, /purchaseRequestStep\(step\.id, 'submit'\)/);
  // Starting routing is refused by the server before the first release.
  assert.doesNotMatch(pages.raPurchaseRequests, /funds\.blocked/);
});
