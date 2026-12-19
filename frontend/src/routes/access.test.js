import assert from 'node:assert/strict';
import test from 'node:test';

import { ROUTE_BY_ROLE, ROUTE_ROLES, canOpen, homeFor, rolesFor } from './access.js';
import { BELL_TARGET, COMING_SOON_PATHS, ROLE_NAV } from '../layouts/roleNav.js';

const ROLES = ['PRG', 'PL', 'RA', 'FIN', 'RES'];

test('every role can open every item in its own menu', () => {
  for (const role of ROLES) {
    for (const item of ROLE_NAV[role].flatMap((group) => group.items)) {
      assert.ok(canOpen(role, item.to), `${role} -> ${item.to}`);
    }
  }
});

test('every role lands on a dashboard it may open', () => {
  for (const role of ROLES) {
    assert.ok(canOpen(role, ROUTE_BY_ROLE[role]), role);
    assert.equal(homeFor(role), ROUTE_BY_ROLE[role]);
  }
});

test('every guarded route is in the table (no route open to nobody)', () => {
  for (const path of COMING_SOON_PATHS) {
    assert.ok(rolesFor(path).length > 0, path);
  }
});

test("a role cannot open another role's pages", () => {
  const denied = {
    PRG: ['/dashboard/project-leader', '/expenses', '/payroll', '/reports', '/verification', '/projects', '/audit'],
    PL: ['/program-dashboard', '/program-users', '/expenses', '/verification', '/verification-queue', '/dashboard/finance', '/tracking'],
    RA: ['/program-approvals', '/reports', '/audit', '/projects', '/budget', '/submissions', '/verification', '/verification-queue', '/transaction-history', '/dashboard/researcher'],
    FIN: ['/program-audit', '/submissions', '/my-requests', '/documents', '/budget', '/dashboard/project-leader', '/tracking'],
    RES: ['/program-reports', '/expenses', '/payroll', '/audit', '/submissions', '/verification', '/verification-queue', '/transaction-history', '/my-submissions', '/tracking', '/purchase-requests', '/documents'],
  };
  for (const [role, paths] of Object.entries(denied)) {
    for (const path of paths) {
      assert.equal(canOpen(role, path), false, `${role} must not open ${path}`);
    }
  }
});

test('the List of disbursements and Tracking replace the review queues in the sidebar', () => {
  const menu = (role) => ROLE_NAV[role].flatMap((group) => group.items);
  const labelOf = (role, to) => menu(role).find((item) => item.to === to)?.label;
  for (const role of ['PL', 'FIN', 'RA', 'RES']) {
    assert.equal(labelOf(role, '/disbursements'), 'List of disbursements', role);
    assert.ok(canOpen(role, '/disbursements?project=4&tab=routing'), role);
  }
  assert.equal(labelOf('RA', '/tracking'), 'Tracking');
  assert.equal(menu('RA').find((item) => item.to === '/tracking').badge, 'tracking');
  // Research Assistant: List of disbursements right under Tracking in "Project records", without a badge.
  const records = ROLE_NAV.RA.find((group) => group.label === 'Project records').items.map((item) => item.to);
  // Expenses and receipts is a project record too (made by the checks), not under Encode.
  assert.deepEqual(records, ['/tracking', '/disbursements', '/expenses', '/balancing-query']);
  const encode = ROLE_NAV.RA.find((group) => group.label === 'Encode').items.map((item) => item.to);
  assert.deepEqual(encode, ['/purchase-requests', '/payroll', '/documents']);
  assert.equal(menu('RA').find((item) => item.to === '/disbursements').badge, undefined);
  // The bell still leads the Research Assistant to Tracking.
  assert.equal(BELL_TARGET.RA, '/tracking');
  // No queue left in any menu, and no badge for what no longer waits.
  for (const role of ROLES) {
    const paths = menu(role).map((item) => item.to);
    for (const gone of ['/submissions', '/verification-queue', '/my-submissions']) assert.ok(!paths.includes(gone), `${role}: ${gone}`);
    assert.ok(!menu(role).some((item) => ['submissions', 'verification', 'my-submissions'].includes(item.badge)), role);
  }
  // The Program Leader sees disbursements on the project page, not in the menu.
  assert.equal(canOpen('PRG', '/disbursements'), false);
});

test("the Project Leader reads the Research Assistant's Purchase requests, Payroll and Documents (same pages)", () => {
  const menu = ROLE_NAV.PL.flatMap((group) => group.items);
  for (const [to, label] of [['/purchase-requests', 'Purchase requests'], ['/payroll', 'Payroll'], ['/documents', 'Documents']]) {
    assert.equal(menu.find((item) => item.to === to)?.label, label, to);
    assert.ok(canOpen('PL', `${to}?project=4`), to);
  }
  const ra = ROLE_NAV.RA.flatMap((group) => group.items).map((item) => item.to);
  for (const to of ['/documents', '/payroll', '/purchase-requests', '/disbursements']) assert.ok(ra.includes(to), to);
  // Finance stays read only on payroll and purchase requests, with no Documents page.
  assert.equal(canOpen('FIN', '/documents'), false);
});

test('the bell leads to the List of disbursements or Tracking', () => {
  assert.deepEqual(
    { PL: BELL_TARGET.PL, FIN: BELL_TARGET.FIN, RA: BELL_TARGET.RA },
    { PL: '/disbursements', FIN: '/disbursements', RA: '/tracking' },
  );
  // Old addresses still open (they redirect) for the role that had them.
  assert.ok(canOpen('PL', '/submissions'));
  assert.ok(canOpen('FIN', '/verification-queue'));
  assert.ok(canOpen('RA', '/my-submissions?tab=waiting'));
});

test('patterns match ids and ignore the query string; unknown paths are denied', () => {
  assert.ok(canOpen('PL', '/projects/12'));
  assert.ok(canOpen('PRG', '/program-projects/3?tab=team'));
  assert.ok(canOpen('RA', '/expenses?project=4'));
  assert.equal(canOpen('PL', '/projects/12/extra'), false);
  assert.deepEqual(rolesFor('/no-such-page'), []);
});

test('the table only uses known roles', () => {
  for (const [path, roles] of Object.entries(ROUTE_ROLES)) {
    assert.ok(roles.length > 0, path);
    for (const role of roles) assert.ok(ROLES.includes(role), `${path}: ${role}`);
  }
});
