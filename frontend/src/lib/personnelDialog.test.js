import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { honorariumPreview, monthlyRate, otherPersonnelTotal, psLineItemDetails, startPersonnelForm, wholeMonths, withLineItem } from './personnelDialog.js';
import { personnelForm, validatePersonnel } from './personnel.js';

// No JSX renderer is set up for node:test: the dialog's layout is checked as source.
const section = readFileSync(new URL('../components/personnel/PersonnelSection.jsx', import.meta.url), 'utf8');
const dialog = section.slice(section.indexOf('function PersonnelDialog'), section.indexOf('/** Preview of a Special Order'));
const setup = readFileSync(new URL('../components/program/ProjectSetup.jsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../styles/global.css', import.meta.url), 'utf8');

const PERIOD = { start: '2026-01-01', end: '2026-12-31' };
const FORM_B = {
  labels: { funder: 'MOST' },
  sections: [
    {
      type: 'PS',
      cost_types: [{
        groups: [
          { name: 'Honoraria', items: [{ id: 3, name: 'Project Staff Level 3', rate: 7500, rate_period: 'month', allocated: 100000, funder_amount: 90000 }], subgroups: [] },
          { name: 'Other', items: [], subgroups: [{ name: 'Lump', items: [{ id: 4, name: 'Consultant', rate: 20000, rate_period: null, allocated: 20000 }] }] },
        ],
      }],
    },
    { type: 'MOOE', cost_types: [{ groups: [{ name: 'Supplies', items: [{ id: 9, name: 'Bond paper', rate: 250, rate_period: 'month', allocated: 3000 }], subgroups: [] }] }] },
  ],
};

test('adding starts with the project period; editing keeps the record; the payload is unchanged', () => {
  const added = startPersonnelForm(null, PERIOD);
  assert.equal(added.effective_from, '2026-01-01');
  assert.equal(added.effective_to, '2026-12-31');
  assert.deepEqual(startPersonnelForm(null, {}), { ...personnelForm(null), effective_from: '', effective_to: '' });
  const record = { user_id: 7, position: 'PS3', lib_category_id: 3, effective_from: '2026-03-01', effective_to: '2026-06-30', monthly_honorarium: 7500 };
  assert.deepEqual(startPersonnelForm(record, PERIOD), personnelForm(record));
  // The same fields are checked and sent as before.
  const filled = { ...added, user_id: '7', position: 'PS3', lib_category_id: '3', special_order_no: 'SO 1', monthly_honorarium: '7,500.00' };
  assert.deepEqual(Object.keys(validatePersonnel(filled, PERIOD, { creating: true }).body).sort(),
    ['effective_from', 'effective_to', 'lib_category_id', 'monthly_honorarium', 'position', 'special_order_no', 'user_id']);
});

test('PS line item details come from form_b (PS only, sub-groups included)', () => {
  const details = psLineItemDetails(FORM_B);
  assert.deepEqual(Object.keys(details).sort(), ['3', '4']);
  assert.equal(details['3'].allocated, 100000);
  assert.equal(details['3'].funder, 90000);
  assert.equal(monthlyRate(details['3']), 7500);
  assert.equal(monthlyRate(details['4']), null);
  assert.deepEqual(psLineItemDetails(null), {});
});

test('choosing a line item prefills Position and Monthly honorarium when empty or still prefilled', () => {
  const empty = { prefill: { position: '', monthly_honorarium: '' } };
  const first = withLineItem(personnelForm(null), empty.prefill, { id: '3', name: 'Project Staff Level 3', monthlyRate: 7500 });
  assert.equal(first.form.lib_category_id, '3');
  assert.equal(first.form.position, 'Project Staff Level 3');
  assert.equal(first.form.monthly_honorarium, '7,500.00');
  assert.deepEqual(first.touched, ['lib_category_id', 'position', 'monthly_honorarium']);

  // Still the previous prefill: replaced by the new line item's values.
  const second = withLineItem(first.form, first.prefill, { id: '5', name: 'Project Staff Level 2', monthlyRate: 6000 });
  assert.equal(second.form.position, 'Project Staff Level 2');
  assert.equal(second.form.monthly_honorarium, '6,000.00');

  // No monthly rate: the honorarium is left as it is.
  const third = withLineItem(second.form, second.prefill, { id: '4', name: 'Consultant', monthlyRate: null });
  assert.equal(third.form.position, 'Consultant');
  assert.equal(third.form.monthly_honorarium, '6,000.00');
});

test('a value the user typed is never overwritten', () => {
  const first = withLineItem(personnelForm(null), { position: '', monthly_honorarium: '' }, { id: '3', name: 'Project Staff Level 3', monthlyRate: 7500 });
  const typed = { ...first.form, position: 'Science Research Specialist I', monthly_honorarium: '8,000.00' };
  const next = withLineItem(typed, first.prefill, { id: '5', name: 'Project Staff Level 2', monthlyRate: 6000 });
  assert.equal(next.form.position, 'Science Research Specialist I');
  assert.equal(next.form.monthly_honorarium, '8,000.00');
  assert.deepEqual(next.touched, ['lib_category_id']);
  // Editing a record: its saved position is not a prefill, so it stays.
  const saved = withLineItem(personnelForm({ position: 'PS3', monthly_honorarium: 7000 }), { position: '', monthly_honorarium: '' }, { id: '3', name: 'Project Staff Level 3', monthlyRate: 7500 });
  assert.equal(saved.form.position, 'PS3');
  assert.equal(saved.form.monthly_honorarium, '7,000.00');
});

test('whole months in the effective period', () => {
  assert.equal(wholeMonths('2026-01-01', '2026-12-31'), 12);
  assert.equal(wholeMonths('2026-01-15', '2026-02-14'), 1);
  assert.equal(wholeMonths('2026-01-31', '2026-02-28'), 1);
  assert.equal(wholeMonths('2026-01-01', '2026-01-20'), 0);
  assert.equal(wholeMonths('2026-06-01', '2026-05-31'), 0);
  assert.equal(wholeMonths('', '2026-05-31'), 0);
});

test('the computed box: against the funder share, not the full allocation; red when over', () => {
  const detail = psLineItemDetails(FORM_B)['3']; // allocated 100,000; funder share 90,000
  const line = { name: 'Project Staff Level 3', funder: detail.funder, funderLabel: FORM_B.labels.funder, taken: 0 };
  assert.deepEqual(honorariumPreview('7,500.00', '2026-01-01', '2026-12-31', line),
    { rate: 7500, months: 12, total: 90000, funder: 90000, funderLabel: 'MOST', left: 90000, name: 'Project Staff Level 3', over: false });
  // 96,000 fits the 100,000 allocation but not the 90,000 funder share.
  assert.equal(honorariumPreview('8,000', '2026-01-01', '2026-12-31', line).over, true);
  assert.equal(honorariumPreview('8,000', '2026-01-01', '2026-12-31', { ...line, funderLabel: undefined }).funderLabel, 'Funder');
  // Funder share unknown: the formula only, never over.
  const unknown = honorariumPreview('8,000', '2026-01-01', '2026-12-31', { name: 'X' });
  assert.equal(unknown.funder, null);
  assert.equal(unknown.left, null);
  assert.equal(unknown.over, false);
  for (const [amount, from, to] of [['', '2026-01-01', '2026-12-31'], ['abc', '2026-01-01', '2026-12-31'], ['0', '2026-01-01', '2026-12-31'],
    ['1.555', '2026-01-01', '2026-12-31'], ['7500', '2026-01-01', '2026-01-20'], ['7500', '2026-06-01', '2026-05-31'], ['7500', '', '2026-12-31']]) {
    assert.equal(honorariumPreview(amount, from, to, line), null, `${amount} ${from} ${to}`);
  }
});

const RECORDS = [
  // Line 3: 5,000 × 6 months = 30,000 taken.
  { id: 11, lib_category_id: 3, monthly_honorarium: 5000, effective_from: '2026-01-01', effective_to: '2026-06-30' },
  // Another line item and a record with no line item: never counted for line 3.
  { id: 12, lib_category_id: 4, monthly_honorarium: 9000, effective_from: '2026-01-01', effective_to: '2026-12-31' },
  { id: 13, lib_category_id: null, monthly_honorarium: 9000, effective_from: '2026-01-01', effective_to: '2026-12-31' },
];

test('two people on one line: the second sees what is left of the funder share', () => {
  assert.equal(otherPersonnelTotal(RECORDS, 3), 30000);
  assert.equal(otherPersonnelTotal(RECORDS, '3'), 30000);
  assert.equal(otherPersonnelTotal(RECORDS, ''), 0);
  assert.equal(otherPersonnelTotal([], 3), 0);
  const line = { name: 'Project Staff Level 3', funder: 90000, funderLabel: 'MOST', taken: otherPersonnelTotal(RECORDS, 3) };
  // 10,000 × 6 = 60,000: exactly the 60,000 left.
  const fits = honorariumPreview('10,000', '2026-07-01', '2026-12-31', line);
  assert.equal(fits.left, 60000);
  assert.equal(fits.over, false);
  // 7,500 × 12 = 90,000: more than the 60,000 left (though not more than the share).
  const over = honorariumPreview('7,500', '2026-01-01', '2026-12-31', line);
  assert.equal(over.left, 60000);
  assert.equal(over.over, true);
});

test('editing excludes the record being edited from what is taken', () => {
  assert.equal(otherPersonnelTotal(RECORDS, 3, 11), 0);
  assert.equal(otherPersonnelTotal(RECORDS, 3, '11'), 0);
  assert.equal(otherPersonnelTotal(RECORDS, 3, 12), 30000);
  const line = { name: 'Project Staff Level 3', funder: 90000, funderLabel: 'MOST', taken: otherPersonnelTotal(RECORDS, 3, 11) };
  const self = honorariumPreview('7,500', '2026-01-01', '2026-12-31', line);
  assert.equal(self.left, 90000);
  assert.equal(self.over, false);
});

test('header: only the title and the ✕, no subtitle', () => {
  assert.match(dialog, /<Dialog title=\{creating \? 'Add personnel' : `Edit \$\{record\.name\}`\} labelId="pn-title" busy=\{busy\} onClose=\{onClose\}>/);
  const head = dialog.slice(dialog.indexOf('<Dialog title='), dialog.indexOf('<section'));
  assert.doesNotMatch(head, /<p\b|program-sub|subtitle|program-card-sub/);
});

test('sections in order: 1 Person, 2 Appointment, 3 Pay, with the shared heading', () => {
  const at = (needle) => {
    const index = dialog.indexOf(needle);
    assert.notEqual(index, -1, needle);
    return index;
  };
  const order = [
    at('<SectionHead id="pn-sec-person" step={1}>Person</SectionHead>'),
    at('id="pn-user_id"'),
    at('id="pn-lib_category_id"'),
    at("input('position'"),
    at('<SectionHead id="pn-sec-appointment" step={2}>Appointment</SectionHead>'),
    at("input('special_order_no'"),
    at("input('effective_from'"),
    at("input('effective_to'"),
    at('<FormHint id="pn-period-hint">'),
    at('<SectionHead id="pn-sec-pay" step={3}>Pay</SectionHead>'),
    at("input('monthly_honorarium'"),
    at("input('bank_account'"),
    at('pn-pay-total'),
    at('className="program-modal-actions"'),
  ];
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  // One SectionHead for both dialogs.
  assert.match(section, /import SectionHead from '\.\.\/SectionHead';/);
  assert.match(setup, /import SectionHead from '\.\.\/SectionHead';/);
  assert.doesNotMatch(setup, /function SectionHead/);
  assert.match(dialog, /<Field id="pn-lib_category_id" label="PS line item" required error=\{errors\.lib_category_id\} full=\{!creating\}>/);
  assert.match(dialog, /input\('position', 'Position \(as written in Form B\)', \{ full: true \}\)/);
  assert.match(dialog, /input\('special_order_no', 'Special Order number', \{ full: true, hint: 'For example SO No\. 1111-OP s\. 2025' \}\)/);
});

test('hints: one per field at most; dates share the project-period hint', () => {
  assert.match(dialog, /input\('effective_from', 'Effective from', \{\}, 'date'\)/);
  assert.match(dialog, /input\('effective_to', 'Effective to', \{\}, 'date'\)/);
  assert.match(dialog, /`Project period: \$\{formatDate\(period\.start\)\} – \$\{formatDate\(period\.end\)\}`/);
  assert.match(dialog, /input\('monthly_honorarium', 'Monthly honorarium \(₱\)', \{\}, 'money'\)/);
  assert.match(dialog, /'Stored encrypted; shown masked\.'/);
  assert.doesNotMatch(dialog, /For example "Project Staff Level 3"|For example 7,500\.00/);
});

test('prefills are wired: the line item select, the starting dates', () => {
  assert.match(dialog, /useState\(\(\) => startPersonnelForm\(record, period\)\)/);
  assert.match(dialog, /onChange=\{chooseLineItem\}/);
  assert.match(dialog, /withLineItem\(form, prefill, \{ id, name: item\?\.name, monthlyRate: monthlyRate\(details\[id\]\) \}\)/);
});

test('the computed box uses the counterpart style, red with an icon and text when over', () => {
  assert.match(dialog, /className=\{`ps-counterpart pn-pay-total\$\{preview\.over \? ' is-over' : ''\}`\}/);
  assert.match(dialog, /of \{peso\(preview\.funder\)\} on \{preview\.name\} \(\{preview\.funderLabel\} share\)/);
  assert.match(dialog, /\{peso\(preview\.left\)\} left on this line item/);
  assert.match(dialog, /⚠ /);
  assert.match(dialog, /funder: details\[String\(chosen\.id\)\]\?\.funder,/);
  assert.match(dialog, /funderLabel: formB\?\.labels\?\.funder,/);
  assert.match(dialog, /taken: otherPersonnelTotal\(data\?\.personnel, chosen\.id, record\?\.id \?\? null\),/);
  assert.doesNotMatch(dialog, /preview\.allocated/);
  assert.match(css, /\.ps-counterpart\.is-over\{color:var\(--pg-risk\)/);
});

test('no field errors before the first submit; live after; server errors until edited', () => {
  assert.match(dialog, /const \[submitted, setSubmitted\] = useState\(false\);/);
  assert.match(dialog, /local: submitted \? validatePersonnel\(form, period, \{ creating \}\)\.errors : \{\}/);
  assert.match(dialog, /server: serverErrors,/);
  assert.match(dialog, /setSubmitted\(true\);\s*const checked = validatePersonnel\(form, period, \{ creating \}\);\s*if \(Object\.keys\(checked\.errors\)\.length\) return;/);
});
