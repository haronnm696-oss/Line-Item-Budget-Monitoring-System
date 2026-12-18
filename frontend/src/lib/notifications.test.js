import assert from 'node:assert/strict';
import test from 'node:test';

import { notificationOpen, notificationTarget, unreadBadge } from './notifications.js';
import { workspaceList } from './workspaces.js';

// Project Leader on project 1, Researcher on project 4 (one account).
const twoRoles = workspaceList({ workspaces: [
  { project_id: 1, code: 'RP-2026-101', title: 'Urban Mobility', role_slug: 'project-leader', role_label: 'Project Leader', past: false },
  { project_id: 4, code: 'RP-2026-104', title: 'Goat Value Chain', role_slug: 'researcher', role_label: 'Researcher', past: false },
] });

test('a notification opens its own workspace (project and role) first, then its page', () => {
  // Working as Project Leader on project 1; the notification is about project 4.
  const budget = notificationOpen(twoRoles, { link: '/budget?project=4', record: { type: 'approval', id: 3 }, project_id: 4, role: 'RES' }, 'PL');
  assert.equal(budget.workspace.project_id, 4);
  assert.equal(budget.workspace.role, 'RES');
  assert.equal(budget.to, '/budget?project=4');

  // A check entered on project 1 opens the Project Leader's List of disbursements.
  const expense = notificationOpen(twoRoles, { link: '/disbursements?project=1', record: { type: 'expense', id: 17 }, project_id: 1, role: 'PL' }, 'RES');
  assert.equal(expense.workspace.role, 'PL');
  assert.equal(expense.to, '/disbursements?project=1');
});

test('an older notification without a role uses the workspace on its project', () => {
  const opened = notificationOpen(twoRoles, { link: '/transactions?project=4', project_id: 4 }, 'PL');
  assert.equal(opened.workspace.role, 'RES');
  assert.equal(opened.to, '/transactions?project=4');
});

test('a notification of a project the user is not on keeps the current role', () => {
  const opened = notificationOpen(twoRoles, { link: '/budget?project=9', project_id: 9 }, 'PL');
  assert.equal(opened.workspace, null);
  assert.equal(opened.to, '/budget?project=9');
  // The Program Leader has no workspaces.
  assert.equal(notificationOpen([], { record: { type: 'registration', id: 5 } }, 'PRG').to, '/program-users?review=5');
});

const LINK = '/expenses?project=4&expense=17';

test('a role that may open the link goes straight to it', () => {
  assert.equal(notificationTarget('RA', LINK), LINK);
  assert.equal(notificationTarget('PL', '/disbursements?project=4&tab=routing'), '/disbursements?project=4&tab=routing');
  // Finance/Admin has no Expenses page: the List of disbursements of the same project.
  assert.equal(notificationTarget('FIN', LINK), '/disbursements?project=4');
});

test('other roles go to their own page with the same project', () => {
  assert.equal(notificationTarget('PL', LINK), '/disbursements?project=4');
  assert.equal(notificationTarget('PRG', LINK), '/program-approvals?project=4');
  // A Researcher may open the List of disbursements too.
  assert.equal(notificationTarget('RES', '/disbursements?project=4'), '/disbursements?project=4');
});

test('a missing or foreign link falls back to the bell page', () => {
  assert.equal(notificationTarget('PL', null), '/disbursements');
  assert.equal(notificationTarget('FIN', null), '/disbursements');
  assert.equal(notificationTarget('RA', 'https://example.com'), '/tracking');
});

test('an older notification pointing at a retired queue lands on the List of disbursements', () => {
  assert.equal(notificationTarget('PL', '/submissions?project=4&open=expense-17', { type: 'expense', id: 17 }, 4), '/disbursements?project=4');
  assert.equal(notificationTarget('FIN', '/verification-queue?project=4&open=payroll-3', { type: 'payroll', id: 3 }, 4), '/disbursements?project=4');
  // Without a record: the old address itself, which redirects.
  assert.equal(notificationTarget('FIN', '/verification-queue?project=4'), '/verification-queue?project=4');
});

test('a Project Leader opens the List of disbursements, on "In routing" when routing started', () => {
  assert.equal(
    notificationTarget('PL', '/disbursements?project=4', { type: 'expense', id: 17 }, 4),
    '/disbursements?project=4'
  );
  assert.equal(
    notificationTarget('PL', '/disbursements?project=4&tab=routing', { type: 'payroll', id: 9 }, 4),
    '/disbursements?project=4&tab=routing'
  );
  assert.equal(
    notificationTarget('PL', '/disbursements?project=4&tab=routing', { type: 'purchase_request', id: 3 }),
    '/disbursements?project=4&tab=routing'
  );
  assert.equal(
    notificationTarget('PL', '/my-requests?project=4', { type: 'approval', id: 21 }, 4),
    '/my-requests?project=4&request=21'
  );
  // A record type the role has no panel for keeps the notification's own
  // link when the role may open it, else its review page.
  assert.equal(notificationTarget('RA', '/payroll?project=4', { type: 'approval', id: 17 }, 4), '/payroll?project=4');
  assert.equal(notificationTarget('FIN', LINK, { type: 'approval', id: 17 }, 4), '/disbursements?project=4');
});

test('a Project Leader opens what the Research Assistant added: the record itself, read only', () => {
  // "Purchase request added" / "Routing completed": the record's panel on the shared page.
  assert.equal(
    notificationTarget('PL', '/purchase-requests?project=4&open=purchase_request-3', { type: 'purchase_request', id: 3 }, 4),
    '/purchase-requests?project=4&open=purchase_request-3'
  );
  assert.equal(
    notificationTarget('PL', '/payroll?project=4&month=2026-11&open=payroll-9', { type: 'payroll', id: 9 }, 4),
    '/payroll?project=4&month=2026-11&open=payroll-9'
  );
  // "Disbursement added" (a check) stays on the List of disbursements.
  assert.equal(
    notificationTarget('PL', '/disbursements?project=4', { type: 'purchase_request', id: 3 }, 4),
    '/disbursements?project=4'
  );
});

test('a document either side uploaded opens on Documents with it selected', () => {
  for (const role of ['PL', 'RA']) {
    assert.equal(notificationTarget(role, '/documents?project=4&doc=12', { type: 'document', id: 12 }, 4), '/documents?project=4&doc=12', role);
  }
});

test('badge text is capped', () => {
  assert.equal(unreadBadge(0), '');
  assert.equal(unreadBadge(7), '7');
  assert.equal(unreadBadge(140), '99+');
});

test('a Research Assistant opens the exact record on its own page and panel', () => {
  assert.equal(
    notificationTarget('RA', LINK, { type: 'expense', id: 17 }, 4),
    '/expenses?project=4&open=expense-17',
  );
  assert.equal(
    notificationTarget('RA', '/purchase-requests?project=4&request=9', { type: 'purchase_request', id: 9 }, 4),
    '/purchase-requests?project=4&open=purchase_request-9',
  );
  assert.equal(
    notificationTarget('RA', '/payroll?project=4&month=2026-11', { type: 'payroll', id: 3 }, 4),
    '/payroll?project=4&month=2026-11&open=payroll-3',
  );
  // No record: the link itself (or the role's page).
  assert.equal(notificationTarget('RA', LINK), LINK);
});

test('a Finance/Admin opens the List of disbursements of the project', () => {
  assert.equal(
    notificationTarget('FIN', '/disbursements?project=4', { type: 'expense', id: 17 }, 4),
    '/disbursements?project=4',
  );
  assert.equal(
    notificationTarget('FIN', '/disbursements?project=4&tab=routing', { type: 'purchase_request', id: 3 }, 4),
    '/disbursements?project=4&tab=routing',
  );
});

test('a Program Leader opens a new account request in its Review panel', () => {
  assert.equal(
    notificationTarget('PRG', '/program-users?review=42', { type: 'registration', id: 42 }),
    '/program-users?review=42',
  );
  // Other roles never get that panel.
  assert.notEqual(notificationTarget('FIN', '/program-users?review=42', { type: 'registration', id: 42 }), '/program-users?review=42');
});
