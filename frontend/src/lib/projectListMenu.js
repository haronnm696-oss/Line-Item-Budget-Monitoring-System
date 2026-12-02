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
    ...(onEdit ? [{ key: 'edit', label: 'Edit details', onSelect: onEdit, icon: 'pencil', divider: true }] : []),
    { key: 'form-b', label: 'Export Form B', to: `/program-reports?project=${encodeURIComponent(project.code ?? '')}&report=form-b&format=pdf` },
    { key: 'approvals', label: 'View approvals', to: `/program-approvals?project=${id}` },
    { key: 'audit', label: 'View audit log', to: `/program-audit?project=${id}` },
  ];
}

export const PROJECT_DETAILS_SAVED = '✓ Project details saved.';
