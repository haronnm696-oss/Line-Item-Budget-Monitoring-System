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

test('Edit details: no Employee ID; Position and College or unit are required like Create account', () => {
  const manage = source('../components/program/ProgramUserManage.jsx');
  const dialog = manage.slice(manage.indexOf('export function EditDetailsDialog'), manage.indexOf('export function ChangeRoleDialog'));
  assert.doesNotMatch(dialog, /Employee ID|employee_id|MSU-00000/);
  assert.doesNotMatch(manage, /MSU_EMPLOYEE_ID/);
  // Shared FormField with the required marker; "Position", not "Position / office".
  assert.match(dialog, /<FormField id="pu-edit-position" label="Position" required error=\{errors\.position\}>/);
  assert.doesNotMatch(dialog, /Position \/ office/);
  assert.match(dialog, /const positionMessage = positionError\(form\.position\);/);
  // Shared AcademicUnitFields, required, with the same rule (no `required: false`).
  assert.match(dialog, /<AcademicUnitFields[\s\S]*?original=\{user\}\s*required\s*\/>/);
  assert.match(dialog, /academicUnitErrors\(unitForm, units\.data, \{ original: user \}\)/);
  assert.doesNotMatch(dialog, /required: false|required=\{false\}/);
  // Contact number: optional, prefilled and formatted; no "kept as it is" hint.
  assert.match(dialog, /contact_number: user\.contact_number \?\? ''/);
  assert.match(dialog, /label="Contact number"\s*optional/);
  assert.match(dialog, /<ContactNumberInput[\s\S]*?formatted[\s\S]*?\/>/);
  assert.doesNotMatch(dialog, /unchanged number is kept/);
});

test('Edit details opens with the saved college / office name: the directory rows carry them', () => {
  const service = readFileSync(new URL('../../../backend/app/Services/ProgramUserService.php', import.meta.url), 'utf8');
  const row = service.slice(service.indexOf('protected function directoryRow'), service.indexOf("'assignments' =>", service.indexOf('protected function directoryRow')));
  for (const key of ['college', 'department', 'contact_number', 'position']) {
    assert.match(row, new RegExp(`'${key}' => \\$user->${key},`), key);
  }
  // The dialog starts from those saved values.
  const manage = source('../components/program/ProgramUserManage.jsx');
  assert.match(manage, /unitFormFromUser\(user, units\.data\)/);
});

test('Policy no longer lists the employee ID as collected data', () => {
  assert.doesNotMatch(source('./Policy.jsx'), /employee ID/i);
});

test('Projects table: the last column is "Actions" (the pending link and the row menu)', () => {
  const page = source('./program/ProgramProjects.jsx');
  assert.match(page, /<th className="pp-num[^"]*">Actions<\/th>/);
  assert.doesNotMatch(page, /<th className="pp-num[^"]*">Approvals<\/th>/);
});

test('Projects row menu: items come from projectListMenuItems; an onSelect item is a role="menuitem" button that closes the menu', () => {
  const page = source('./program/ProgramProjects.jsx');
  assert.match(page, /projectListMenuItems\(project, \{ detailState, onEdit: \(\) => onEdit\(project\) \}\)/);
  assert.match(page, /type="button"\s+role="menuitem"\s+className="pp-menu-item"\s+onClick=\{\(\) => \{\s+close\(\);\s+item\.onSelect\(\);/);
  assert.match(page, /\{item\.divider && <div className="pp-menu-divider" role="separator" \/>\}/);
  // The pencil is decorative and follows the text colour.
  const icon = page.slice(page.indexOf('function PencilIcon'), page.indexOf('function EditDetailsDialog'));
  assert.match(icon, /aria-hidden="true"/);
  assert.match(icon, /stroke="currentColor"/);
});

test('Edit details from the list: the same ProjectFormDialog in edit mode, with the footer link; loading and Try again', () => {
  const page = source('./program/ProgramProjects.jsx');
  const edit = page.slice(page.indexOf('function EditDetailsDialog'), page.indexOf('function RowActions'));
  assert.match(edit, /fetchProgramProject\(project\.id\)/);
  assert.match(edit, /<ProjectFormDialog\s+mode="edit"\s+projectId=\{project\.id\}\s+project=\{project\}\s+setup=\{state\.setup\}\s+footerLink=\{\{ to: `\/program-projects\/\$\{project\.id\}`/);
  assert.match(edit, /<SkeletonRows rows=\{4\} label="Loading…" \/>/);
  assert.match(edit, />Try again</);
  // After a save: notice, list reload (same URL params), focus back on the row's ⋯ button.
  assert.match(page, /setNotice\(PROJECT_DETAILS_SAVED\)/);
  assert.match(page, /\}, \[queryKey, reloadKey\]\);/);
  assert.match(page, /document\.querySelector\(`\[data-row-actions="\$\{id\}"\]`\)\?\.focus\(\)/);
  assert.match(page, /data-row-actions=\{project\.id\}/);
});

test('ProjectFormDialog footerLink: optional (none by default), passed only by the Projects list', () => {
  const setup = source('../components/program/ProjectSetup.jsx');
  assert.match(setup, /export function ProjectFormDialog\(\{[^}]*footerLink = null[^}]*\}\)/);
  assert.match(setup, /\{footerLink && \(\s+<Link className="ps-footer-link" to=\{footerLink\.to\} state=\{footerLink\.state\}>\s+Open project page <span aria-hidden="true">→<\/span>/);
  // The project page's Edit details dialog has no footer link.
  const detail = source('./program/ProgramProjectDetail.jsx');
  assert.match(detail, /<ProjectFormDialog mode="edit"/);
  assert.doesNotMatch(detail, /footerLink/);
  // The New project dialog on the list has none either.
  const list = source('./program/ProgramProjects.jsx');
  const createBlock = list.match(/<ProjectFormDialog\s+mode="create"[\s\S]*?\/>/);
  assert.ok(createBlock, 'the New project dialog');
  assert.doesNotMatch(createBlock[0], /footerLink/);
  assert.equal((list.match(/footerLink=/g) ?? []).length, 1);
  const css = source('../styles/global.css');
  assert.match(css, /\.ps-footer-link\{[^}]*min-height:44px;margin-right:auto/);
});

test('Projects saved notice: a fixed toast region (always in the page, aria-live) that clears after SAVED_NOTICE_MS', () => {
  const page = source('./program/ProgramProjects.jsx');
  assert.match(page, /<div className="pp-toast-region" role="status" aria-live="polite">\s*\{notice && <div className="program-banner ok pp-toast">\{notice\}<\/div>\}\s*<\/div>/);
  assert.match(page, /window\.setTimeout\(\(\) => setNotice\(''\), SAVED_NOTICE_MS\)/);
  assert.match(page, /return \(\) => window\.clearTimeout\(timer\);\s*\}, \[notice\]\);/);
  const css = source('../styles/global.css');
  assert.match(css, /\.pp-toast-region\{\s*position:fixed;top:80px;right:16px;z-index:60;/);
});

test('Projects row menu: placed from its measured height (menuPlacement), no hard-coded 220', () => {
  const page = source('./program/ProgramProjects.jsx');
  assert.doesNotMatch(page, /\b220\b/);
  assert.match(page, /useLayoutEffect\(\(\) => \{[\s\S]*?menuPlacement\(\{\s*rect,\s*menuHeight: menu\.scrollHeight,/);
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
