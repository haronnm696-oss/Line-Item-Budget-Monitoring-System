import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { normalizeRole } from '../lib/roles';
import { homeFor } from '../routes/access';
import { withProject } from '../lib/projectChoice';
import { useReleases } from '../lib/releasedFunds';
import { useGreeting } from '../lib/useGreeting';
import { breadcrumbItems, projectBadge, projectMetaLine } from '../lib/projectHeader';
import ProgramPill from './program/ProgramPill';
import ProjectKpiRow from './ProjectKpiRow';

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
 * "<code> · Funded by <funder> · <start> – <end>", and under it the one KPI
 * row (ProjectKpiRow: Total budget, Total spent, Remaining balance,
 * Available from releases, In routing), from GET /projects/:id/balancing ->
 * kpis and releases; nothing new is computed. The page's own name is an H2
 * below it, with the page actions. Rules and text: lib/projectHeader.js,
 * lib/projectKpiRow.js.
 *
 * @param {object} props
 * @param {object} props.project        the project (list row or Program Leader payload)
 * @param {string} [props.page]         page name: the last breadcrumb item
 * @param {object} [props.funds]        the page's useReleases() result; left out, the header loads it
 * @param {object} [props.kpiLinks]     pages the KPI cards open ({ budget, spent, remaining, routing }; the Overviews)
 * @param {React.ReactNode} [props.kpiMore]  one more card in the KPI row's own grid (Program Leader: Time elapsed)
 * @param {React.ReactNode} [props.kpiExtra] the Overview's own KPI cards: a second row of compact cards
 * @param {string} [props.funder]       a fuller funder name than the project row's
 * @param {boolean} [props.greeting]    the Overview's greeting above the header
 * @param {string} [props.leader]       the Project Leader, joined to the meta line (Program Leader project page)
 * @param {React.ReactNode} [props.details] lines behind "More details" (Funder ref., MOA, Duration…)
 * @param {string} [props.projectsTo]   "Projects" link (the Program Leader's project list)
 * @param {React.ReactNode} [props.actions]  buttons right of the title (Program Leader project page)
 * @param {React.ReactNode} [props.children] extra lines under the meta line
 */
export default function ProjectHeader({
  project,
  page = null,
  funds,
  kpiLinks = null,
  kpiMore = null,
  kpiExtra = null,
  funder = null,
  greeting = false,
  leader,
  details = null,
  projectsTo = null,
  actions = null,
  children = null,
}) {
  const { user } = useAuth();
  // Pages that already load GET /balancing pass it (funds); the others load it here (one request either way).
  const own = useReleases(funds === undefined ? project?.id ?? null : null);
  const shown = funds ?? own;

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
            {/* At most two lines (cut with "…"); the whole title on hover. */}
            <h1 className="program-h1 ph-title" title={project.title}>{project.title}</h1>
            {badge && <ProgramPill value={badge.value} label={badge.label} tone={badge.tone} icon={badge.icon} className="ph-status" />}
          </div>
          <p className="ph-meta">{projectMetaLine(project, { funder, leader })}</p>
          {details && (
            <details className="ph-details">
              <summary>More details</summary>
              <div className="ph-details-body">{details}</div>
            </details>
          )}
          {children}
        </div>
        {actions && <div className="program-head-actions ph-actions">{actions}</div>}
      </div>

      <ProjectKpiRow kpis={shown.kpis} releases={shown.releases} loading={Boolean(shown.loading)} links={kpiLinks} more={kpiMore} extra={kpiExtra} />
    </div>
  );
}
