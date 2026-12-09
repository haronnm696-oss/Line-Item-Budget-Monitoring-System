import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { workspaceGroups } from '../lib/workspaces';
import ActionMenu from './ActionMenu';

const Chevron = (
  <svg className="ws-switch-caret" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d="M6 9l6 6 6-6" />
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
 * "Working on: <CODE> · <Role>" in the top bar, left of the bell: one
 * account, many projects, a role per project (lib/workspaces.js). Choosing a
 * workspace opens its role's home with ?project= and remembers it; the
 * sidebar, badges and pages follow. Only projects already assigned are
 * listed: nothing here adds a project or changes a role (the Program Leader
 * does that in Users and roles). With one workspace it is plain text; the
 * Program Leader (program-wide) has none, so nothing shows.
 */
export default function WorkspaceSwitcher() {
  const { workspaces, workspace, roleInfo, switchWorkspace } = useAuth();
  const navigate = useNavigate();

  if (!workspaces?.length) return null;

  // One workspace, and working in it: just the code and role, no menu.
  // (Working in the account role with no project yet keeps the menu, so
  // that one project can still be opened.)
  if (workspaces.length === 1 && workspace) {
    const only = workspaces[0];
    return (
      <span className="ws-switch-static" title={`${only.code} · ${only.title} · ${only.role_label}`}>
        <b>{only.code}</b>
        <span className="ws-switch-role"> · {only.role_label}</span>
      </span>
    );
  }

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
      buttonContent={(
        <>
          <span className="ws-switch-text">
            <span className="ws-switch-label">Working on: </span>
            {workspace ? (
              <>
                <b>{workspace.code}</b>
                <span className="ws-switch-role"> · {workspace.role_label}</span>
              </>
            ) : (
              // The account role, no project in it yet.
              <b>{roleInfo?.label ?? 'Choose a project'}</b>
            )}
          </span>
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
