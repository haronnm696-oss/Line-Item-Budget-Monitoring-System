/*
 * The header's "← Back" button (layouts/RoleShell.jsx), for every role.
 *
 * React Router numbers each history entry it creates (`history.state.idx`).
 * The shell remembers the number of the entry it first opened on: a page
 * opened from a link, after sign-in or after a reload starts there. Back
 * goes one page back only while the current entry is later than that one,
 * so it never leaves the app or returns to the sign-in page; otherwise it
 * opens the role's Overview.
 */

/** The history entry number React Router stored, or null outside the router. */
export function historyIndex(state) {
  const idx = state?.idx;
  return Number.isInteger(idx) ? idx : null;
}

/** The role's Overview: the first sidebar item ("Overview" for every role). */
export function overviewPath(navGroups) {
  return navGroups?.[0]?.items?.[0]?.to ?? null;
}

/** Hidden on the role's Overview page itself. */
export function showBackButton(pathname, overview) {
  if (!overview) return false;
  return pathname !== overview && pathname !== `${overview}/`;
}

/**
 * Where Back goes: -1 (one page back in the app) when there is an earlier
 * in-app page, else the Overview path.
 */
export function backTarget({ index, entryIndex, overview }) {
  if (index != null && entryIndex != null && index > entryIndex) return -1;
  return overview;
}
