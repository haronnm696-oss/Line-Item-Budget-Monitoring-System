import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { switcherEyebrow, switcherName, switcherTooltip, workspaceGroups } from '../lib/workspaces';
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
 * What the switcher shows: a small "Project · you are <Role>" over
 * "<CODE> · <Title>" (cut with "…" when long; the whole of it on hover).
 */
function SwitcherText({ workspace, roleLabel }) {
  return (
    <span className="ws-switch-text">
      <span className="ws-switch-eyebrow">{switcherEyebrow(workspace, roleLabel)}</span>
      <b className="ws-switch-name">{switcherName(workspace)}</b>
    </span>
  );
}

/**
 * The project switcher at the left of the top bar, where the greeting was:
 * one account, many projects, a role per project (lib/workspaces.js).
 * Choosing a workspace opens its role's home with ?project= and remembers
 * it; the sidebar, badges and pages follow. Only projects already assigned
 * are listed: nothing here adds a project or changes a role (the Program
 * Leader does that in Users and roles). With one workspace it is plain
 * text; the Program Leader (program-wide) has none, so nothing shows and
 * the top bar keeps the greeting.
 */
export default function WorkspaceSwitcher() {
  const { workspaces, workspace, roleInfo, switchWorkspace } = useAuth();
  const navigate = useNavigate();

  if (!workspaces?.length) return null;

  // One workspace, and working in it: the same text, no menu.
  // (Working in the account role with no project yet keeps the menu, so
  // that one project can still be opened.)
  if (workspaces.length === 1 && workspace) {
    const only = workspaces[0];
    return (
      <span className="ws-switch-static" title={switcherTooltip(only)}>
        <SwitcherText workspace={only} />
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
      // The whole "<CODE> · <Title>" (and the role): read out and shown on hover.
      buttonLabel={workspace ? switcherTooltip(workspace) : `Working as ${roleInfo?.label ?? 'your account role'}. Choose a project`}
      buttonContent={(
        <>
          <SwitcherText workspace={workspace} roleLabel={roleInfo?.label} />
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
