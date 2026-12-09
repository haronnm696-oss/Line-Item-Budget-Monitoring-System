import ProgramPill from './program/ProgramPill';
import { statusPill } from '../lib/projectStatus';

/**
 * The project line under a page title: "<title> · <code> · <detail>" and
 * the project's status pill. Changing project (and role) is done with the
 * workspace switcher in the top bar (components/WorkspaceSwitcher.jsx), for
 * every role; this line has no menu of its own. Every role page uses this
 * one line.
 *
 * @param {object} props
 * @param {object} props.picker   useAssignedProject() result
 * @param {object} [props.project] { title, code } to show; defaults to picker.project
 * @param {string|string[]} [props.detail] text after the code (falsy parts are skipped)
 */
export default function ProjectLine({ picker, project = picker.project, detail = null }) {
  const parts = [project?.title, project?.code, ...[].concat(detail)].filter(Boolean);
  const pill = project?.status ? statusPill(project) : null;

  return (
    <div className="program-sub project-line">
      <span>{parts.join(' · ')}</span>
      {/* The project's status (lib/projectStatus.js): text plus icon, "Extended to …" when extended. */}
      {pill && <ProgramPill value={project.status} label={pill.label} tone={pill.tone} icon={pill.icon} className="project-line-status" />}
    </div>
  );
}
