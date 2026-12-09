import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ASSIGN_REQUIRED, ASSIGN_ROLE_OPTIONS, ASSIGN_ROLE_REQUIRED, NO_PROJECTS_LEFT, alreadyOnParts, alreadyOnText, assignFormReducer, assignRole, assignSubmission,
  canAssignTo, initialAssignForm, projectChoices,
} from './assignForm.js';

const users = [{ id: 7, name: 'Papaw Dianalan', role_slug: 'researcher', role_label: 'Researcher' }];

// The production report: user, project (and role) all selected, yet
// "User, project and role are all required." was shown. The message came
// from an earlier failed attempt and the form kept it while closed.
test('the required message from an earlier attempt does not survive a reopen or a change', () => {
  let state = initialAssignForm(7);
  const first = assignSubmission(state, users); // project missing
  assert.equal(first.error, ASSIGN_REQUIRED);
  state = assignFormReducer(state, { type: 'invalid', error: first.error });

  // Reopened for the same person: clean.
  const reopened = assignFormReducer(state, { type: 'open', userId: 7 });
  assert.deepEqual(reopened, { userId: '7', projectId: '', role: '', error: '' });

  // Or, still open, the next choice clears it.
  const changed = assignFormReducer(state, { type: 'change', field: 'projectId', value: 3 });
  assert.equal(changed.error, '');
});

test('the role starts as the account role and goes in the payload', () => {
  let state = initialAssignForm('');
  state = assignFormReducer(state, { type: 'change', field: 'userId', value: '7' });
  state = assignFormReducer(state, { type: 'change', field: 'projectId', value: 3 });
  assert.equal(assignRole(state, users[0]), 'researcher');
  assert.deepEqual(assignSubmission(state, users), { payload: { user_id: 7, project_id: 3, role: 'researcher' } });
});

test('another role can be chosen for this project; choosing another person resets it', () => {
  let state = assignFormReducer(initialAssignForm(7, 3), { type: 'change', field: 'role', value: 'finance-admin' });
  assert.deepEqual(assignSubmission(state, users), { payload: { user_id: 7, project_id: 3, role: 'finance-admin' } });
  // The same person again keeps it; another person goes back to their account role.
  assert.equal(assignFormReducer(state, { type: 'change', field: 'userId', value: '7' }).role, 'finance-admin');
  state = assignFormReducer(state, { type: 'change', field: 'userId', value: '8' });
  assert.equal(state.role, '');
});

test('the role options: the four project roles in order, never Program Leader', () => {
  assert.deepEqual(ASSIGN_ROLE_OPTIONS.map((option) => option.label), ['Project Leader', 'Researcher', 'Research Assistant', 'Finance/Admin Staff']);
  // A person whose account role cannot go on a project must choose one.
  const odd = [{ id: 5, role_slug: 'program-leader' }];
  assert.equal(assignSubmission({ userId: '5', projectId: '3', role: '' }, odd).error, ASSIGN_ROLE_REQUIRED);
});

test('ids match whether they arrive as numbers or strings', () => {
  const state = { userId: '7', projectId: '3', role: '', error: '' };
  assert.ok(assignSubmission(state, [{ id: '7', role_slug: 'researcher', role_label: 'Researcher' }]).payload);
  assert.ok(assignSubmission({ ...state, userId: 7 }, users).payload);
});

test('"Already on" names each project and the role there', () => {
  const person = { assignments: [
    { project_id: 1, project_code: 'RP-2026-101', role_label: 'Project Leader' },
    { project_id: 4, project_code: 'RP-2026-104', role_label: 'Researcher' },
  ] };
  assert.equal(alreadyOnText(person), 'Already on: RP-2026-101 as Project Leader · RP-2026-104 as Researcher');
  // The modal puts each part in its own no-wrap span.
  assert.deepEqual(alreadyOnParts(person), ['RP-2026-101 as Project Leader', 'RP-2026-104 as Researcher']);
  assert.deepEqual(alreadyOnParts(null), []);
  assert.equal(alreadyOnText({ assignments: [] }), '');
  assert.equal(alreadyOnText(null), '');
});

test('missing user or project is reported, unknown user too', () => {
  assert.equal(assignSubmission({ userId: '', projectId: '3' }, users).error, ASSIGN_REQUIRED);
  assert.equal(assignSubmission({ userId: '7', projectId: '' }, users).error, ASSIGN_REQUIRED);
  assert.match(assignSubmission({ userId: '99', projectId: '3' }, users).error, /cannot be assigned/);
});

test('Add member on a project page: the project is preselected, the user is chosen', () => {
  let state = initialAssignForm('', 12);
  assert.deepEqual(state, { userId: '', projectId: '12', role: '', error: '' });
  assert.equal(assignSubmission(state, users).error, ASSIGN_REQUIRED);
  state = assignFormReducer(state, { type: 'change', field: 'userId', value: 7 });
  assert.deepEqual(assignSubmission(state, users), { payload: { user_id: 7, project_id: 12, role: 'researcher' } });
  assert.deepEqual(assignFormReducer(state, { type: 'open', projectId: 12 }), { userId: '', projectId: '12', role: '', error: '' });
});

const projects = [
  { id: 1, title: 'Urban Mobility', code: 'UM', status: 'Ongoing', leader: { id: 40, name: 'Norhaya Ali' } },
  { id: 2, title: 'Goat Value Chain', code: 'GV', status: 'Planning', leader: null },
  { id: 3, title: 'Old Study', code: 'OS', status: 'Completed', leader: null },
];

test('the options leave out projects the person is already on', () => {
  const assistant = { id: 7, role_slug: 'research-assistant', project_ids: [2] };
  const choices = projectChoices(projects, assistant);
  assert.deepEqual(choices.map((project) => project.id), [1]);
  // Not a Project Leader: a project with a leader is open to them.
  assert.equal(choices[0].disabled, false);
  assert.equal(choices[0].reason, '');
});

test('for a Project Leader, a project that already has a leader is greyed out with the reason', () => {
  const leader = { id: 41, role_slug: 'project-leader', project_ids: [] };
  const [taken, open] = projectChoices(projects, leader);
  assert.equal(taken.disabled, true);
  assert.equal(taken.reason, 'Already led by Norhaya Ali. A project has one Project Leader.');
  assert.equal(open.disabled, false);
  const users = [{ ...leader, role_label: 'Project Leader' }];
  assert.equal(assignSubmission({ userId: '41', projectId: '1' }, users, projects).error, taken.reason);
  assert.deepEqual(assignSubmission({ userId: '41', projectId: '2' }, users, projects), { payload: { user_id: 41, project_id: 2, role: 'project-leader' } });
});

test('the leader checks follow the role chosen for this project, not the account role', () => {
  // A Researcher account made Project Leader here: the project with a leader is greyed out.
  const researcher = { id: 50, name: 'Amina Lao', role_slug: 'researcher', project_ids: [] };
  assert.equal(projectChoices(projects, researcher, 'project-leader')[0].disabled, true);
  // A Project Leader account added as Researcher: no leader check.
  const leader = { id: 41, name: 'Dr. Lead', role_slug: 'project-leader', project_ids: [] };
  assert.equal(projectChoices(projects, leader, 'researcher')[0].disabled, false);
});

test('as Project Leader, a person who leads another active project cannot lead a second one', () => {
  const leader = {
    id: 41, name: 'Dr. Lead', role_slug: 'project-leader', project_ids: [9],
    assignments: [{ project_id: 9, project_code: 'RP-2026-109', role_slug: 'project-leader', role_label: 'Project Leader', active: true }],
  };
  const choices = projectChoices(projects, leader, 'project-leader');
  assert.ok(choices.every((project) => project.disabled));
  assert.equal(choices[1].reason, 'Dr. Lead already leads RP-2026-109. A Project Leader leads one active project at a time.');
  // As Researcher on another project: allowed.
  assert.ok(projectChoices(projects, leader, 'researcher').every((project) => !project.disabled));
  // A completed project they led does not count.
  const past = { ...leader, assignments: [{ ...leader.assignments[0], active: false }] };
  assert.equal(projectChoices(projects, past, 'project-leader')[1].disabled, false);
});

test('a project the person leads is left out, not greyed out', () => {
  const choices = projectChoices(projects, { id: 40, role_slug: 'project-leader', project_ids: [1] });
  assert.deepEqual(choices.map((project) => project.id), [2]);
});

test('with no project left, the dialog says so and a submit is refused', () => {
  const person = { id: 7, role_slug: 'researcher', role_label: 'Researcher', project_ids: [1, 2] };
  assert.deepEqual(projectChoices(projects, person), []);
  // Add member: the one project of the page, and the person is already on it.
  assert.equal(assignSubmission({ userId: '7', projectId: '1' }, [person], [projects[0]]).error, NO_PROJECTS_LEFT);
  assert.equal(NO_PROJECTS_LEFT, 'No other projects to add.');
});

test('with no person chosen, every active project is listed', () => {
  assert.deepEqual(projectChoices(projects, null).map((project) => [project.id, project.disabled]), [[1, false], [2, false]]);
});

test('only Ongoing and Planning projects take new members', () => {
  assert.equal(canAssignTo({ status: 'Ongoing' }), true);
  assert.equal(canAssignTo({ status: 'Planning' }), true);
  assert.equal(canAssignTo({ status: 'Completed' }), false);
  assert.equal(canAssignTo(null), false);
});
