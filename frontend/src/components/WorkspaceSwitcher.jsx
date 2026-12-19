import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { switcherCode, switcherLabel, workspaceGroups } from '../lib/workspaces';
import ActionMenu from './ActionMenu';

const Chevron = (
  <svg className="ws-switch-caret" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d="M6 9l6 6 6-6" />
  </svg>
);

// Shown instead of the code on phones (390px), where the button is icon-size.
const FolderIcon = (
  <svg className="ws-switch-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.4l2 2h8.6A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" />
    <path d="M14 13.5l2 2 2-2" />
  </svg>
);

/** One menu row: code (bold), title (ellipsis) and the role pill on the right. */
function WorkspaceOption({ workspace }) {
  return (
    <span className="ws-option">
      <span className="ws-option-text">
        <b>{workspace.code}</b> <span className="ws-option-title">{workspace.title}</span>
      </span>
      <span className={`pu-role ${workspace.role_slug}`}>{workspace.role_label}</span>
    </span>
  );
}

/**
 * The project switcher right of the greeting in the top bar (lib/workspaces.js: one
 * account, many projects, a role per project). The project header's H1
 * already names the project, so the bar does not repeat it:
 *  - one project (one role) and working in it: nothing;
 *  - several: a small button with the code only ("RP-2026-101 ▾"; its
 *    aria-label names the title and role), opening the menu with every
 *    project's whole title and role. On phones it is icon-size.
 * The account role stays under the user's name at the right. Choosing a
 * workspace opens its role's home with ?project= and remembers it. Only
 * projects already assigned are listed: nothing here adds a project or
 * changes a role (the Program Leader does that in Users and roles). It
 * sits beside the greeting, never in its place; the Program Leader
 * (program-wide) has no workspaces, so only the greeting.
 */
export default function WorkspaceSwitcher() {
  const { workspaces, workspace, roleInfo, switchWorkspace } = useAuth();
  const navigate = useNavigate();

  if (!workspaces?.length) return null;

  // One workspace, and working in it: nothing to switch to.
  // (Working in the account role with no project yet keeps the menu, so
  // that one project can still be opened.)
  if (workspaces.length === 1 && workspace) return null;

  const { current, past } = workspaceGroups(workspaces);
  const option = (row) => ({
    key: `${row.project_id}`,
    checked: Boolean(workspace) && String(workspace.project_id) === String(row.project_id),
    title: `${row.code} · ${row.title} · ${row.role_label}`,
    label: <WorkspaceOption workspace={row} />,
    onSelect: () => navigate(switchWorkspace(row)),
  });

  return (
    <ActionMenu
      fixed
      buttonClassName="ws-switch-btn"
      buttonLabel={switcherLabel(workspace, roleInfo?.label)}
      buttonContent={(
        <>
          {FolderIcon}
          <b className="ws-switch-code">{switcherCode(workspace)}</b>
          {Chevron}
        </>
      )}
      menuLabel="Your projects"
      menuClassName="ws-switch-menu"
      options={[
        { key: 'heading-current', heading: 'Your projects' },
        ...current.map(option),
        ...(past.length ? [{ key: 'heading-past', heading: 'Past projects' }, ...past.map(option)] : []),
      ]}
    />
  );
}
