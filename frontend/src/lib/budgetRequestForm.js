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

/**
 * Fund release options: releases go out in order, so only the next
 * unreleased release can be requested (the server refuses the others:
 * "Release N must be released first."). `unreleased` is in the server's
 * order (GET /tranches lists by planned date, ProjectTranche::sortByPlannedDate),
 * so the first one is next. Each later one is disabled and carries
 * `afterText` " (after Release N)", N being the next release's name.
 */
export function fundReleaseOptions(unreleased) {
  const list = Array.isArray(unreleased) ? unreleased : [];
  const next = list[0] ?? null;
  return list.map((release) => {
    const isNext = release === next;
    return { ...release, isNext, afterText: isNext ? '' : ` (after ${next.name})` };
  });
}

export const LIQUIDATION_RELEASE_REQUIRED = 'Choose the release this liquidation is for.';

/** The server's message (BudgetRequestService::NOTHING_RELEASED). */
export const NOTHING_RELEASED_TEXT = 'Nothing has been released yet, so there is nothing to liquidate.';

/** True when at least one release of the field has been released. */
export function hasReleasedRelease(field) {
  return (field?.releases ?? []).some((release) => release.is_released);
}

/**
 * A liquidation always names a released release (the server checks the
 * same), so it waits until something is released. A fund release waits
 * until releases are scheduled. A realignment never waits. Nothing is said
 * while the list is loading or failed to load (it has its own message).
 */
export function liquidationNeedsRelease(field) {
  return field?.state !== 'loading' && field?.state !== 'error' && !hasReleasedRelease(field);
}

/** The message that keeps this type from being sent, or null. */
export function releaseBlockText(type, field) {
  if (type === 'fund_release' && field?.state === 'none') return NO_RELEASES_TEXT;
  if (type === 'liquidation' && liquidationNeedsRelease(field)) return NOTHING_RELEASED_TEXT;
  return null;
}

/** True when the release list keeps this type from being sent (see releaseBlockText). */
export function releaseBlocksSend(type, field) {
  return releaseBlockText(type, field) !== null;
}

const LIQUIDATION_SUFFIX = { pending: ' (liquidation pending)', approved: ' (liquidated)' };

/**
 * The liquidation Release options: released releases only (items from
 * GET /api/projects/:id/tranches). A release with a pending or approved
 * liquidation (`liquidation_status`) is disabled with a suffix, except
 * `ownTrancheId`, the release of the returned liquidation being edited.
 *
 * @returns {Array<object & {disabled: boolean, suffix: string}>}
 */
export function liquidationReleaseOptions(items, ownTrancheId = null) {
  const own = ownTrancheId == null || ownTrancheId === '' ? null : String(ownTrancheId);
  return (Array.isArray(items) ? items : [])
    .filter((release) => release.is_released)
    .map((release) => {
      const status = String(release.id) === own ? null : (release.liquidation_status ?? null);
      return { ...release, disabled: Boolean(LIQUIDATION_SUFFIX[status]), suffix: LIQUIDATION_SUFFIX[status] ?? '' };
    });
}

const releasePeso = (release) => `₱${moneyText(Number(release.amount) || 0)}`;

/** "Release 1: ₱250,000.00", shown under the amount; '' with no release chosen. */
export function liquidationAmountHint(release) {
  return release ? `${release.name}: ${releasePeso(release)}` : '';
}

/** The server's message when the amount is more than the chosen release, else null. */
export function liquidationAmountError(amount, release) {
  if (!release) return null;
  const value = moneyNumber(amount);
  const limit = Math.round((Number(release.amount) || 0) * 100) / 100;
  return value > limit ? `The liquidation amount cannot be more than ${release.name} (${releasePeso(release)}).` : null;
}

/** The server's message for a release that already has a pending or approved liquidation. */
export function liquidationTakenText(release) {
  return `${release.name} already has a pending or approved liquidation.`;
}
