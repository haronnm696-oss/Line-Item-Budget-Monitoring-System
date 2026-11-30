import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Source checks of the Program Leader tables and dialogs (as rolePages.test.js does).
const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('Users and roles: no Employee ID column; the email under the name (position only without an email)', () => {
  const page = source('./program/ProgramUsers.jsx');
  assert.doesNotMatch(page, /<th scope="col">Employee ID<\/th>/);
  assert.doesNotMatch(page, /user\.employee_id/);
  assert.match(page, /\{\(user\.email \|\| user\.position\) && <div className="au-sub pu-email">\{user\.email \|\| user\.position\}<\/div>\}/);
  // The column headers that remain.
  assert.deepEqual(
    [...page.matchAll(/<th scope="col"(?: className="r")?>([^<]+)<\/th>/g)].map((m) => m[1]),
    ['Name', 'Account role', 'Project assignments', 'Last login', 'Status', 'Actions'],
  );
});

test('Add user has no Employee ID field and sends none', () => {
  const modal = source('../components/program/ProgramAddUserModal.jsx');
  assert.doesNotMatch(modal, /Employee ID|employee_id|empId/);
  assert.match(modal, /'First name, last name, email, position and role are required\.'/);
});

test('Projects table: the last column is "Actions" (the pending link and the row menu)', () => {
  const page = source('./program/ProgramProjects.jsx');
  assert.match(page, /<th className="pp-num">Actions<\/th>/);
  assert.doesNotMatch(page, /<th className="pp-num">Approvals<\/th>/);
});

test('Audit log: a long record name is one line with an ellipsis and the full name in a tooltip', () => {
  const list = source('../components/AuditLogList.jsx');
  assert.match(list, /<div className="au-record-line" title=\{row\.recordText\}>\{row\.record\}<\/div>/);
  const css = source('../styles/global.css');
  assert.match(css, /\.au-record-line\{[^}]*white-space:nowrap;overflow:hidden;text-overflow:ellipsis/);
});

test('Funders dialog: no Close button, closed with the ✕ like the other dialogs', () => {
  const setup = source('../components/program/ProjectSetup.jsx');
  const funders = setup.slice(setup.indexOf('export function FundersDialog'));
  const body = funders.slice(0, funders.indexOf('\n}\n'));
  assert.doesNotMatch(body, />Close<\/button>/);
  assert.match(body, /<Dialog title="Funders" labelId="ps-funders-title" busy=\{busy\} onClose=\{onClose\}>/);
  assert.match(body, />Add funder<\/button>/);
});
