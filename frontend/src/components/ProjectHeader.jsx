import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { normalizeRole } from '../lib/roles';
import { homeFor } from '../routes/access';
import { withProject } from '../lib/projectChoice';
import { useReleases } from '../lib/releasedFunds';
import { useGreeting } from '../lib/useGreeting';
import { breadcrumbItems, projectBadge, projectMetaLine, releaseCards } from '../lib/projectHeader';
import ProgramPill from './program/ProgramPill';

/** "Good morning, Aminah!": small text above the header, on the Overview only. */
function OverviewGreeting() {
  const { user } = useAuth();
  const greeting = useGreeting(user?.name);
  return <p className="ph-greeting">{greeting}</p>;
}

/**
 * The one header on every page of a project, for every role (the panel:
 * the biggest title of a project page is the project's name, not the
 * page's). Breadcrumb "Projects › <code> › <page>", the project title as
 * the H1 with its status badge (Ongoing, Completed, Terminated, Archived…),
 * "<code> · Funded by <funder> · <start> – <end>", and three small cards:
 * Released, Spent and pending, Left to spend (GET /projects/:id/balancing ->
 * releases, the "From the funder: released…" numbers; nothing new is
 * computed). The page's own name is an H2 below it, with the page actions.
 * Rules and text: lib/projectHeader.js.
 *
 * @param {object} props
 * @param {object} props.project        the project (list row or Program Leader payload)
 * @param {string} [props.page]         page name: the last breadcrumb item
 * @param {object|null} [props.releases] the page's useReleases().releases; left out, the header loads them
 * @param {string} [props.funder]       a fuller funder name than the project row's
 * @param {boolean} [props.greeting]    the Overview's greeting above the header
 * @param {string} [props.projectsTo]   "Projects" link (the Program Leader's project list)
 * @param {React.ReactNode} [props.actions]  buttons right of the title (Program Leader project page)
 * @param {React.ReactNode} [props.children] extra lines under the meta line
 */
export default function ProjectHeader({
  project,
  page = null,
  releases,
  funder = null,
  greeting = false,
  projectsTo = null,
  actions = null,
  children = null,
}) {
  const { user } = useAuth();
  // Pages that already load the releases pass them; the others load them here (one request either way).
  const own = useReleases(releases === undefined ? project?.id ?? null : null);
  const shown = releases === undefined ? own.releases : releases;

  if (!project) return greeting ? <OverviewGreeting /> : null;

  const role = normalizeRole(user);
  // The code leads to this role's Overview of the project (not for the Program Leader: their page has no page name).
  const overviewTo = role && role !== 'PRG' ? withProject(homeFor(role), project.id) : null;
  const crumbs = breadcrumbItems({ code: project.code, page, projectsTo, overviewTo });
  const badge = projectBadge(project);

  return (
    <div className="project-header">
      {greeting && <OverviewGreeting />}

      <nav className="ph-crumbs" aria-label="Breadcrumb">
        <ol>
          {crumbs.map((item) => (
            <li key={item.key}>
              {item.to && !item.current
                ? <Link to={item.to}>{item.label}</Link>
                : <span aria-current={item.current ? 'page' : undefined}>{item.label}</span>}
            </li>
          ))}
        </ol>
      </nav>

      <div className="ph-top">
        <div className="ph-main">
          <div className="ph-title-row">
            {/* Cut to two lines on a phone; the whole title on hover. */}
            <h1 className="program-h1 ph-title" title={project.title}>{project.title}</h1>
            {badge && <ProgramPill value={badge.value} label={badge.label} tone={badge.tone} icon={badge.icon} className="ph-status" />}
          </div>
          <p className="ph-meta">{projectMetaLine(project, { funder })}</p>
          {children}
        </div>
        {actions && <div className="program-head-actions ph-actions">{actions}</div>}
      </div>

      <ul className="ph-cards" aria-label="From the funder">
        {releaseCards(shown).map((card) => (
          <li key={card.key} className="ph-card">
            <span className="ph-card-label">{card.label}</span>
            <b className="ph-card-value">{card.value}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}
