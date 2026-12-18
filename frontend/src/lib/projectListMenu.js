/**
 * The ⋯ menu of a row on the Program Leader's Projects list. An item is a
 * link (`to`, optional `state`) or an action (`onSelect`); `icon` names a
 * small inline icon and `divider` draws a line under the item.
 */
export function projectListMenuItems(project, { detailState = null, onEdit = null } = {}) {
  const id = project.id;
  return [
    { key: 'view', label: 'View details', to: `/program-projects/${id}`, state: detailState },
    // Opens the same Edit project details dialog as the project page, on the list.
    // Not for an archived project: it is read-only (lib/projectArchive.js).
    ...(onEdit && !project.archived ? [{ key: 'edit', label: 'Edit details', onSelect: onEdit, icon: 'pencil', divider: true }] : []),
    { key: 'form-b', label: 'Export Form B', to: `/program-reports?project=${encodeURIComponent(project.code ?? '')}&report=form-b&format=pdf` },
    { key: 'approvals', label: 'View approvals', to: `/program-approvals?project=${id}` },
    { key: 'audit', label: 'View audit log', to: `/program-audit?project=${id}` },
  ];
}

export const PROJECT_DETAILS_SAVED = '✓ Project details saved.';
/** How long the saved notice stays before it goes away by itself. */
export const SAVED_NOTICE_MS = 4000;

const MENU_GAP = 4; // between the ⋯ button and the menu
const VIEWPORT_MARGIN = 8; // kept free at the window's edges

/**
 * Where the fixed ⋯ menu goes, from the button's rect and the menu's real
 * height: below the button when it fits, else above when there is more room
 * there. If it fits neither way it gets a max height and scrolls, so the
 * last item is never cut off. Numbers are pixels.
 */
export function menuPlacement({ rect, menuHeight, viewportWidth, viewportHeight }) {
  const right = Math.max(VIEWPORT_MARGIN, viewportWidth - rect.right);
  const below = viewportHeight - rect.bottom - MENU_GAP - VIEWPORT_MARGIN;
  const above = rect.top - MENU_GAP - VIEWPORT_MARGIN;
  const openUp = menuHeight > below && above > below;
  const room = Math.max(0, openUp ? above : below);
  return {
    right,
    ...(openUp
      ? { bottom: viewportHeight - rect.top + MENU_GAP, transformOrigin: 'bottom right' }
      : { top: rect.bottom + MENU_GAP }),
    ...(menuHeight > room ? { maxHeight: room, overflowY: 'auto' } : {}),
  };
}
