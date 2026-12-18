import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { normalizeRole } from '../lib/roles';
import { homeFor } from '../routes/access';
import { withProject } from '../lib/projectChoice';
import { useReleases } from '../lib/releasedFunds';
import { useGreeting } from '../lib/useGreeting';
import { RELEASES_TIP, breadcrumbItems, funderName, projectBadge, projectMetaLine, releaseCards } from '../lib/projectHeader';
import ProgramPill from './program/ProgramPill';
import Tip from './Tip';

/** "Good morning, Aminah!": small text above the header, on the Overview only. */
function OverviewGreeting() {
  const { user } = useAuth();
  const greeting = useGreeting(user?.name);
  return <p className="ph-greeting">{greeting}</p>;
}

/**
 * The funder's releases as one thin, full-width bar: three numbers side by
 * side (one compact box of three rows on a phone), with an ⓘ saying they
 * count only what was released, not the whole budget.
 */
function ReleasesSummary({ releases, funder }) {
  return (
    <div className="ph-summary">
      <dl className="ph-summary-list" aria-label="From the funder's releases">
        {releaseCards(releases, funder).map((card) => (
          <div key={card.key} className="ph-summary-item">
            <dt className="ph-summary-label">{card.label}</dt>
            <dd className="ph-summary-value">{card.value}</dd>
          </div>
        ))}
      </dl>
      <Tip icon label="About these numbers" text={RELEASES_TIP} />
    </div>
  );
}

/**
 * The one header on every page of a project, for every role (the panel:
 * the biggest title of a project page is the project's name, not the
 * page's). Breadcrumb "Projects › <code> › <page>", the project title as
 * the H1 with its status badge (Ongoing, Completed, Terminated, Archived…),
 * "<code> · Funded by <funder> · <start> – <end>", and a thin summary bar:
 * Released by <funder>, Used from releases (spent + pending), Available
 * from releases (GET /projects/:id/balancing -> releases; nothing new is
 * computed). The Overviews and the Program Leader's project page leave the
 * bar out (`summary={false}`): they show the releases as a KPI card
 * (components/ReleasesKpi.jsx) beside Total budget / Spent / Remaining, so
 * no number is shown twice. The page's own name is an H2 below it, with the
 * page actions. Rules and text: lib/projectHeader.js.
 *
 * @param {object} props
 * @param {object} props.project        the project (list row or Program Leader payload)
 * @param {string} [props.page]         page name: the last breadcrumb item
 * @param {object|null} [props.releases] the page's useReleases().releases; left out, the header loads them
 * @param {string} [props.funder]       a fuller funder name than the project row's
 * @param {boolean} [props.greeting]    the Overview's greeting above the header
 * @param {boolean} [props.summary]     the releases summary bar (false on the Overviews)
 * @param {string} [props.leader]       the Project Leader, joined to the meta line (Program Leader project page)
 * @param {React.ReactNode} [props.details] lines behind "More details" (Funder ref., MOA, Duration…)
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
  summary = true,
  leader,
  details = null,
  projectsTo = null,
  actions = null,
  children = null,
}) {
  const { user } = useAuth();
  // Pages that already load the releases pass them; the others load them here (one request either way).
  // Without the summary bar nothing is loaded.
  const own = useReleases(summary && releases === undefined ? project?.id ?? null : null);
  const shown = releases === undefined ? own.releases : releases;

  if (!project) return greeting ? <OverviewGreeting /> : null;

  const role = normalizeRole(user);
  // The code leads to this role's Overview of the project (not for the Program Leader: their page has no page name).
  const overviewTo = role && role !== 'PRG' ? withProject(homeFor(role), project.id) : null;
  const crumbs = breadcrumbItems({ code: project.code, page, projectsTo, overviewTo });
  const badge = projectBadge(project);
  const funderShown = String(funder ?? '').trim() || funderName(project);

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

      {summary && <ReleasesSummary releases={shown} funder={funderShown} />}
    </div>
  );
}
