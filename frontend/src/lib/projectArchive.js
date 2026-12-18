// Archive / Restore a project (Program Leader; backend ProjectArchiveService).
//
// Only a Completed or Terminated project with nothing pending can be
// archived. An archived project is read-only for every role: it leaves the
// active lists, the workspace switcher and the dashboards, and stays in the
// Projects page's "Archived" filter, the Reports, its List of disbursements
// and the audit log. Restore brings it back. Projects are never deleted.
//
// Both actions need a double confirmation: step 1 says what happens, step 2
// names the project and asks once more. Kept free of JSX and React so it can
// be unit-tested.

/** True when the API row (project, lifecycle or workspace) is archived. */
export function isArchived(row) {
  return Boolean(row?.archived);
}

/** The list without archived rows (pickers, switcher): the server leaves them out too. */
export function withoutArchived(list) {
  return (Array.isArray(list) ? list : []).filter((row) => !isArchived(row));
}

const ARCHIVABLE = ['completed', 'terminated'];

/**
 * "Archive project" / "Restore project" menu items (lifecycle.actions). A
 * Completed or Terminated project that cannot be archived yet (something is
 * pending) shows Archive disabled, with the server's reason.
 */
export function archiveMenuItems(lifecycle) {
  const actions = lifecycle?.actions ?? {};
  const items = [];
  if (actions.restore) items.push({ key: 'restore', label: 'Restore project' });
  if (actions.archive) {
    items.push({ key: 'archive', label: 'Archive project' });
  } else if (!isArchived(lifecycle) && ARCHIVABLE.includes(lifecycle?.status_key) && lifecycle?.archive_blocker) {
    items.push({ key: 'archive', label: 'Archive project', disabled: true, note: lifecycle.archive_blocker });
  }
  return items;
}

/** "RP-2026-101 · Coastal survey" (falls back to whichever part exists). */
export function projectName(project) {
  return [project?.code, project?.title].filter(Boolean).join(' · ') || 'this project';
}

/**
 * The two confirmation steps of Archive or Restore. Each step has a title,
 * body lines and the button label; the last step's button saves.
 */
export function archiveSteps(kind, project) {
  const name = projectName(project);
  if (kind === 'restore') {
    return [
      {
        title: 'Restore project',
        lines: [
          'Restoring puts the project back in the active lists, the workspace switcher and the dashboards.',
          'Its records can be changed again, and its status stays as it is (for example Completed).',
        ],
        confirmLabel: 'Continue',
      },
      {
        title: 'Confirm restore',
        lines: [`Restore ${name}? This is recorded in the audit log.`],
        confirmLabel: 'Restore project',
        busyLabel: 'Restoring…',
      },
    ];
  }
  return [
    {
      title: 'Archive project',
      lines: [
        'Archiving hides the project from the active lists, the workspace switcher and the dashboards.',
        'Every record of the project becomes read-only. It stays in Projects > Archived, the Reports, its List of disbursements and the audit log.',
        'Nothing is deleted, and you can restore it later.',
      ],
      confirmLabel: 'Continue',
    },
    {
      title: 'Confirm archive',
      lines: [`Archive ${name}? This is recorded in the audit log.`],
      confirmLabel: 'Archive project',
      busyLabel: 'Archiving…',
    },
  ];
}

/** The read-only banner on an archived project's page. */
export function archivedNote(lifecycle, formatDate) {
  if (!isArchived(lifecycle)) return null;
  const when = lifecycle.archived_at ? ` on ${formatDate(lifecycle.archived_at)}` : '';
  const who = lifecycle.archived_by ? ` by ${lifecycle.archived_by}` : '';
  return `Archived${when}${who}. This project is read-only; restore it to make changes.`;
}

/** A project option in the Reports picker: archived ones say so. */
export function reportProjectLabel(project) {
  const base = `${project?.title ?? ''} (${project?.code ?? ''})`;
  return isArchived(project) ? `${base} · Archived` : base;
}

/** The Projects page's Archived toggle label: "Archived · 3". */
export function archivedFilterLabel(count) {
  return `Archived · ${Number(count) || 0}`;
}
