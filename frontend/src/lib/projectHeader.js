// The one project header (components/ProjectHeader.jsx) on every page of a
// project: breadcrumb "Projects › <code> › <page>", the project title as the
// page's H1 with its status badge, "<code> · Funded by <funder> · <start> –
// <end>", and (except on the Overviews, which show them as a KPI card) a thin
// summary bar of the funder's releases. Every number
// comes from GET /projects/:id/balancing -> releases (the same data as the
// "From the funder: released…" line); nothing is computed here.
//
// Kept free of JSX and React so it can be unit-tested.

import { peso } from '../components/money.js';
import { formatDate } from './datetime.js';
import { isArchived } from './projectArchive.js';
import { statusPill } from './projectStatus.js';

/** The funder's name: the Program Leader payload's `funder`, else the project list's `agency`. */
export function funderName(project) {
  const name = project?.funder ?? project?.agency ?? '';
  return String(name).trim();
}

/**
 * "RP-2026-101 · Funded by DOST · Jan 1, 2026 – Dec 31, 2026" (missing parts
 * are left out). With `leader` (the Program Leader's project page), the
 * Project Leader joins the same line: "… · Project Leader: Dr. Cruz".
 */
export function projectMetaLine(project, { funder = null, leader, format = formatDate } = {}) {
  if (!project) return '';
  const name = String(funder ?? '').trim() || funderName(project);
  const period = project.start_date || project.end_date
    ? `${format(project.start_date)} – ${format(project.end_date)}`
    : null;
  const lead = leader === undefined ? null : `Project Leader: ${String(leader ?? '').trim() || '—'}`;
  return [project.code, name ? `Funded by ${name}` : null, period, lead].filter(Boolean).join(' · ');
}

/**
 * The releases' numbers count only what the funder has released so far, so
 * they differ from Total budget / Spent / Remaining (the whole budget). This
 * says so wherever they are shown (summary bar, Overview KPI card).
 */
export const RELEASES_TIP = 'Based on the funds the funder has released so far, not the whole budget.';

/** "Released by DOST"; "Released by the funder" without a name. */
export function releasedByLabel(funder) {
  const name = String(funder ?? '').trim();
  return `Released by ${name || 'the funder'}`;
}

/**
 * The badge beside the title (text plus icon, never color alone): Archived
 * when archived, else the lifecycle status (Ongoing, Completed, Terminated…).
 */
export function projectBadge(project) {
  if (isArchived(project)) return { value: 'Archived', label: 'Archived', tone: 'neutral', icon: '🗄' };
  if (!project?.status) return null;
  return { value: project.status, ...statusPill(project) };
}

/** The three numbers of the header's summary bar (pages other than the Overview); "—" until loaded. */
export function releaseCards(releases, funder = null) {
  const amount = (value) => (releases ? peso(value) : '—');
  return [
    { key: 'released', label: releasedByLabel(funder), value: amount(releases?.released) },
    { key: 'spent_pending', label: 'Used from releases (spent + pending)', value: amount(releases?.spent_pending) },
    { key: 'left', label: 'Available from releases', value: amount(releases?.left) },
  ];
}

/**
 * The Overviews' releases KPI card (beside Total budget / Spent / Remaining):
 * "Available from releases" with "Released by <funder>: ₱…" under it.
 */
export function releaseKpi(releases, funder = null) {
  const amount = (value) => (releases ? peso(value) : '—');
  return {
    label: 'Available from releases',
    value: amount(releases?.left),
    sub: `${releasedByLabel(funder)}: ${amount(releases?.released)}`,
  };
}

/** Breadcrumb items: Projects › <code> › <page>; the last one is the current page. */
export function breadcrumbItems({ code, page = null, projectsTo = null, overviewTo = null }) {
  const items = [{ key: 'projects', label: 'Projects', to: projectsTo }];
  items.push({ key: 'code', label: code ?? '', to: page ? overviewTo : null });
  if (page) items.push({ key: 'page', label: page, to: null });
  return items.map((item, index) => ({ ...item, current: index === items.length - 1 }));
}
