// The one project header (components/ProjectHeader.jsx) on every page of a
// project: breadcrumb "Projects › <code> › <page>", the project title as the
// page's H1 with its status badge, "<code> · Funded by <funder> · <start> –
// <end>", and three small cards from the funder's releases. Every number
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

/** "RP-2026-101 · Funded by DOST · Jan 1, 2026 – Dec 31, 2026" (missing parts are left out). */
export function projectMetaLine(project, { funder = null, format = formatDate } = {}) {
  if (!project) return '';
  const name = String(funder ?? '').trim() || funderName(project);
  const period = project.start_date || project.end_date
    ? `${format(project.start_date)} – ${format(project.end_date)}`
    : null;
  return [project.code, name ? `Funded by ${name}` : null, period].filter(Boolean).join(' · ');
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

/** The three summary cards; "—" until the releases are loaded. */
export function releaseCards(releases) {
  const amount = (value) => (releases ? peso(value) : '—');
  return [
    { key: 'released', label: 'Released', value: amount(releases?.released) },
    { key: 'spent_pending', label: 'Spent and pending', value: amount(releases?.spent_pending) },
    { key: 'left', label: 'Left to spend', value: amount(releases?.left) },
  ];
}

/** Breadcrumb items: Projects › <code> › <page>; the last one is the current page. */
export function breadcrumbItems({ code, page = null, projectsTo = null, overviewTo = null }) {
  const items = [{ key: 'projects', label: 'Projects', to: projectsTo }];
  items.push({ key: 'code', label: code ?? '', to: page ? overviewTo : null });
  if (page) items.push({ key: 'page', label: page, to: null });
  return items.map((item, index) => ({ ...item, current: index === items.length - 1 }));
}
