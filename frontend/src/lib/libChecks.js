// Display helpers for the LIB review (Program Leader) and the LIB submit
// dialog (Project Leader). Display only: the server decides can_submit and
// whether a LIB can be approved; these only show the figures it already sent.

/**
 * One check tile: a value against its target. Null when the target is not
 * available (the tile is then hidden, never guessed).
 * state: 'match' | 'off'; `status` is the text shown under the value.
 */
export function checkTile(label, value, target, formatPeso) {
  if (target == null || !(Number(target) > 0)) return null;
  const amount = Number(value) || 0;
  const difference = Math.round((amount - Number(target)) * 100) / 100;
  const match = Math.abs(difference) < 0.005;
  return {
    label,
    value: formatPeso(amount),
    target: formatPeso(Number(target)),
    state: match ? 'match' : 'off',
    status: match ? '✓ Matches' : `✗ Off by ${formatPeso(Math.abs(difference))}`,
  };
}

/**
 * The two tiles: "{funder} vs MOA grant" and "Allocated vs total budget"
 * (funder + counterpart against the project's total budget). Missing
 * targets drop their tile.
 */
export function libCheckTiles({ funder, funderTotal, grant, allocated, totalBudget }, formatPeso) {
  return [
    checkTile(`${funder || 'Funder'} vs MOA grant`, funderTotal, grant, formatPeso),
    checkTile('Allocated vs total budget', allocated, totalBudget, formatPeso),
  ].filter(Boolean);
}

/** Every line item of an expense group, sub-groups included (Form B order). */
function groupItems(group) {
  return [
    ...(group.items ?? []),
    ...(group.subgroups ?? []).flatMap((sub) => sub.items ?? []),
  ];
}

/**
 * The compact Form B summary: one row per section (PS, MOOE) and one per
 * expense group under it, with its item count and line items. Groups of the
 * same name under Direct and Indirect cost stay separate rows (keyed by
 * section, cost type and name). `itemCount` is the number of line items.
 */
export function formBSummary(formB) {
  const sections = (formB?.sections ?? []).map((section) => ({
    key: section.type,
    type: section.type,
    label: section.label,
    totals: section.subtotal ?? {},
    groups: (section.cost_types ?? []).flatMap((cost) => (cost.groups ?? []).map((group) => {
      const items = groupItems(group);
      return {
        key: `${section.type}|${cost.cost_type}|${group.name}`,
        name: group.name,
        count: items.length,
        totals: group.subtotal ?? {},
        items,
      };
    })),
  }));
  const itemCount = sections.reduce((sum, section) => sum + section.groups.reduce((n, group) => n + group.count, 0), 0);
  return { sections, itemCount, grandTotal: formB?.grand_total ?? null };
}

/** Expand / collapse one group: a new Set with `key` toggled (all start collapsed). */
export function toggleGroup(open, key) {
  const next = new Set(open);
  if (next.has(key)) next.delete(key); else next.add(key);
  return next;
}

/** "Honoraria · 4 items". */
export function groupLabel(group) {
  return `${group.name} · ${group.count} ${group.count === 1 ? 'item' : 'items'}`;
}

/** A peso amount, or "—" for zero (and missing) amounts. */
export function amountOrDash(value, formatPeso) {
  const n = Number(value) || 0;
  return Math.abs(n) < 0.005 ? '—' : formatPeso(n);
}

/** Section totals by type ("PS", "MOOE") from form_b.sections. */
export function sectionTotal(formB, type) {
  const section = (formB?.sections ?? []).find((row) => row.type === type);
  return Number(section?.subtotal?.total) || 0;
}

/** "today", "yesterday", "3 days ago" since an ISO timestamp (never negative). */
export function relativeDays(since, now = Date.now()) {
  if (!since) return '';
  const start = new Date(since).getTime();
  if (Number.isNaN(start)) return '';
  const days = Math.max(0, Math.floor((now - start) / 86400000));
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${days} days ago`;
}

/** The Program Leader's read-only Form B: the project page's Form B card. */
export function fullFormBPath(projectId) {
  return `/program-projects/${projectId}#form-b`;
}
