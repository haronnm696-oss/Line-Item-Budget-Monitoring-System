import assert from 'node:assert/strict';
import test from 'node:test';

import {
  activeHome,
  findWorkspace,
  initialActive,
  landingPath,
  lastWorkspace,
  rememberWorkspace,
  resolveWorkspace,
  rolesHeld,
  sameActive,
  sortWorkspaces,
  validActive,
  workspaceForRole,
  workspaceGroups,
  workspaceHome,
  workspaceLabel,
  workspaceList,
} from './workspaces.js';
import { readProjectChoice } from './projectChoice.js';

/** An in-memory localStorage. */
function memoryStore() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
  };
}

// A Project Leader on RP-2026-101 who is a Researcher on RP-2026-104, and
// led a project that is completed now.
const user = {
  id: 9,
  role: 'PL',
  role_slug: 'project-leader',
  workspaces: [
    { project_id: 7, code: 'RP-2025-001', title: 'Finished study', status: 'Completed', role_slug: 'project-leader', role_label: 'Project Leader', past: true },
    { project_id: 4, code: 'RP-2026-104', title: 'Halal Goat Value Chain', status: 'Ongoing', role_slug: 'researcher', role_label: 'Researcher', past: false },
    { project_id: 1, code: 'RP-2026-101', title: 'Urban Mobility', status: 'Ongoing', role_slug: 'project-leader', role_label: 'Project Leader', past: false },
  ],
};
const list = workspaceList(user);

test('the workspace list: role codes added, active projects first by code, past ones last', () => {
  assert.deepEqual(list.map((row) => [row.code, row.role, row.past]), [
    ['RP-2026-101', 'PL', false],
    ['RP-2026-104', 'RES', false],
    ['RP-2025-001', 'PL', true],
  ]);
  const { current, past } = workspaceGroups(list);
  assert.deepEqual(current.map((row) => row.code), ['RP-2026-101', 'RP-2026-104']);
  assert.deepEqual(past.map((row) => row.code), ['RP-2025-001']);
  assert.equal(workspaceLabel(list[1]), 'RP-2026-104 · Researcher');
});

test('sorting does not change the input; unknown roles and the Program Leader give no workspaces', () => {
  const input = [{ project_id: 2, code: 'B', past: true }, { project_id: 1, code: 'A', past: false }];
  assert.deepEqual(sortWorkspaces(input).map((row) => row.code), ['A', 'B']);
  assert.equal(input[0].code, 'B');
  assert.deepEqual(workspaceList({ role: 'PRG', workspaces: [] }), []);
  assert.deepEqual(workspaceList({ workspaces: [{ project_id: 1, role_slug: 'program-leader' }, { project_id: 2, role_slug: 'nope' }] }), []);
  assert.deepEqual(workspaceList(null), []);
});

test('roles held: the account role plus each project role', () => {
  assert.deepEqual([...rolesHeld('PL', list)].sort(), ['PL', 'RES']);
  assert.deepEqual([...rolesHeld('FIN', [])], ['FIN']);
});

test("choosing a workspace opens its role's home on that project and is remembered", () => {
  const store = memoryStore();
  const researcher = findWorkspace(list, 4);
  assert.equal(workspaceHome(researcher), '/dashboard/researcher?project=4');

  rememberWorkspace(user.id, researcher, store);
  // The last workspace (next sign-in) and the role's project (every Researcher page).
  assert.equal(lastWorkspace(user.id, list, store).project_id, 4);
  assert.equal(readProjectChoice(user.id, 'researcher', store), '4');
  assert.deepEqual(initialActive(user.id, 'PL', list, store), { role: 'RES', projectId: 4 });
  assert.equal(landingPath(user.id, 'PL', list, store), '/dashboard/researcher?project=4');
});

test('first sign-in: the account role, on the first project in that role', () => {
  const store = memoryStore();
  assert.deepEqual(initialActive(user.id, 'PL', list, store), { role: 'PL', projectId: 1 });
  assert.equal(landingPath(user.id, 'PL', list, store), '/dashboard/project-leader?project=1');
  // No project in the account role yet: its home without a project.
  assert.deepEqual(initialActive(3, 'FIN', [], store), { role: 'FIN', projectId: null });
  assert.equal(activeHome({ role: 'FIN', projectId: null }), '/dashboard/finance');
  // A remembered project the user is no longer on is ignored.
  rememberWorkspace(user.id, { project_id: 99, role: 'RA' }, store);
  assert.deepEqual(initialActive(user.id, 'PL', list, store), { role: 'PL', projectId: 1 });
});

test('a remembered workspace for one role, else the first one in that role', () => {
  const store = memoryStore();
  assert.equal(workspaceForRole(user.id, list, 'PL', store).project_id, 1);
  assert.equal(workspaceForRole(user.id, list, 'RES', store).project_id, 4);
  assert.equal(workspaceForRole(user.id, list, 'FIN', store), null);
});

test('route access with two roles: a page of either role opens and moves the shell to that role', () => {
  const store = memoryStore();
  const asLeader = { role: 'PL', projectId: 1 };
  const base = { list, accountRole: 'PL', userId: user.id, store };

  // A Project Leader page while working as Project Leader: stay.
  assert.deepEqual(resolveWorkspace({ ...base, allowed: ['PL'], active: asLeader }), { active: asLeader });
  // A Researcher-only page (no ?project=): their Researcher project.
  assert.deepEqual(resolveWorkspace({ ...base, allowed: ['RES'], active: asLeader }), { active: { role: 'RES', projectId: 4 } });
  // A shared page with ?project= of the Researcher project: that workspace.
  assert.deepEqual(resolveWorkspace({ ...base, allowed: ['PL', 'FIN', 'RES'], active: asLeader, projectParam: '4' }), { active: { role: 'RES', projectId: 4 } });
  // A role they do not hold: back to the current workspace's home.
  assert.deepEqual(resolveWorkspace({ ...base, allowed: ['RA'], active: asLeader }), { redirect: '/dashboard/project-leader?project=1' });
  assert.deepEqual(resolveWorkspace({ ...base, allowed: ['PRG'], active: { role: 'RES', projectId: 4 } }), { redirect: '/dashboard/researcher?project=4' });
  // Pages every role opens keep the current workspace.
  assert.deepEqual(resolveWorkspace({ ...base, allowed: ['PRG', 'PL', 'RA', 'FIN', 'RES'], active: { role: 'RES', projectId: 4 } }), { active: { role: 'RES', projectId: 4 } });
});

test('route access: the account role opens its pages with no project in it yet', () => {
  const onlyResearcher = workspaceList({ workspaces: [user.workspaces[1]] });
  const result = resolveWorkspace({ allowed: ['PL'], active: { role: 'RES', projectId: 4 }, list: onlyResearcher, accountRole: 'PL', userId: 9, store: memoryStore() });
  assert.deepEqual(result, { active: { role: 'PL', projectId: null } });
});

test('the remembered workspace of a role wins over its first project', () => {
  const store = memoryStore();
  const two = workspaceList({ workspaces: [
    { project_id: 4, code: 'RP-A', role_slug: 'researcher', role_label: 'Researcher', past: false },
    { project_id: 5, code: 'RP-B', role_slug: 'researcher', role_label: 'Researcher', past: false },
  ] });
  rememberWorkspace(9, findWorkspace(two, 5), store);
  assert.deepEqual(resolveWorkspace({ allowed: ['RES'], active: { role: 'PL', projectId: null }, list: two, accountRole: 'PL', userId: 9, store }), { active: { role: 'RES', projectId: 5 } });
});

test('active states compare by role and project; a stale one is not valid', () => {
  assert.ok(sameActive({ role: 'RES', projectId: 4 }, { role: 'RES', projectId: '4' }));
  assert.equal(sameActive({ role: 'RES', projectId: 4 }, { role: 'PL', projectId: 4 }), false);
  assert.ok(validActive({ role: 'RES', projectId: 4 }, 'PL', list));
  assert.ok(validActive({ role: 'PL', projectId: null }, 'PL', list));
  assert.equal(validActive({ role: 'RA', projectId: null }, 'PL', list), false);
  assert.equal(validActive({ role: 'PL', projectId: 4 }, 'PL', list), false, 'one role per project: 4 is a Researcher project');
});
