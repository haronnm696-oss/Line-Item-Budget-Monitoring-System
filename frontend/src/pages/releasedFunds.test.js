import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
const expenseDialog = source('../components/leader/RecordExpenseDialog.jsx');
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

test('the released line reads the releases from the balancing endpoint', () => {
  assert.match(hook, /useApiData\(projectId \? ENDPOINTS\.balancing\(projectId\) : null\)/);
  assert.match(hook, /state\.data\?\.releases/);
  assert.match(hook, /recordBlocked: recordBlocked\(releases, lineItems\)/);
  assert.match(component, /if \(!releases\) return null;\s*\n\s*return <p className="program-muted released-line">\{releasedLineText\(releases\)\}<\/p>;/);
  assert.match(component, /<p className="program-help no-release-hint">\{NO_RELEASE_HINT\}<\/p>/);
});

test('every overview and spending page shows the released line', () => {
  for (const [name, page] of Object.entries(pages)) {
    assert.match(page, /<ReleasedLine releases=\{funds\.releases\} \/>/, name);
    assert.match(page, /const funds = useReleases\(/, name);
  }
});

test('Record expense follows recordBlocked (counterpart line items keep it enabled)', () => {
  const all = pages.raExpenses.match(/>Record expense<\/button>/g) ?? [];
  const blocked = pages.raExpenses.match(/disabled=\{funds\.recordBlocked\} onClick=\{\(\) => \{ actions\.setFeedback\(null\); setRecording\(true\); \}\}>Record expense<\/button>\s*<NoReleaseHint show=\{funds\.recordBlocked\} \/>/g) ?? [];
  assert.equal(all.length, 1); // header only
  assert.equal(blocked.length, 1);
  assert.doesNotMatch(pages.raExpenses, /funds\.blocked/);
});

test('Record transaction follows recordBlocked (counterpart line items keep it enabled)', () => {
  const all = pages.plTransactions.match(/>\s*Record transaction\s*<\/button>/g) ?? [];
  const blocked = pages.plTransactions.match(/disabled=\{funds\.recordBlocked\} onClick=\{\(\) => \{ setFeedback\(null\); setRecording\(true\); \}\}>\s*Record transaction\s*<\/button>\s*<NoReleaseHint show=\{funds\.recordBlocked\} \/>/g) ?? [];
  assert.equal(all.length, 1); // header only
  assert.equal(blocked.length, 1);
  assert.match(pages.plTransactions, /useReleases\(isLeader \? picker\.projectId : null\)/);
  assert.doesNotMatch(pages.plTransactions, /funds\.blocked/);
});

test('before a release the expense dialog lists only counterpart line items and preselects the counterpart', () => {
  assert.match(expenseDialog, /const counterpartOnly = noFundsReleased\(balancing\.data\?\.releases\);/);
  assert.match(expenseDialog, /const lineItems = counterpartOnly \? counterpartLineItems\(allLineItems\) : expenseLineItems\(allLineItems\);/);
  assert.match(expenseDialog, /if \(counterpartOnly && !counterpartPicked\) \{\s*setCounterpartPicked\(true\);\s*next = \{ \.\.\.next, funding_source: COUNTERPART \};/);
  // An info note above the first field.
  const note = '<div className="program-banner info counterpart-only-hint" role="note"><span aria-hidden="true">ⓘ</span> {counterpartOnlyHint(labels)}</div>';
  assert.ok(expenseDialog.includes(note));
  assert.ok(expenseDialog.indexOf(note) < expenseDialog.indexOf('className="program-form-grid"'), 'above the first field');
  // The funder choice is off until a release.
  assert.match(expenseDialog, /disabled=\{locked \|\| alreadyLinked \|\| Boolean\(linkedRequest\) \|\| \(counterpartOnly && value === FUNDER\)\}/);
});

test('the side panel holds back a funder draft with the same hint', () => {
  assert.match(panel, /const funds = useReleases\(target \? projectId : null\);/);
  assert.match(panel, /const submitHeld = item \? submitBlockReason\(item, funds\.releases\) : null;/);
  assert.match(panel, /disabled=\{busy \|\| Boolean\(submitHeld\)\} onClick=\{\(\) => actions\.submit\(item\)\}>[\s\S]*?<\/button>\s*\{submitHeld && <p className="program-help no-release-hint">\{submitHeld\}<\/p>\}/);
  // The hook comes before the early return (rules of hooks).
  assert.ok(panel.indexOf('useReleases(') < panel.indexOf('if (!target) return null;'));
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
