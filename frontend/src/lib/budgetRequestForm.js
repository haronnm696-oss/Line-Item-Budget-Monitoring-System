/**
 * Budget request form helpers (Project Leader): status labels, the values
 * an "Edit and resubmit" form starts from, and the request body.
 */

import { moneyNumber, moneyText } from './moneyInput.js';

/** Row status -> label. A legacy "rejected" is a returned request. */
export const REQUEST_STATUS = {
  pending: 'Pending',
  approved: 'Approved',
  returned: 'Returned',
  withdrawn: 'Withdrawn',
  rejected: 'Returned',
};

export function statusLabel(status) {
  return REQUEST_STATUS[status] ?? status;
}

const text = (value) => (value == null ? '' : String(value));

/** Form values for a new request (`initial` from ?new=&tranche=) or a returned one (`edit` from the row). */
export function initialForm(edit = null, initial = {}) {
  if (edit) {
    return {
      type: edit.type ?? 'fund_release',
      trancheId: text(edit.project_tranche_id),
      fromId: text(edit.from_lib_category_id),
      toId: text(edit.to_lib_category_id),
      fundingSource: edit.funding_source || 'funder',
      amount: moneyText(edit.amount),
      title: edit.type === 'liquidation' ? text(edit.title) : '',
      justification: text(edit.justification),
    };
  }
  return {
    type: initial.type ?? 'fund_release',
    trancheId: text(initial.trancheId),
    fromId: '',
    toId: '',
    fundingSource: 'funder',
    amount: '',
    title: '',
    justification: '',
  };
}

/** Request body for the form's type (the type itself is added on create only). */
export function requestFields(form) {
  const fields = { justification: form.justification.trim() };
  if (form.type === 'fund_release') fields.project_tranche_id = Number(form.trancheId);
  if (form.type === 'realignment') {
    Object.assign(fields, {
      from_lib_category_id: Number(form.fromId),
      to_lib_category_id: Number(form.toId),
      amount: moneyNumber(form.amount),
      // Realignment moves money within one source (funder by default).
      funding_source: form.fundingSource || 'funder',
    });
  }
  if (form.type === 'liquidation') {
    Object.assign(fields, { amount: moneyNumber(form.amount), title: form.title.trim(), project_tranche_id: form.trancheId || '' });
  }
  fields.document_type = form.type === 'liquidation' ? 'receipt' : 'other';
  return fields;
}

/** Tranche ids held by another pending fund release request (`exceptId` is the request being edited). */
export function pendingTrancheIds(requests, exceptId = null) {
  return new Set((requests ?? [])
    .filter((row) => row.type === 'fund_release' && row.status === 'pending' && String(row.id) !== String(exceptId ?? ''))
    .map((row) => String(row.project_tranche_id)));
}

/** Documents the request will have: kept existing ones plus new files. */
export function documentsAfter(existing, removeIds, newFiles) {
  const removed = new Set((removeIds ?? []).map(String));
  return (existing ?? []).filter((doc) => !removed.has(String(doc.id))).length + (newFiles?.length ?? 0);
}

export const NO_RELEASES_TEXT = 'No releases scheduled yet. Ask the Program Leader to add them.';

/**
 * The Release field of the request dialog, from the project's releases
 * (GET /api/projects/:id/tranches `items`). `state`:
 *   'loading' | 'error' | 'none' (no releases scheduled) |
 *   'all-released' (releases exist, every one released) | 'some'.
 * "All released" is said only when releases exist and all are released.
 */
export function releaseField(items, { loading = false, failed = false } = {}) {
  const releases = Array.isArray(items) ? items : [];
  const unreleased = releases.filter((release) => !release.is_released);
  if (loading) return { state: 'loading', placeholder: 'Loading…', releases, unreleased };
  if (failed) return { state: 'error', placeholder: 'Could not load the releases', releases, unreleased };
  if (releases.length === 0) return { state: 'none', placeholder: NO_RELEASES_TEXT, releases, unreleased };
  if (unreleased.length === 0) return { state: 'all-released', placeholder: 'All released', releases, unreleased };
  return { state: 'some', placeholder: 'Choose a release', releases, unreleased };
}

export const LIQUIDATION_RELEASE_REQUIRED = 'Choose the release this liquidation is for.';

/**
 * Once at least one release has been released, a liquidation must name its
 * release (the server checks the same). Before that it stays optional.
 */
export function liquidationNeedsRelease(field) {
  return (field?.releases ?? []).some((release) => release.is_released);
}

/** With no releases scheduled, a fund release or a liquidation cannot be sent (a realignment can). */
export function releaseBlocksSend(type, field) {
  return field.state === 'none' && (type === 'fund_release' || type === 'liquidation');
}
