import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { counterpartPreview, moreDetailsFilled, visibleErrors } from './projectForm.js';

// No JSX renderer is set up for node:test: the dialog's layout is checked as source.
const setup = readFileSync(new URL('../components/program/ProjectSetup.jsx', import.meta.url), 'utf8');
const dialog = setup.slice(setup.indexOf('export function ProjectFormDialog'), setup.indexOf('// ------------------------------------------------------------------ line items'));

test('MSU counterpart = Total − Grant, hidden unless both are valid amounts', () => {
  assert.deepEqual(counterpartPreview('3,178,376.00', '2,000,000.00'), { over: false, amount: 1178376 });
  assert.deepEqual(counterpartPreview('₱ 1,000', '1000'), { over: false, amount: 0 });
  assert.deepEqual(counterpartPreview('100.10', '0.05'), { over: false, amount: 100.05 });
  for (const [total, grant] of [['', '1000'], ['1000', ''], ['abc', '10'], ['1000', '1,00'], ['0', '0'], ['-5', '1'], ['1000', '1.234']]) {
    assert.equal(counterpartPreview(total, grant), null, `${total} / ${grant}`);
  }
});

test('a grant above the total budget is flagged, with no counterpart amount', () => {
  assert.deepEqual(counterpartPreview('1,000.00', '1,500.00'), { over: true, amount: null });
});

test('More details opens when a field inside has a value or an error', () => {
  const keys = ['funder_reference', 'moa_number'];
  assert.equal(moreDetailsFilled({ funder_reference: '', moa_number: '  ' }, {}, keys), false);
  assert.equal(moreDetailsFilled({ funder_reference: 'CHED-01', moa_number: '' }, {}, keys), true);
  assert.equal(moreDetailsFilled({ funder_reference: '', moa_number: '' }, { moa_number: 'Use 100 characters or fewer.' }, keys), true);
  // A filled field outside More details does not open it.
  assert.equal(moreDetailsFilled({ title: 'Rice study', funder_reference: '' }, { title: 'x' }, keys), false);
});

test('no field errors before the first submit; live ones after; server errors until edited', () => {
  const local = { title: 'Enter the project title.' };
  assert.deepEqual(visibleErrors({ submitted: false, local }), {});
  assert.deepEqual(visibleErrors({ submitted: true, local }), local);
  assert.deepEqual(visibleErrors({ submitted: true, local: {} }), {});
  const server = { code: 'The code has already been taken.' };
  assert.deepEqual(visibleErrors({ submitted: true, local: {}, server }), server);
  assert.deepEqual(visibleErrors({ submitted: true, local: {}, server, edited: { code: true } }), {});
});

test('the dialog only shows field errors after the first submit', () => {
  assert.match(dialog, /const \[submitted, setSubmitted\] = useState\(false\);/);
  assert.match(dialog, /visibleErrors\(\{ submitted, local: submitted \? validate\(\) : \{\}, server: serverErrors, edited \}\)/);
  assert.match(dialog, /setSubmitted\(true\);\s*if \(Object\.keys\(validate\(\)\)\.length\) return;/);
});

test('header: only the title and the ✕, no subtitle', () => {
  assert.match(dialog, /<Dialog title=\{creating \? 'New project' : 'Edit project details'\} labelId="ps-project-title" busy=\{busy\} onClose=\{onClose\}>/);
  const head = dialog.slice(dialog.indexOf('<Dialog title='), dialog.indexOf('<section'));
  assert.doesNotMatch(head, /<p\b|program-sub|subtitle/);
  const frame = setup.slice(setup.indexOf('export function Dialog'), setup.indexOf('/** Label + control'));
  assert.match(frame, /<div className="program-modal-head">\s*<div className="program-modal-title" id=\{labelId\}>\{title\}<\/div>\s*<button[^>]*aria-label="Close"[^>]*>×<\/button>\s*<\/div>/);
});

test('sections in order: 1 Project, 2 Funding, 3 Schedule, then More details', () => {
  const at = (needle) => {
    const index = dialog.indexOf(needle);
    assert.notEqual(index, -1, needle);
    return index;
  };
  const order = [
    at('<SectionHead id="ps-sec-project" step={1}>Project</SectionHead>'),
    at("text('title', 'Project title'"),
    at("text('code', 'Project code'"),
    at('id="ps-project_leader_id"'),
    at('<SectionHead id="ps-sec-funding" step={2}>Funding</SectionHead>'),
    at('id="ps-funding_agency_id"'),
    at("text('total_approved_budget'"),
    at("text('funding_agency_amount'"),
    at('MSU counterpart'),
    at('<SectionHead id="ps-sec-schedule" step={3}>Schedule</SectionHead>'),
    at("text('start_date'"),
    at("text('end_date'"),
    at('<section className="ps-more">'),
    at("text('funder_reference'"),
    at("text('moa_number'"),
    at("text('moa_date'"),
    at("text('rd_committee_approved_date'"),
    at("text('fund_source'"),
    at('Printed on Form B'),
  ];
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.match(dialog, /<Field id="ps-funding_agency_id" label="Funder" required full /);
  assert.match(dialog, /Grant is more than the total budget/);
});

test('More details: closed by default, opens when filled, with the optional summary', () => {
  assert.match(dialog, /const \[moreOpen, setMoreOpen\] = useState\(\(\) => moreDetailsFilled\(form, \{\}, moreKeys\)\);/);
  assert.match(dialog, /const moreShown = moreOpen \|\| moreDetailsFilled\(form, errors, moreKeys\);/);
  assert.match(dialog, /aria-expanded=\{moreShown\}/);
  assert.match(dialog, /\{moreShown && \(/);
  assert.match(dialog, /Funder reference, MOA number and date, R&amp;D committee date, fund source — optional/);
});

test('shorter hints: no amount examples; code example kept; leader hint only when someone is greyed', () => {
  assert.doesNotMatch(dialog, /For example 3,178,376\.00/);
  assert.doesNotMatch(dialog, /For example 2,000,000\.00/);
  assert.match(dialog, /hint: 'For example RP-2026-010'/);
  assert.match(dialog, /hint=\{someLeaderGreyed \? 'A Project Leader leads one active project at a time; people who already lead one are greyed\.' : undefined\}/);
  assert.match(dialog, /hint: duration \? `Duration: \$\{duration\}` : 'After the start date\.'/);
});
