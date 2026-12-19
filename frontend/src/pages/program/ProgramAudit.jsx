import { useCallback, useEffect, useRef, useState } from 'react';
import { DATE_MAX, DATE_MIN, inDateRange } from '../../lib/dateRange';
import { SkeletonRows } from '../../components/Skeleton';
import { Link, useSearchParams } from 'react-router-dom';
import { fetchProgramAudit } from '../../api/program';
import { PH_TIME_LABEL } from '../../lib/datetime';
import { projectCode, recordTypeLine, visibleChanges, visibleEntries } from '../../lib/auditDisplay';
import { SEARCH_DEBOUNCE_MS, recordLine, searchParam } from '../../lib/auditLogList';
import AuditLogList from '../../components/AuditLogList';
import Pagination from '../../components/common/Pagination';
import { PAGE_SIZE, readPage, resetPage, withPage } from '../../lib/pagination';

// `q` (the search box) is searched on the server across all entries.
// There is no User filter: the search box finds entries by user name.
const FILTERS = ['q', 'action', 'project', 'from', 'to'];

function messageFor(error, fallback) {
  return error?.response?.data?.message || fallback;
}

/** Where a record opens. Approval requests open on their tab in Approvals. */
function recordHref(link) {
  if (!link) return null;
  if (link.kind === 'approval') {
    const params = new URLSearchParams();
    if (link.tab && link.tab !== 'pending') params.set('tab', link.tab);
    if (link.project_id) params.set('project', link.project_id);
    const query = params.toString();
    return `/program-approvals${query ? `?${query}` : ''}`;
  }
  if (link.kind === 'project' && link.project_id) return `/program-projects/${link.project_id}`;
  if (link.kind === 'user' && link.user_id) return `/program-users?user=${link.user_id}`;
  return null;
}

function ChangeList({ changes, reason }) {
  if (!changes.length && !reason) return null;
  return (
    <ul className="au-changes">
      {changes.map((change, index) => (
        <li key={`${change.label}-${index}`}>
          <span className="au-field">{change.label}:</span>{' '}
          {change.old !== null && <del className="au-old">{change.old}</del>}
          {change.old !== null && change.new !== null && <span className="au-arrow" aria-label="changed to"> → </span>}
          {change.new !== null && <strong className="au-new">{change.new}</strong>}
        </li>
      ))}
      {reason && (
        <li className="au-reason"><span className="au-field">Reason:</span> {reason}</li>
      )}
    </ul>
  );
}

// One compact list row (components/AuditLogList.jsx). Display only
// (lib/auditDisplay.js): the API and the stored entries are unchanged.
function auditRow(entry, projects) {
  const href = recordHref(entry.record?.link);
  const code = projectCode(entry.project, projects);
  const type = recordTypeLine(entry.record?.type);
  const changes = visibleChanges(entry);
  return {
    id: entry.id,
    time: entry.created_at,
    user: entry.actor
      ? <Link className="au-link" to={`/program-users?user=${entry.actor.id}`}>{entry.actor.name}</Link>
      : <span className="au-muted" title="Automated">System</span>,
    action: entry.action,
    record: (
      <>
        {href ? (
          <Link className="au-link" to={href}>{entry.record.label}</Link>
        ) : (
          <span className="au-strong">{entry.record?.label}</span>
        )}
        {type && <span className="au-sub"> · {type}</span>}
      </>
    ),
    recordText: recordLine(entry.record?.label, type),
    project: entry.project
      ? { code, title: entry.project.title, href: `/program-projects/${entry.project.id}` }
      : null,
    details: (changes.length || entry.reason) ? <ChangeList changes={changes} reason={entry.reason} /> : null,
  };
}

export default function ProgramAudit() {
  const [searchParams, setSearchParams] = useSearchParams();
  const filters = Object.fromEntries(FILTERS.map((key) => [key, searchParams.get(key) ?? '']));
  // An old link's ?user=<id>: used until the user's name is known, then
  // replaced by that name in the search box (see the effect below).
  const legacyUser = searchParams.get('user') ?? '';
  // ?page= (numbered pagination, PAGE_SIZE entries a page); a filter change goes back to page 1.
  const page = readPage(searchParams);
  // JSON, not a joined string: search text may contain any character.
  const filterKey = JSON.stringify([...FILTERS.map((key) => filters[key]), legacyUser]);
  const requestKey = JSON.stringify([filterKey, page]);
  const hasFilters = FILTERS.some((key) => filters[key] !== '') || legacyUser !== '';
  const listTop = useRef(null);

  // The search box: typed text is sent as `q` after a short pause. When the
  // URL's q changes from elsewhere (Clear filters, a link), the box follows.
  const [searchText, setSearchText] = useState(filters.q);
  const [syncedQ, setSyncedQ] = useState(filters.q);
  if (filters.q !== syncedQ) {
    setSyncedQ(filters.q);
    if ((searchParam(searchText) ?? '') !== filters.q) setSearchText(filters.q);
  }
  useEffect(() => {
    const value = searchParam(searchText) ?? '';
    if (value === filters.q) return undefined;
    const timer = window.setTimeout(() => {
      // From the live URL, like setFilter below.
      const next = resetPage(new URLSearchParams(window.location.search));
      if (value) next.set('q', value);
      else next.delete('q');
      setSearchParams(next, { replace: true });
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchText, filters.q, setSearchParams]);

  // Each result is tagged with the filters and page it was requested for, so
  // a page of the previous filter is never shown under new filters. While
  // another page of the same filters loads, the current page stays (dimmed).
  const [result, setResult] = useState(null); // { key, filterKey, entries, meta }
  const [failure, setFailure] = useState(null); // { key, message }
  const [attempt, setAttempt] = useState(0);
  const [options, setOptions] = useState({ actions: [], projects: [], users: [] });
  const controllerRef = useRef(null);

  const load = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const [filterPart, pageNumber] = JSON.parse(requestKey);
    const values = JSON.parse(filterPart);
    const params = { ...Object.fromEntries(FILTERS.map((key, index) => [key, values[index]])), user: values[FILTERS.length] };
    try {
      const data = await fetchProgramAudit({ ...params, page: pageNumber, per_page: PAGE_SIZE }, { signal: controller.signal });
      if (controllerRef.current !== controller) return;
      setResult({ key: requestKey, filterKey: filterPart, entries: data.entries ?? [], meta: data.meta ?? {} });
      if (data.options) setOptions(data.options);
      setFailure(null);
    } catch (error) {
      if (controller.signal.aborted || controllerRef.current !== controller) return;
      setFailure({ key: requestKey, message: messageFor(error, 'Unable to load the audit log.') });
    }
  }, [requestKey]);

  // attempt: "Try again" reloads the same filters.
  useEffect(() => {
    load();
    return () => controllerRef.current?.abort();
  }, [load, attempt]);

  // ?user=<id> (old links, bookmarks): put that user's name in the search
  // box instead, so the filter is visible and can be cleared.
  useEffect(() => {
    if (!legacyUser) return;
    const name = (options.users ?? []).find((user) => String(user.id) === legacyUser)?.name;
    if (!name) return;
    const next = resetPage(new URLSearchParams(window.location.search));
    next.delete('user');
    next.set('q', name);
    setSearchParams(next, { replace: true });
  }, [legacyUser, options.users, setSearchParams]);

  // Start from the live URL (updated immediately by each replace), so two
  // quick changes such as From then To both stick. React Router's own
  // searchParams only catch up on the next render. A filter change starts
  // again at page 1.
  function setFilter(key, value) {
    const next = resetPage(new URLSearchParams(window.location.search));
    if (value) next.set(key, value);
    else next.delete(key);
    setSearchParams(next, { replace: true });
  }

  function clearFilters() {
    const next = resetPage(new URLSearchParams(window.location.search));
    [...FILTERS, 'user'].forEach((key) => next.delete(key));
    setSearchText('');
    setSearchParams(next, { replace: true });
  }

  // A page is a history entry, so Back returns to the previous page.
  function changePage(next) {
    setSearchParams(withPage(window.location.search, next));
  }

  const current = result?.key === requestKey ? result : null;
  const error = failure?.key === requestKey ? failure.message : '';
  // Another page of the same filters is loading: keep showing this one.
  const shown = current ?? (!error && result?.filterKey === filterKey ? result : null);
  const paging = !current && Boolean(shown);
  const loading = !shown && !error;
  const entries = shown?.entries ?? [];
  const total = shown?.meta?.total ?? 0;
  const lastPage = shown?.meta?.last_page ?? 1;

  // Past the last page (e.g. entries outside the filter now, or an old link): show the last page.
  useEffect(() => {
    if (current && total > 0 && page > lastPage) {
      setSearchParams(withPage(window.location.search, lastPage), { replace: true });
    }
  }, [current, total, page, lastPage, setSearchParams]);

  // Keep a linked project selectable even before options arrive.
  const projectOptions = options.projects ?? [];

  return (
    <>
      <div className="program-page-head">
        <div>
          <h1 className="program-h1">Audit log</h1>
        </div>
      </div>

      <div className="program-filter-row au-filters" role="group" aria-label="Audit log filters">
        <div className="program-field au-search">
          <label htmlFor="audit-search">Search</label>
          <input
            id="audit-search"
            className="program-input"
            type="search"
            placeholder="Search user, record or action"
            maxLength={100}
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
          />
        </div>
        <div className="program-field">
          <label htmlFor="audit-action">Action</label>
          <select id="audit-action" className="program-select" value={filters.action} onChange={(event) => setFilter('action', event.target.value)}>
            <option value="">All actions</option>
            {(options.actions ?? []).map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </div>
        <div className="program-field">
          <label htmlFor="audit-project">Project</label>
          <select id="audit-project" className="program-select" value={filters.project} onChange={(event) => setFilter('project', event.target.value)}>
            <option value="">All projects</option>
            {filters.project && !projectOptions.some((p) => String(p.id) === filters.project) && (
              <option value={filters.project}>Selected project</option>
            )}
            {projectOptions.map((project) => (
              <option key={project.id} value={String(project.id)}>{project.title}</option>
            ))}
          </select>
        </div>
        <div className="program-field au-date">
          <label htmlFor="audit-from">From</label>
          <input id="audit-from" className="program-input" type="date" min={DATE_MIN} value={filters.from} max={filters.to || DATE_MAX} onChange={(event) => { if (inDateRange(event.target.value)) setFilter('from', event.target.value); }} />
        </div>
        <div className="program-field au-date">
          <label htmlFor="audit-to">To</label>
          <input id="audit-to" className="program-input" type="date" value={filters.to} min={filters.from || DATE_MIN} max={DATE_MAX} onChange={(event) => { if (inDateRange(event.target.value)) setFilter('to', event.target.value); }} />
        </div>
        {hasFilters && (
          <button type="button" className="pp-clear" onClick={clearFilters}>Clear filters</button>
        )}
      </div>

      {error && (
        <div className="program-banner error" role="alert">
          {error}{' '}
          <button
            type="button"
            className="program-btn sm"
            onClick={() => { setFailure(null); setAttempt((value) => value + 1); }}
          >
            Try again
          </button>
        </div>
      )}

      <section ref={listTop} className="program-card au-card" aria-busy={loading || paging} aria-label="Audit entries">
        {loading ? (
          <SkeletonRows rows={6} label="Loading audit entries…" />
        ) : error ? null : entries.length === 0 ? (
          <div className="pa-empty">
            <span>{hasFilters ? 'No entries match' : 'No audit entries yet.'}</span>
            {hasFilters && <button type="button" className="pp-clear" onClick={clearFilters}>Clear filters</button>}
          </div>
        ) : (
          <>
            <div className={paging ? 'pg-stale' : undefined}>
              <AuditLogList paged rows={visibleEntries(entries).map((entry) => auditRow(entry, projectOptions))} />
            </div>

            <Pagination
              page={Math.min(page, lastPage)}
              lastPage={lastPage}
              total={total}
              perPage={PAGE_SIZE}
              noun="entries"
              busy={paging}
              scrollTarget={listTop}
              onChange={changePage}
            />
          </>
        )}
        <p className="au-tz">Times in {PH_TIME_LABEL}.</p>
      </section>
    </>
  );
}
