import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CODE_CHECK_DELAY_MS, codeCheckMessage, codeKey, counterpartPreview, moreDetailsFilled, projectSubtitle, visibleErrors } from './projectForm.js';
import { ENDPOINTS } from '../api/endpoints.js';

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

test('code-check answer: a taken code shows the project, a free one shows nothing', () => {
  const message = 'RP-2026-101 is already used by "Seaweed Value Chain". Use a different code.';
  assert.equal(codeCheckMessage({ available: false, project: { code: 'RP-2026-101', title: 'Seaweed Value Chain' } }), message);
  assert.equal(codeCheckMessage({ available: false, project: { code: ' RP-2026-101 ', title: 'Seaweed Value Chain' } }), message);
  for (const result of [{ available: true, project: null }, null, undefined, {}, { available: false, project: null }, { available: 'no' }]) {
    assert.equal(codeCheckMessage(result), null, JSON.stringify(result));
  }
});

test('the code is compared trimmed and in lower case, and sent encoded', () => {
  for (const code of ['RP-2026-101', 'rp-2026-101', 'rp-2026-101 ', '  Rp-2026-101']) {
    assert.equal(codeKey(code), 'rp-2026-101', JSON.stringify(code));
  }
  assert.equal(codeKey('   '), '');
  assert.equal(codeKey(null), '');
  assert.equal(ENDPOINTS.programProjectCodeCheck('rp 26&x'), '/api/program/projects/code-check?code=rp%2026%26x');
  assert.equal(CODE_CHECK_DELAY_MS, 300);
});

test('Project code: no autocomplete list, debounced check of every project, Create project stays clickable', () => {
  assert.match(dialog, /text\('code', 'Project code', 'text', \{[^}]*autoComplete: 'off'[^}]*error: codeError/);
  assert.match(dialog, /autoComplete=\{extra\.autoComplete\}/);
  // Debounced call to the server (every project), not the page's filtered list.
  assert.match(dialog, /if \(!creating \|\| !typedKey\) return undefined;/);
  assert.match(dialog, /apiGet\(ENDPOINTS\.programProjectCodeCheck\(typedKey\)\)[\s\S]*?\}, CODE_CHECK_DELAY_MS\);/);
  assert.match(dialog, /return \(\) => \{ alive = false; window\.clearTimeout\(timer\); \};/);
  assert.doesNotMatch(setup, /existingProjects/);
  // A failed check shows nothing; an answer for an older code never shows.
  assert.match(dialog, /\.catch\(\(\) => \{ if \(alive\) setCodeCheck\(\{ key: typedKey, message: null \}\); \}\)/);
  assert.match(dialog, /const duplicateCode = creating && codeCheck\.key === typedKey \? codeCheck\.message : null;/);
  // The warning is not part of validate(), so it never stops the submit.
  const validate = dialog.slice(dialog.indexOf('function validate()'), dialog.indexOf('function submit('));
  assert.doesNotMatch(validate, /codeCheck|duplicateCode|codeError/);
  assert.match(dialog, /<button type="submit" className="program-btn primary" disabled=\{busy\}>/);
  const page = readFileSync(new URL('../pages/program/ProgramProjects.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(page, /existingProjects/);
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

test('header: the title and the ✕; Edit adds "{code} · {title}" as one grey line, New project has none', () => {
  assert.match(dialog, /<Dialog title=\{creating \? 'New project' : 'Edit project details'\} subtitle=\{projectLine\} labelId="ps-project-title" busy=\{busy\} onClose=\{onClose\}>/);
  assert.match(dialog, /const projectLine = creating \? null : projectSubtitle\(project\);/);
  const head = dialog.slice(dialog.indexOf('<Dialog title='), dialog.indexOf('<section'));
  assert.doesNotMatch(head, /<p\b/);
  const frame = setup.slice(setup.indexOf('export function Dialog'), setup.indexOf('/** Label + control'));
  // No subtitle: the header is unchanged (title, then ✕).
  assert.match(frame, /\) : \(\s*<div className="program-modal-title" id=\{labelId\}>\{title\}<\/div>\s*\)\}\s*<button[^>]*aria-label="Close"[^>]*>×<\/button>\s*<\/div>/);
  // With one: the title, then the grey line with the full text on hover.
  assert.match(frame, /<div className="program-modal-heading">\s*<div className="program-modal-title" id=\{labelId\}>\{title\}<\/div>\s*<div className="program-card-sub program-modal-sub" title=\{subtitle\}>\{subtitle\}<\/div>/);
  const css = readFileSync(new URL('../styles/global.css', import.meta.url), 'utf8');
  assert.match(css, /\.program-modal-heading\{flex:1;min-width:0\}/);
  assert.match(css, /\.program-modal-sub\{white-space:nowrap;overflow:hidden;text-overflow:ellipsis\}/);
});

test('projectSubtitle: "{code} · {title}", a blank part left out, null when both are blank', () => {
  assert.equal(projectSubtitle({ code: 'RP-2026-010', title: 'Seaweed study' }), 'RP-2026-010 · Seaweed study');
  assert.equal(projectSubtitle({ code: '  ', title: 'Seaweed study' }), 'Seaweed study');
  assert.equal(projectSubtitle({ code: 'RP-2026-010', title: null }), 'RP-2026-010');
  assert.equal(projectSubtitle({}), null);
  assert.equal(projectSubtitle(null), null);
});

test('both Edit details callers pass the project, so the line shows on the project page and on the list', () => {
  const detail = readFileSync(new URL('../pages/program/ProgramProjectDetail.jsx', import.meta.url), 'utf8');
  assert.match(detail, /<ProjectFormDialog mode="edit" projectId=\{project\.id\} project=\{project\}/);
  const list = readFileSync(new URL('../pages/program/ProgramProjects.jsx', import.meta.url), 'utf8');
  assert.match(list, /<ProjectFormDialog\s+mode="edit"\s+projectId=\{project\.id\}\s+project=\{project\}/);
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
