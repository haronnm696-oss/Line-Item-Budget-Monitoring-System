import client from './client';
import { ENDPOINTS } from './endpoints';

/**
 * Program-wide dashboard payload for the authenticated Program Leader.
 * `funder` is a funding agency id or acronym; empty means all projects.
 */
export async function fetchProgramOverview(funder = '') {
  const response = await client.get(ENDPOINTS.programOverview, {
    params: funder ? { funder } : undefined,
  });
  return response.data;
}

function cleanParams(params) {
  return Object.fromEntries(
    Object.entries(params).filter(([, value]) => value !== '' && value != null && value !== false)
  );
}

/**
 * Projects page rows plus a summary for the same filters. Built by the same
 * backend code as the overview, so spent %, health and totals always match.
 * Filters: q, status, funder, leader, year, risk, sort, dir.
 */
export async function fetchProgramProjects(params = {}) {
  const response = await client.get(ENDPOINTS.programProjects, { params: cleanParams(params) });
  return response.data;
}

/** CSV of the filtered projects list, built by the backend (same columns as the page's PDF). */
export async function downloadProgramProjectsCsv(params = {}) {
  const response = await client.get(ENDPOINTS.programProjectsExport, {
    params: cleanParams(params),
    responseType: 'blob',
  });
  const disposition = response.headers?.['content-disposition'] ?? '';
  const match = /filename="?([^";]+)"?/i.exec(disposition);
  return { blob: response.data, filename: match?.[1] ?? 'program-projects.csv' };
}

/** Read-only project detail: header, line items, tranches, expenses, team, activity. */
export async function fetchProgramProject(id) {
  const response = await client.get(ENDPOINTS.programProject(id));
  return response.data;
}

/**
 * Audit log page (read-only): readable entries, 50 per page, newest first.
 * Filters: q (search, on the server), action, project, user, from, to
 * (Philippine dates), page.
 */
export async function fetchProgramAudit(params = {}, { signal } = {}) {
  const response = await client.get(ENDPOINTS.programAudit, {
    signal,
    params: Object.fromEntries(Object.entries(params).filter(([, value]) => value !== '' && value != null)),
  });
  return response.data;
}

/**
 * Approval workspace, filtered by tab, type, project and funder.
 */
export async function fetchProgramApprovals(params = {}, { signal } = {}) {
  const response = await client.get(ENDPOINTS.programApprovals, {
    signal,
    params: Object.fromEntries(
      Object.entries(params).filter(([, value]) => value !== '' && value != null && value !== 'all')
    ),
  });
  return response.data;
}

/** One approval request with history, type-specific figures and attachments (review panel). */
export async function fetchApprovalDetail(id, { signal } = {}) {
  const response = await client.get(ENDPOINTS.approvalDetail(id), { signal });
  return response.data;
}

/**
 * Record an approval decision: "approved", or "returned" with remarks (the
 * reason; the backend enforces it as well). A returned request goes back
 * to its maker to edit and resubmit, or withdraw.
 */
export async function decideApproval(id, { decision, remarks = '' }) {
  const response = await client.post(ENDPOINTS.programDecision(id), {
    decision,
    remarks: remarks || null,
  });
  return response.data;
}

export async function fetchPendingRegistrations() {
  const response = await client.get(ENDPOINTS.programRegistrations);
  return response.data;
}

/** Pending count only, for the "Users and roles" menu badge. */
export async function fetchRegistrationCount() {
  const response = await client.get(ENDPOINTS.programRegistrationCount);
  return response.data;
}

/**
 * Approve (account role plus optional project assignments, saved together)
 * or reject (remarks required). assignments: [{ project_id, role }].
 * A request with requested_role (chosen on Create account) is approved with
 * that role: send no role. Older requests (requested_role null) need one.
 */
export async function decideRegistration(id, { decision, role = '', remarks = '', assignments = [] }) {
  const response = await client.post(ENDPOINTS.programRegistrationDecision(id), {
    decision,
    role: role || null,
    remarks: remarks || null,
    ...(decision === 'approved' && assignments.length ? { assignments } : {}),
  });
  return response.data;
}

/**
 * Users and roles: one row per person, 25 per page.
 * Filters: q (name or employee ID), role, project, status (active by
 * default, inactive, all), user (focus), page.
 */
export async function fetchProgramUsers(params = {}, { signal } = {}) {
  const response = await client.get(ENDPOINTS.programUsers, {
    signal,
    params: Object.fromEntries(Object.entries(params).filter(([, value]) => value !== '' && value != null)),
  });
  return response.data;
}

/** Edit name, position/office, email and employee ID. */
export async function updateProgramUserDetails(id, payload) {
  const response = await client.patch(ENDPOINTS.programUser(id), payload);
  return response.data;
}

export async function createProgramUser(payload) {
  const response = await client.post(ENDPOINTS.programUsers, payload);
  return response.data;
}

export async function updateProgramUserStatus(id, payload) {
  const response = await client.patch(ENDPOINTS.programUserStatus(id), payload);
  return response.data;
}

export async function updateProgramUserRole(id, payload) {
  const response = await client.patch(ENDPOINTS.programUserRole(id), payload);
  return response.data;
}

/**
 * Transfer Program Leader role to an active account ({ user_id, password }).
 * The caller is deactivated and signed out by the server.
 */
export async function transferProgramLeader(payload) {
  const response = await client.post(ENDPOINTS.programTransferLeader, payload);
  return response.data;
}

export async function assignToProject(payload) {
  const response = await client.post(ENDPOINTS.programAssignments, payload);
  return response.data;
}

/**
 * "Fix": set the person's role on the project to their account role (the
 * only role a project row may hold). No role is sent.
 */
export async function fixProjectAssignment(userId, projectId, reason = null) {
  const response = await client.patch(ENDPOINTS.programAssignment(userId, projectId), { reason });
  return response.data;
}

export async function removeProjectAssignment(userId, projectId, reason = null) {
  const response = await client.delete(ENDPOINTS.programAssignment(userId, projectId), { data: { reason } });
  return response.data;
}
