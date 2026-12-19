import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import LeaderConflicts from '../../components/program/LeaderConflicts';
import { SkeletonRows } from '../../components/Skeleton';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { downloadProgramProjectsCsv, fetchProgramProject, fetchProgramProjects } from '../../api/program';
import ProgramPill from '../../components/program/ProgramPill';
import { PROJECT_STATUSES, statusPill, statusText } from '../../lib/projectStatus';
import { archivedFilterLabel } from '../../lib/projectArchive';
import DownloadMenu from '../../components/DownloadMenu';
import { reportDownloadOptions } from '../../lib/reportDownloads';
import { projectsSummaryLine } from '../../lib/programOverview';
import { Dialog, FundersDialog, ProjectFormDialog } from '../../components/program/ProjectSetup';
import { PROJECT_DETAILS_SAVED, SAVED_NOTICE_MS, menuPlacement, projectListMenuItems } from '../../lib/projectListMenu';
import { projectSubtitle } from '../../lib/projectForm';
import { formatPct, peso } from '../../components/money';
import { formatDateTime, formatInManila, todayInManila } from '../../lib/datetime';
import Tip, { SPENT_RULE } from '../../components/Tip';
import Pagination from '../../components/common/Pagination';
import { usePagedRows } from '../../lib/usePagedRows';

const FILTER_KEYS = ['q', 'status', 'funder', 'leader', 'year', 'risk', 'archived'];
const DASH = '—';

function projectPeriod(start, end) {
  if (!start || !end) return DASH;
  const startDay = String(start).slice(0, 10);
  const endDay = String(end).slice(0, 10);
  const sameYear = startDay.slice(0, 4) === endDay.slice(0, 4);
  const fromLabel = formatInManila(startDay, sameYear ? { month: 'short' } : { month: 'short', year: 'numeric' }, null);
  const toLabel = formatInManila(endDay, { month: 'short', year: 'numeric' }, null);
  if (!fromLabel || !toLabel) return DASH;
  return `${fromLabel} – ${toLabel}`;
}

// The table's date column is narrow: keep "Sep 2026" together so a wrapped
// period breaks at the dash ("Jun 2025 –" / "Sep 2026"), never mid-date.
function periodForDisplay(start, end) {
  return projectPeriod(start, end).replace(/ (\d{4})/g, '\u00A0$1');
}

/** "today", "3 days ago", "2 months ago" for a YYYY-MM-DD date. */
function relativeDate(value) {
  if (!value) return null;
  // Both sides are calendar days; "today" is today in the Philippines.
  const date = new Date(`${String(value).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return null;
  const today = new Date(`${todayInManila()}T00:00:00Z`);
  const days = Math.round((today - date) / 86_400_000);
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (Math.abs(days) < 30) return rtf.format(-days, 'day');
  if (Math.abs(days) < 365) return rtf.format(-Math.round(days / 30), 'month');
  return rtf.format(-Math.round(days / 365), 'year');
}

function clampPct(value) {
  return Math.max(0, Math.min(100, Number(value) || 0));
}

function pctOrDash(value) {
  return value == null ? DASH : formatPct(value);
}

function moneyOrDash(value, format = peso) {
  return value == null ? DASH : format(value);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.visibility = 'hidden';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

function SplitBar({ label, bucket, tone }) {
  const pct = bucket?.utilization_pct;
  return (
    <div className="pp-split">
      <span className="pp-split-label">{label}</span>
      <span className={`pp-split-bar ${tone}`} aria-hidden="true">
        <span style={{ width: `${clampPct(pct)}%` }} />
      </span>
      <span className="pp-split-pct">{pctOrDash(pct)}</span>
    </div>
  );
}

function PencilIcon() {
  return (
    <svg className="pp-menu-icon" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
      <path
        d="M10.6 2.6a1.4 1.4 0 0 1 2 0l.8.8a1.4 1.4 0 0 1 0 2L6 12.8 2.8 13.2l.4-3.2 7.4-7.4Z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <path d="M9.4 3.8l2.8 2.8" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

/**
 * Edit details from the list: loads the project's `setup` (the same GET as
 * the project page), then shows the project page's own ProjectFormDialog.
 */
function EditDetailsDialog({ project, detailState, onClose, onSaved }) {
  const [state, setState] = useState({ status: 'loading', setup: null, error: '' });
  const [attempt, setAttempt] = useState(0);
  const retryRef = useRef(null);

  // The shell opened while loading (nothing to focus yet): focus Try again on a failure.
  useEffect(() => {
    if (state.status === 'error') retryRef.current?.focus();
  }, [state.status]);

  useEffect(() => {
    // Starts as loading (the dialog is keyed by project); Try again resets it.
    let alive = true;
    fetchProgramProject(project.id)
      .then((payload) => {
        if (!alive) return;
        if (payload?.setup) setState({ status: 'ready', setup: payload.setup, error: '' });
        else setState({ status: 'error', setup: null, error: 'Could not load the project details.' });
      })
      .catch((requestError) => {
        if (!alive) return;
        setState({
          status: 'error',
          setup: null,
          error: requestError?.response?.status === 404
            ? 'This project does not exist or was removed.'
            : 'Could not load the project details.',
        });
      });
    return () => { alive = false; };
  }, [project.id, attempt]);

  function retry() {
    setState({ status: 'loading', setup: null, error: '' });
    setAttempt((value) => value + 1);
  }

  if (state.status === 'ready') {
    return (
      <ProjectFormDialog
        mode="edit"
        projectId={project.id}
        project={project}
        setup={state.setup}
        footerLink={{ to: `/program-projects/${project.id}`, state: detailState }}
        onClose={onClose}
        onSaved={onSaved}
      />
    );
  }

  return (
    <Dialog title="Edit project details" subtitle={projectSubtitle(project)} labelId="pp-edit-title" onClose={onClose}>
      {state.status === 'loading' ? (
        <SkeletonRows rows={4} label="Loading…" />
      ) : (
        <>
          <div className="program-banner error" role="alert">{state.error}</div>
          <div className="program-modal-actions">
            <button type="button" className="program-btn" onClick={onClose}>Cancel</button>
            <button ref={retryRef} type="button" className="program-btn primary" onClick={retry}>Try again</button>
          </div>
        </>
      )}
    </Dialog>
  );
}

function RowActions({ project, detailState, onEdit }) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef(null);
  const menuRef = useRef(null);

  function openMenu() {
    setOpen(true);
  }

  // Fixed position so the table's horizontal scroll never clips the menu. It
  // is placed after it renders (before paint), from its real height: it opens
  // upward when it does not fit below, and scrolls if it fits neither way.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!open || !menu || !rect) return;
    const placement = menuPlacement({
      rect,
      menuHeight: menu.scrollHeight,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    });
    for (const [key, value] of Object.entries(placement)) {
      menu.style[key] = typeof value === 'number' ? `${value}px` : value;
    }
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;

    menuRef.current?.querySelector('[role="menuitem"]:not([aria-disabled="true"])')?.focus();

    const close = () => setOpen(false);
    const onPointerDown = (event) => {
      if (menuRef.current?.contains(event.target) || buttonRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        buttonRef.current?.focus();
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const items = [...(menuRef.current?.querySelectorAll('[role="menuitem"]') ?? [])];
        if (items.length === 0) return;
        event.preventDefault();
        const index = items.indexOf(document.activeElement);
        const step = event.key === 'ArrowDown' ? 1 : -1;
        items[(index + step + items.length) % items.length].focus();
      }
    };

    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [open]);

  const close = () => setOpen(false);
  const items = projectListMenuItems(project, { detailState, onEdit: () => onEdit(project) });

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="pp-more"
        data-row-actions={project.id}
        aria-label={`Actions for ${project.title}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : openMenu())}
      >
        <span aria-hidden="true">⋯</span>
      </button>
      {open && (
        <div
          ref={menuRef}
          className="pp-menu"
          role="menu"
          aria-label={`Actions for ${project.title}`}
        >
          {items.map((item) => {
            const content = (
              <>
                {item.icon === 'pencil' && <PencilIcon />}
                {item.label}
              </>
            );
            return (
              <Fragment key={item.key}>
                {item.onSelect ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="pp-menu-item"
                    onClick={() => {
                      close();
                      item.onSelect();
                    }}
                  >
                    {content}
                  </button>
                ) : (
                  <Link
                    role="menuitem"
                    className="pp-menu-item"
                    to={item.to}
                    state={item.state}
                    onClick={close}
                  >
                    {content}
                  </Link>
                )}
                {item.divider && <div className="pp-menu-divider" role="separator" />}
              </Fragment>
            );
          })}
        </div>
      )}
    </>
  );
}

export default function ProgramProjects() {
  const navigate = useNavigate();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [managingFunders, setManagingFunders] = useState(false);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [creating, setCreating] = useState(false);
  // Edit details from a row's ⋯ menu: the project being edited.
  const [editing, setEditing] = useState(null);
  const [notice, setNotice] = useState('');
  // Bumped after a save: the list reloads with the same filters, search and sort.
  const [reloadKey, setReloadKey] = useState(0);

  const search = params.get('q') ?? '';
  const status = params.get('status') ?? '';
  const funder = params.get('funder') ?? '';
  const leader = params.get('leader') ?? '';
  const year = params.get('year') ?? '';
  const atRiskOnly = params.get('risk') === '1';
  // Archived projects are listed only under this filter (read-only; lib/projectArchive.js).
  const archivedOnly = params.get('archived') === '1';
  const sortKey = params.get('sort') ?? '';
  const sortDir = params.get('dir') === 'desc' ? 'desc' : 'asc';
  const hasFilters = FILTER_KEYS.some((key) => params.get(key));

  // Typing updates the URL immediately; the request waits for a short pause.
  const [debouncedSearch, setDebouncedSearch] = useState(search);
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const query = {
    q: debouncedSearch.trim(),
    status,
    funder,
    leader,
    year,
    risk: atRiskOnly ? 1 : '',
    archived: archivedOnly ? 1 : '',
    sort: sortKey,
    dir: sortKey ? sortDir : '',
  };
  const queryKey = JSON.stringify(query);

  // Every filter, sort and total is applied by the server.
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    fetchProgramProjects(JSON.parse(queryKey))
      .then((payload) => {
        if (alive) setData(payload);
      })
      .catch((requestError) => {
        if (alive) setError(requestError?.response?.data?.message || 'Unable to load projects.');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, [queryKey, reloadKey]);

  // "✓ Project details saved." goes away by itself.
  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(''), SAVED_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function editDetails(project) {
    setNotice('');
    setEditing(project);
  }

  // Focus goes back to the ⋯ button of the row whose details were edited.
  function closeEdit() {
    const id = editing?.id;
    setEditing(null);
    window.requestAnimationFrame(() => {
      document.querySelector(`[data-row-actions="${id}"]`)?.focus();
    });
  }

  function detailsSaved() {
    closeEdit();
    setNotice(PROJECT_DETAILS_SAVED);
    setReloadKey((value) => value + 1);
  }

  function setFilter(key, value) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  }

  function clearFilters() {
    const next = new URLSearchParams(params);
    FILTER_KEYS.forEach((key) => next.delete(key));
    setParams(next, { replace: true });
  }

  function toggleSort(key) {
    const next = new URLSearchParams(params);
    const dir = sortKey === key && sortDir === 'asc' ? 'desc' : 'asc';
    next.set('sort', key);
    next.set('dir', dir);
    setParams(next, { replace: true });
  }

  const rows = Array.isArray(data?.projects) ? data.projects : [];
  const funders = Array.isArray(data?.funders) ? data.funders : [];
  const leaders = Array.isArray(data?.leaders) ? data.leaders : [];
  const years = Array.isArray(data?.years) ? data.years : [];
  const summary = data?.summary ?? null;
  const atRiskCount = data?.at_risk_count ?? 0;
  const archivedCount = data?.archived_count ?? 0;
  const leaderConflicts = Array.isArray(data?.leader_conflicts) ? data.leader_conflicts : [];
  // The filtered, sorted list arrives whole: PAGE_SIZE projects a page (?page=);
  // a filter, the search or the sort goes back to page 1. Totals stay the server's (all projects).
  const paged = usePagedRows(rows, { resetKey: queryKey });
  const listTop = useRef(null);

  function ariaSort(key) {
    if (sortKey !== key) return 'none';
    return sortDir === 'asc' ? 'ascending' : 'descending';
  }

  // `tip`: an explanation next to the sort button (a button cannot hold another).
  function sortHeader(key, label, className = '', tip = null) {
    const active = sortKey === key;
    return (
      <th aria-sort={ariaSort(key)} className={className || undefined}>
        <button type="button" className="pp-sort" onClick={() => toggleSort(key)}>
          {label}
          <span className={`pp-sort-icon${active ? ' is-active' : ''}`} aria-hidden="true">
            {active ? (sortDir === 'asc' ? '▲' : '▼') : '↕'}
          </span>
        </button>
        {tip}
      </th>
    );
  }

  async function exportCsv() {
    setExporting(true);
    setError('');
    try {
      const { blob, filename } = await downloadProgramProjectsCsv(query);
      saveBlob(blob, filename);
    } catch {
      setError('Unable to export the CSV file. Try again.');
    } finally {
      setExporting(false);
    }
  }

  function exportPdf() {
    if (!summary) return;
    const filterLabel = summary.funder_name || 'All funders';
    const cell = 'padding:6px 8px;border-bottom:1px solid #e5e0d8;vertical-align:top';
    const right = `${cell};text-align:right`;
    const head = 'text-align:left;padding:6px 8px;border-bottom:2px solid #d9d2c7';

    const projectRows = rows.map((project) => {
      const closed = project.health === 'Closed';
      return `<tr>
        <td style="${cell}"><b>${escapeHtml(project.title || DASH)}</b><br>
          <span style="color:#6b625b">${escapeHtml(project.code || DASH)} · Ref. ${escapeHtml(project.funder_reference || DASH)}</span><br>
          <span style="color:#6b625b">${escapeHtml(project.funder || DASH)} · ${escapeHtml(project.project_leader || DASH)}</span></td>
        <td style="${right}">${escapeHtml(moneyOrDash(project.budget))}</td>
        <td style="${right}">${escapeHtml(moneyOrDash(project.spent))}<br><span style="color:#6b625b">${escapeHtml(pctOrDash(project.spent_pct))}</span></td>
        <td style="${right}">PS ${escapeHtml(pctOrDash(project.ps?.utilization_pct))}<br>MOOE ${escapeHtml(pctOrDash(project.mooe?.utilization_pct))}</td>
        <td style="${right}">${escapeHtml(moneyOrDash(project.remaining))}</td>
        <td style="${cell}">${escapeHtml(projectPeriod(project.start_date, project.end_date))}<br>
          <span style="color:#6b625b">Last entry: ${escapeHtml(project.last_entry_date || 'none yet')}</span></td>
        <td style="${cell}">${escapeHtml(statusText(project) || DASH)}</td>
        <td style="${cell}">${escapeHtml(closed ? DASH : project.health || DASH)}<br>
          <span style="color:#6b625b">${escapeHtml(project.health_note || '')}</span></td>
        <td style="${right}">${project.pending_approvals > 0 ? `${project.pending_approvals} pending` : 'No pending'}</td>
      </tr>`;
    }).join('');

    const totals = [
      ['Projects', `${summary.projects} (${summary.ongoing} ongoing · ${summary.completed} completed)`],
      ['Total allocated', peso(summary.allocated)],
      ['Total spent', `${peso(summary.spent)} (${formatPct(summary.spent_pct)} of allocated)`],
      ['Remaining', `${peso(summary.remaining)} (${formatPct(summary.remaining_pct)} still available)`],
    ].map(([label, value]) => `<tr><td style="${cell}">${escapeHtml(label)}</td><td style="${right}">${escapeHtml(value)}</td></tr>`).join('');

    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Program projects</title>
      <style>@page{size:A4 landscape;margin:12mm}</style></head>
      <body style="font-family:Inter,system-ui,-apple-system,sans-serif;color:#1f1a17;padding:24px;font-size:11px">
        <h1 style="margin:0 0 4px;color:#6F1D2A;font-size:20px">Program projects</h1>
        <p style="margin:0 0 16px;color:#6b625b">${escapeHtml(filterLabel)} · Generated ${escapeHtml(formatDateTime(new Date()))} (Philippine time) · LIB Monitoring System, MSU–Main Campus</p>
        <table style="border-collapse:collapse;width:100%;max-width:520px;margin-bottom:18px">${totals}</table>
        <table style="border-collapse:collapse;width:100%">
          <thead><tr>
            <th style="${head}">Project</th>
            <th style="${head};text-align:right">Budget</th>
            <th style="${head};text-align:right">Spent</th>
            <th style="${head};text-align:right">PS / MOOE</th>
            <th style="${head};text-align:right">Remaining</th>
            <th style="${head}">Period</th>
            <th style="${head}">Status</th>
            <th style="${head}">Health</th>
            <th style="${head};text-align:right">Approvals</th>
          </tr></thead>
          <tbody>${projectRows}</tbody>
        </table>
      </body></html>`;

    const printWindow = window.open('', '_blank', 'width=1100,height=760');
    if (!printWindow) {
      setError('Allow pop-ups for this site to export the PDF.');
      return;
    }
    printWindow.document.write(html);
    printWindow.document.close();
    printWindow.focus();
    printWindow.print();
  }

  const detailState = { from: `${location.pathname}${location.search}` };
  const exportDisabled = loading || !summary || rows.length === 0;

  return (
    <>
      <div className="program-page-head">
        <div>
          <h1 className="program-h1">Projects</h1>
        </div>
        <div className="program-head-actions">
          <DownloadMenu
            label="Projects list"
            disabled={exportDisabled || exporting}
            options={reportDownloadOptions('projects').map((option) => ({
              ...option,
              onSelect: option.key === 'pdf' ? exportPdf : exportCsv,
            }))}
          />
          <button type="button" className="program-btn" onClick={() => setManagingFunders(true)}>
            Funders
          </button>
          <button type="button" className="program-btn primary" onClick={() => setCreating(true)}>
            New project
          </button>
        </div>
      </div>

      <LeaderConflicts conflicts={leaderConflicts} />

      {managingFunders && <FundersDialog onClose={() => setManagingFunders(false)} />}

      {creating && (
        <ProjectFormDialog
          mode="create"
          onClose={() => setCreating(false)}
          // Straight to the new project's page to set up its line items and releases.
          onSaved={(_, data) => navigate(`/program-projects/${data.project.id}`, { state: detailState })}
        />
      )}

      {editing && (
        <EditDetailsDialog
          key={editing.id}
          project={editing}
          detailState={detailState}
          onClose={closeEdit}
          onSaved={detailsSaved}
        />
      )}

      {/* Fixed at the top, so it shows wherever the list is scrolled; always in
          the page so screen readers announce it when it appears. */}
      <div className="pp-toast-region" role="status" aria-live="polite">
        {notice && <div className="program-banner ok pp-toast">{notice}</div>}
      </div>

      {error && (
        <div className="program-banner error" role="alert">{error}</div>
      )}

      <p className="pp-summary-line" aria-live="polite">
        {summary ? projectsSummaryLine(summary) : ''}
      </p>

      <div className="program-filter-row pp-filters">
        <div className="program-field">
          <label htmlFor="project-search">Title or code</label>
          <input
            id="project-search"
            className="program-input"
            type="search"
            value={search}
            onChange={(event) => setFilter('q', event.target.value)}
            placeholder="Search title or code"
          />
        </div>

        <div className="program-field">
          <label htmlFor="project-status">Status</label>
          <select
            id="project-status"
            className="program-select"
            value={status}
            onChange={(event) => setFilter('status', event.target.value)}
          >
            <option value="">All statuses</option>
            {PROJECT_STATUSES.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </div>

        <div className="program-field">
          <label htmlFor="project-funder">Funder</label>
          <select
            id="project-funder"
            className="program-select"
            value={funder}
            onChange={(event) => setFilter('funder', event.target.value)}
          >
            <option value="">All funders</option>
            {funders.map((agency) => (
              <option key={agency.id} value={agency.id}>{agency.label}</option>
            ))}
          </select>
        </div>

        <div className="program-field">
          <label htmlFor="project-leader">Project leader</label>
          <select
            id="project-leader"
            className="program-select"
            value={leader}
            onChange={(event) => setFilter('leader', event.target.value)}
          >
            <option value="">All project leaders</option>
            {leaders.map((person) => (
              <option key={person.id} value={person.id}>{person.name}</option>
            ))}
          </select>
        </div>

        <div className="program-field pp-field-year">
          <label htmlFor="project-year">Year</label>
          <select
            id="project-year"
            className="program-select"
            value={year}
            onChange={(event) => setFilter('year', event.target.value)}
          >
            <option value="">All years</option>
            {years.map((value) => (
              <option key={value} value={value}>{value}</option>
            ))}
          </select>
        </div>

        <button
          type="button"
          className={`program-btn pp-toggle${atRiskOnly ? ' is-active' : ''}`}
          aria-pressed={atRiskOnly}
          onClick={() => setFilter('risk', atRiskOnly ? '' : '1')}
        >
          {atRiskOnly && <span aria-hidden="true">✓ </span>}
          At risk · {atRiskCount}
        </button>

        <button
          type="button"
          className={`program-btn pp-toggle${archivedOnly ? ' is-active' : ''}`}
          aria-pressed={archivedOnly}
          onClick={() => setFilter('archived', archivedOnly ? '' : '1')}
        >
          {archivedOnly && <span aria-hidden="true">✓ </span>}
          {archivedFilterLabel(archivedCount)}
        </button>

        {hasFilters && (
          <button type="button" className="pp-clear" onClick={clearFilters}>
            Clear filters
          </button>
        )}
      </div>

      {archivedOnly && (
        <p className="pu-hint" role="note">
          <span aria-hidden="true">🗄 </span>Archived projects are read-only. Open one to see its records, or restore it from its page (More ▾ › Restore project).
        </p>
      )}

      <section className="program-card" ref={listTop}>
        {loading && !data ? (
          <SkeletonRows rows={6} label="Loading projects…" />
        ) : rows.length === 0 ? (
          <div className="program-empty pp-empty">
            {archivedOnly && !FILTER_KEYS.some((key) => key !== 'archived' && params.get(key))
              ? 'No archived projects.'
              : 'No projects match these filters.'}{' '}
            {hasFilters && (
              <button type="button" className="pp-clear" onClick={clearFilters}>Clear filters</button>
            )}
          </div>
        ) : (
          <div className="program-scroll pp-scroll" aria-busy={loading}>
            <table className="program-table pp-table">
              <thead>
                <tr>
                  {sortHeader('title', 'Project', 'pp-col-project')}
                  {sortHeader('spent', 'Spent', 'pp-col-spent', <Tip icon label={SPENT_RULE} />)}
                  <th className="pp-num pp-col-remaining">Remaining</th>
                  {sortHeader('period', 'Period', 'pp-col-period')}
                  <th className="pp-col-status">Status</th>
                  <th className="pp-col-health">Health</th>
                  {/* Pending approvals link and the row's actions menu. */}
                  <th className="pp-num pp-col-actions">Actions</th>
                </tr>
              </thead>
              <tbody>
                {paged.shown.map((project) => {
                  const closed = project.health === 'Closed';
                  const lastEntry = relativeDate(project.last_entry_date);
                  return (
                    <tr
                      key={project.id}
                      className="pp-row"
                      onClick={(event) => {
                        // Links, buttons and the actions menu handle their own clicks.
                        if (event.target.closest('a, button, [role="menu"]')) return;
                        navigate(`/program-projects/${project.id}`, { state: detailState });
                      }}
                    >
                      <td className="pp-col-project">
                        <Link
                          className="project-name pp-link"
                          to={`/program-projects/${project.id}`}
                          state={detailState}
                        >
                          {project.title}
                        </Link>
                        <div className="project-code">
                          {[project.code, project.funder_reference && `Ref. ${project.funder_reference}`]
                            .filter(Boolean)
                            .map((part, index) => (
                              <Fragment key={`${part}-${index}`}>
                                {index > 0 && ' · '}
                                <span className="pp-nowrap">{part}</span>
                              </Fragment>
                            ))}
                        </div>
                        <div className="pp-meta">
                          {[funder ? null : project.funder, project.project_leader]
                            .filter(Boolean)
                            .map((part, index) => (
                              <Fragment key={`${part}-${index}`}>
                                {index > 0 && ' · '}
                                <span className="pp-nowrap">{part}</span>
                              </Fragment>
                            ))}
                        </div>
                      </td>
                      <td className="pp-col-spent" data-label="Spent">
                        <div className="pp-spent-head">
                          <b>{pctOrDash(project.spent_pct)}</b>
                          <span>
                            {moneyOrDash(project.spent, peso)}{' '}
                            <span className="pp-nowrap">of {moneyOrDash(project.budget, peso)}</span>
                          </span>
                        </div>
                        <div className="program-progress pp-progress" aria-hidden="true">
                          <span style={{ width: `${clampPct(project.spent_pct)}%` }} />
                        </div>
                        <SplitBar label="PS" bucket={project.ps} tone="ps" />
                        <SplitBar label="MOOE" bucket={project.mooe} tone="mooe" />
                      </td>
                      <td className="pp-num pp-col-remaining" data-label="Remaining">
                        <b>{moneyOrDash(project.remaining, peso)}</b>
                      </td>
                      <td className="pp-col-period" data-label="Period">
                        <div>{periodForDisplay(project.start_date, project.end_date)}</div>
                        {lastEntry && (
                          <div className="pp-meta">
                            Last entry: <span className="pp-nowrap">{lastEntry}</span>
                          </div>
                        )}
                      </td>
                      <td className="pp-col-status" data-label="Status">
                        {project.status ? <ProgramPill value={project.status} {...statusPill(project)} /> : null}
                        {project.archived && <div className="pp-meta"><span aria-hidden="true">🗄 </span>Archived · read-only</div>}
                      </td>
                      <td className="pp-col-health" data-label="Health">
                        {closed ? (
                          <span className="pp-dash" aria-label="Not applicable">{DASH}</span>
                        ) : (
                          <>
                            {project.health ? <ProgramPill value={project.health} /> : null}
                            {project.health_note && (
                              <div className="pl-health-reason">{project.health_note}</div>
                            )}
                          </>
                        )}
                      </td>
                      <td className="pp-num pp-col-actions">
                        <div className="pp-approvals">
                          {project.pending_approvals > 0 && (
                            <Link
                              className="pp-pending"
                              to={`/program-approvals?project=${project.id}&status=pending`}
                            >
                              <span aria-hidden="true">⏳</span>
                              {project.pending_approvals} pending
                            </Link>
                          )}
                          <RowActions project={project} detailState={detailState} onEdit={editDetails} />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {rows.length > 0 && <Pagination {...paged.pager} scrollTarget={listTop} noun="projects" busy={loading} />}
      </section>
    </>
  );
}
