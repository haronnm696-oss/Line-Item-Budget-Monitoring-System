import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Chip, { statusTone } from '../components/Chip';
import { PROJECT_STATUSES, STATUS_PILLS, statusText } from '../lib/projectStatus';
import LoadState from '../components/LoadState';
import UtilBar from '../components/UtilBar';
import { peso } from '../components/money';
import { ENDPOINTS } from '../api/endpoints';
import { useApiData } from '../lib/useApiData';
import { useAuth } from '../context/AuthContext';
import { normalizeRole } from '../lib/roles';
import { myProjects, notAssignedText, projectRoleFor } from '../lib/myProjects';
import Pagination from '../components/common/Pagination';
import { usePagedRows } from '../lib/usePagedRows';

export default function Projects() {
  // Only the user's projects for their role (lib/myProjects.js, the one rule).
  const { user } = useAuth();
  const state = useApiData(ENDPOINTS.projects);
  const myRole = projectRoleFor(normalizeRole(user));
  const projects = myProjects(state.data, myRole);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('All');
  const [agency, setAgency] = useState('All');
  const [program, setProgram] = useState('All Projects — MSU–Main Campus');
  const navigate = useNavigate();

  const agencies = ['All', ...new Set(projects.map((p) => p.agency).filter(Boolean))];
  const statuses = ['All', ...PROJECT_STATUSES];
  const programs = [
    'All Projects — MSU–Main Campus',
    ...new Set(projects.map((p) => p.program).filter(Boolean)),
  ];

  const filtered = projects.filter((p) => {
    const matchesProgram =
      program === 'All Projects — MSU–Main Campus' || p.program === program;
    return (
      matchesProgram &&
      (status === 'All' || p.status === status) &&
      (agency === 'All' || p.agency === agency) &&
      (p.title.toLowerCase().includes(search.toLowerCase()) || p.code.toLowerCase().includes(search.toLowerCase()))
    );
  });
  // PAGE_SIZE projects a page (?page=); the search or a filter goes back to page 1.
  const paged = usePagedRows(filtered, { resetKey: [search, status, agency, program].join('|') });
  const listTop = useRef(null);

  return (
    <>
      <div className="page-head">
        <div>
          <h2>Projects</h2>
        </div>
        <div className="actions" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <select
            value={program}
            onChange={(e) => setProgram(e.target.value)}
            style={{ border: '1px solid var(--line-strong)', borderRadius: '6px', padding: '7px 10px', font: 'inherit', fontSize: '13px', background: 'var(--paper)', color: 'var(--ink)' }}
          >
            {programs.map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>
        </div>
      </div>

      <div className="filter-row">
        <input
          type="search"
          placeholder="Search by title or code"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          {statuses.map((s) => (
            <option key={s} value={s}>{s === 'All' ? 'All statuses' : s}</option>
          ))}
        </select>
        <select value={agency} onChange={(e) => setAgency(e.target.value)}>
          {agencies.map((a) => (
            <option key={a} value={a}>{a === 'All' ? 'All funding agencies' : a}</option>
          ))}
        </select>
      </div>

      <LoadState state={state} loadingText="Loading your projects…" isEmpty={projects.length === 0} emptyText={myRole ? notAssignedText(myRole) : 'You are not assigned to any project yet.'}>
      <div className="panel wide-scroll" ref={listTop}>
        <table>
          <thead>
            <tr>
              <th>Code</th>
              <th>Project title</th>
              <th>Program</th>
              <th>Funding agency</th>
              <th className="r">Approved budget</th>
              <th>Utilization</th>
              <th>Period</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {paged.shown.map((p) => (
              <tr key={p.id} onClick={() => navigate(`/projects/${p.id}`)} style={{ cursor: 'pointer' }}>
                <td className="num mono-b">{p.code}</td>
                <td>{p.title}</td>
                <td>{p.program}</td>
                <td>{p.agency}</td>
                <td className="r num">{peso(p.budget)}</td>
                <td><UtilBar pct={p.utilization_pct ?? (p.budget > 0 ? (p.spent / p.budget) * 100 : 0)} /></td>
                <td className="num">{p.period}</td>
                <td><Chip tone={statusTone(p.status)}><span aria-hidden="true">{STATUS_PILLS[p.status]?.icon} </span>{statusText(p)}</Chip></td>
              </tr>
            ))}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={8} style={{ textAlign: 'center', color: 'var(--muted)', padding: 24 }}>
                  No projects match these filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        {filtered.length > 0 && <Pagination {...paged.pager} scrollTarget={listTop} noun="projects" />}
      </div>
      </LoadState>
    </>
  );
}
