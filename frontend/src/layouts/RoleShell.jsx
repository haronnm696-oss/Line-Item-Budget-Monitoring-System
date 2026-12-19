import { Suspense, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { ROLE_MAP, normalizeRole } from '../lib/roles';
import { preloadPage } from '../routes/pages';
import { SkeletonPage } from '../components/Skeleton';
import { formatInManila } from '../lib/datetime';
import { useGreeting } from '../lib/useGreeting';
import { backTarget, historyIndex, overviewPath, showBackButton } from '../lib/backNav';
import { PAGE_NAMES } from './roleNav';
import PageErrorBoundary from '../components/program/PageErrorBoundary';
import NotificationBell from '../components/NotificationBell';
import WorkspaceSwitcher from '../components/WorkspaceSwitcher';
import UserAvatar from '../components/UserAvatar';

const stroke = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.7,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
};

const ICONS = {
  dashboard: (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...stroke}>
      <rect x="3" y="3" width="7" height="7" rx="1.6" />
      <rect x="14" y="3" width="7" height="7" rx="1.6" />
      <rect x="3" y="14" width="7" height="7" rx="1.6" />
      <rect x="14" y="14" width="7" height="7" rx="1.6" />
    </svg>
  ),
  projects: (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...stroke}>
      <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2.5h7.5A2.5 2.5 0 0 1 21 10v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17z" />
    </svg>
  ),
  approvals: (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...stroke}>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="m8 12 2.6 2.6L16 9" />
    </svg>
  ),
  reports: (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...stroke}>
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v4h4M9 12h6M9 16h6" />
    </svg>
  ),
  audit: (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...stroke}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </svg>
  ),
  users: (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...stroke}>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3.5 20a5.5 5.5 0 0 1 11 0M17 11a3 3 0 1 0 0-6M21 20a4.6 4.6 0 0 0-3-4.3" />
    </svg>
  ),
  budget: (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...stroke}>
      <rect x="3.5" y="4" width="17" height="16" rx="2.5" />
      <path d="M3.5 9h17M8 13h3M8 16.5h3M14 13h2.5M14 16.5h2.5" />
    </svg>
  ),
  transactions: (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...stroke}>
      <path d="M4 8h13l-3.5-3.5M20 16H7l3.5 3.5" />
    </svg>
  ),
  requests: (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...stroke}>
      <path d="M20.5 3.5 10 14M20.5 3.5 14 20.5l-4-6.5-6.5-4z" />
    </svg>
  ),
  receipt: (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...stroke}>
      <path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" />
      <path d="M9 8h6M9 12h6M9 16h3" />
    </svg>
  ),
  cart: (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...stroke}>
      <path d="M3 4h2.5l2.2 11h10.6l2-8H7" />
      <circle cx="9.5" cy="19" r="1.4" />
      <circle cx="17" cy="19" r="1.4" />
    </svg>
  ),
  payroll: (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...stroke}>
      <rect x="3" y="6" width="18" height="12" rx="2.5" />
      <circle cx="12" cy="12" r="2.6" />
      <path d="M6.5 9.5v5M17.5 9.5v5" />
    </svg>
  ),
  documents: (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...stroke}>
      <path d="M8 3h7l4 4v11a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" />
      <path d="M15 3v4h4M4 7v12a2 2 0 0 0 2 2h9" />
    </svg>
  ),
  submissions: (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...stroke}>
      <path d="M4 13h4.5l1.5 2.5h4l1.5-2.5H20" />
      <path d="M5.5 6.5 4 13v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5l-1.5-6.5A2 2 0 0 0 16.6 5H7.4a2 2 0 0 0-1.9 1.5z" />
    </svg>
  ),
  // List of disbursements: a check.
  disbursements: (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...stroke}>
      <rect x="2.5" y="6" width="19" height="12" rx="2" />
      <path d="M6 14.5h6M15.5 14.5h2.5M6 10h4" />
    </svg>
  ),
  // Tracking: a route with stops.
  tracking: (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...stroke}>
      <circle cx="6" cy="6" r="2" />
      <circle cx="18" cy="18" r="2" />
      <path d="M8 6h7a3 3 0 0 1 0 6H9a3 3 0 0 0 0 6h7" />
    </svg>
  ),
  balance: (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...stroke}>
      <path d="M12 4v16M7 20h10M5 7h14" />
      <path d="M5 7 2.5 13a2.8 2.8 0 0 0 5 0zM19 7l-2.5 6a2.8 2.8 0 0 0 5 0z" />
    </svg>
  ),
  menu: (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...stroke}>
      <path d="M4 7h16M4 12h16M4 17h16" />
    </svg>
  ),
  profile: (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...stroke}>
      <circle cx="12" cy="8" r="3.5" />
      <path d="M5.5 20a6.5 6.5 0 0 1 13 0" />
    </svg>
  ),
  logout: (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...stroke}>
      <path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M10 8l-4 4 4 4M6 12h10" />
    </svg>
  ),
  help: (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9.2a2.6 2.6 0 0 1 5 .9c0 1.7-2.5 2.3-2.5 3.9M12 17h.01" />
    </svg>
  ),
  chevron: (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...stroke}>
      <path d="M6 9l6 6 6-6" />
    </svg>
  ),
  chevronLeft: (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M15 6l-6 6 6 6" />
    </svg>
  ),
  // Header Back: left chevron, 18px, stroke 2, round caps.
  back: (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M15 6l-6 6 6 6" />
    </svg>
  ),
  chevronRight: (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 6l6 6-6 6" />
    </svg>
  ),
};

const SIDEBAR_KEY = 'lib.sidebar.collapsed';

// Storage can be blocked (private mode, site settings); the toggle must
// still work for the session, so failures fall back silently.
function readCollapsed() {
  try {
    return window.localStorage.getItem(SIDEBAR_KEY) === '1';
  } catch {
    return false;
  }
}

function writeCollapsed(value) {
  try {
    window.localStorage.setItem(SIDEBAR_KEY, value ? '1' : '0');
  } catch {
    // Ignore: the in-memory state is enough.
  }
}

/** First letter of the first and last word of a name, e.g. "Norjannah Haron" -> "NH". */
function initialsFrom(name) {
  const words = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '';
  const first = words[0].charAt(0);
  const last = words.length > 1 ? words[words.length - 1].charAt(0) : '';
  return (first + last).toUpperCase();
}

const APP_TITLE = 'LIB Monitoring System';

/** The nav item for the current path (longest matching `to`), or null. */
function currentNavItem(navGroups, pathname) {
  return navGroups
    .flatMap((group) => group.items)
    .filter((item) => pathname === item.to || pathname.startsWith(`${item.to}/`))
    .sort((a, b) => b.to.length - a.to.length)[0] ?? null;
}

/**
 * False while the element's text does not fit on one line (it would be cut
 * with "…"). The element keeps its box (visibility only), so it is measured
 * again whenever the bar is resized.
 */
function useFitsWhole(ref, text) {
  const [fits, setFits] = useState(true);

  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => setFits(element.clientWidth > 0 && element.scrollWidth <= element.clientWidth + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, text]);

  return fits;
}

function todayLabel() {
  return formatInManila(new Date(), { weekday: 'long', day: 'numeric', month: 'long' });
}

/**
 * The shared shell for every role: sidebar (270px, section labels, active
 * state, gold badge counts, Collapse with saved state, 76px
 * rail), header (project switcher, or the greeting for the Program Leader;
 * Philippine date, bell, user chip and menu) and
 * a per-page error boundary. The browser tab title is the current page name.
 *
 * @param {object} props
 * @param {Array} props.navGroups      [{ label?, items: [{ to, label, icon, badge? }] }]
 * @param {string} props.navLabel      aria-label of the sidebar
 * @param {Object<string, number>} props.badges  counts by item `badge` key
 * @param {(key: string, count: number) => string} props.badgeLabel
 * @param {string} props.fallbackName  name shown before the user loads
 * @param {(to: string) => string} [props.navTo]  rewrites sidebar links (keeps ?project=)
 */
export default function RoleShell({ navGroups, navLabel, badges = {}, badgeLabel, fallbackName, navTo }) {
  const { user, roleInfo, signOut, workspaces } = useAuth();
  const hasWorkspaces = Boolean(workspaces?.length);
  const roleCode = normalizeRole(user);
  const navigate = useNavigate();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const profileRef = useRef(null);
  const greeting = useGreeting(user?.name);
  const greetingRef = useRef(null);
  const greetingFits = useFitsWhole(greetingRef, greeting);
  const pageName = currentNavItem(navGroups, location.pathname)?.label ?? PAGE_NAMES[location.pathname] ?? null;
  // Header Back (lib/backNav.js): the history entry the shell opened on is where in-app history starts.
  const [entryIndex] = useState(() => historyIndex(window.history.state));
  const overview = overviewPath(navGroups);
  const backShown = showBackButton(location.pathname, overview);

  useEffect(() => {
    const previous = document.title;
    if (pageName) document.title = `${pageName} | ${APP_TITLE}`;
    return () => { document.title = previous; };
  }, [pageName]);

  useEffect(() => {
    setMenuOpen(false);
    setProfileOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!profileOpen) return undefined;

    const onPointerDown = (event) => {
      if (!profileRef.current?.contains(event.target)) setProfileOpen(false);
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setProfileOpen(false);
    };

    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [profileOpen]);

  function toggleCollapsed() {
    const next = !collapsed;
    setCollapsed(next);
    writeCollapsed(next);
  }

  function goBack() {
    const target = backTarget({ index: historyIndex(window.history.state), entryIndex, pathname: location.pathname, overview });
    if (target === -1) navigate(-1);
    else navigate(navTo ? navTo(target) : target);
  }

  async function handleSignOut() {
    await signOut();
    navigate('/login', { replace: true });
  }

  const initials = initialsFrom(user?.name) || user?.avatar_initials || 'U';
  // The profile carries the account role (the project switcher owns the project role).
  const accountRoleLabel = ROLE_MAP[user?.account_role]?.label ?? roleInfo?.label ?? fallbackName;

  return (
    <div className="program-shell">
      {menuOpen && (
        <div
          className="program-backdrop"
          role="presentation"
          onClick={() => setMenuOpen(false)}
        />
      )}

      <aside
        id="program-sidebar"
        className={`program-sidebar${menuOpen ? ' open' : ''}${collapsed ? ' is-collapsed' : ''}`}
        aria-label={navLabel}
      >
        <button
          type="button"
          className="program-sidebar-close"
          onClick={() => setMenuOpen(false)}
          aria-label="Close menu"
        >
          ×
        </button>

        <div className="program-brand">
          <img className="program-brand-icon" src="/brand/lib-icon-white.png" alt="" />
          <div className="program-brand-text">
            <div className="program-brand-name">LIB</div>
            <div className="program-brand-sub">Monitoring System</div>
          </div>
        </div>

        <nav className="program-nav">
          {navGroups.map((group) => (
            <div className="program-nav-group" key={group.label ?? 'main'}>
              {group.label && (
                <div className="program-nav-label"><span>{group.label}</span></div>
              )}
              {group.items.map((item) => {
                const count = item.badge ? Number(badges[item.badge]) || 0 : 0;
                return (
                  <NavLink
                    key={item.to}
                    to={navTo ? navTo(item.to) : item.to}
                    // Start loading the page's code on hover or focus, before the click.
                    onMouseEnter={() => preloadPage(item.to, roleCode)}
                    onFocus={() => preloadPage(item.to, roleCode)}
                    className={({ isActive }) => (isActive ? 'active' : '')}
                    title={collapsed ? item.label : undefined}
                    aria-label={collapsed ? item.label : undefined}
                  >
                    <span className="program-nav-ic">{ICONS[item.icon]}</span>
                    <span className="program-nav-text">{item.label}</span>
                    {count > 0 && (
                      <span className="program-nav-badge" aria-label={badgeLabel ? badgeLabel(item.badge, count) : `${count} to review`}>
                        {count}
                      </span>
                    )}
                  </NavLink>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="program-side-foot">
          {/* "Help & guide" (ICONS.help, .program-help-link) comes back once its page exists; the link went nowhere. */}
          <button
            type="button"
            className="program-collapse"
            onClick={toggleCollapsed}
            aria-expanded={!collapsed}
            aria-controls="program-sidebar"
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? ICONS.chevronRight : ICONS.chevronLeft}
            {!collapsed && <span className="program-collapse-text">Collapse</span>}
          </button>
        </div>
      </aside>

      <div className="program-main">
        <header className="program-topbar">
          <button
            type="button"
            className="program-icon-btn program-menu-btn"
            onClick={() => setMenuOpen(true)}
            aria-label="Open menu"
            aria-expanded={menuOpen}
          >
            {ICONS.menu}
          </button>

          {backShown && (
            <>
              <button type="button" className="program-icon-btn program-back-btn" onClick={goBack} aria-label="Back" title="Back">
                {ICONS.back}
              </button>
              <span className="program-back-divider" aria-hidden="true" />
            </>
          )}

          {/* A role with projects: the project switcher where the greeting was (a code-only button with
              several projects, nothing with one: the H1 names the project); the greeting moves above
              the project header on the Overview.
              The Program Leader (no workspaces) keeps the greeting, shown whole or not at all. */}
          {hasWorkspaces ? (
            <WorkspaceSwitcher />
          ) : (
            <span ref={greetingRef} className={`program-topbar-title${greetingFits ? '' : ' is-clipped'}`} title={greeting}>{greeting}</span>
          )}
          <span className="spacer" />

          <span className="program-topbar-date">
            <span className="program-live-dot" aria-hidden="true" />
            {todayLabel()}
          </span>

          <NotificationBell />

          <div className="program-user-menu" ref={profileRef}>
            <button
              type="button"
              className="program-user-chip"
              title={user?.name ?? fallbackName}
              aria-haspopup="menu"
              aria-expanded={profileOpen}
              onClick={() => setProfileOpen((open) => !open)}
            >
              <UserAvatar avatarUrl={user?.avatar_url} initials={initials} />
              <span className="program-user-chip-text">
                <b>{user?.name ?? fallbackName}</b>
                <span>{accountRoleLabel}</span>
              </span>
              <span className="program-user-caret" aria-hidden="true">{ICONS.chevron}</span>
            </button>

            {profileOpen && (
              <div className="program-user-dropdown" role="menu">
                <div className="program-user-dropdown-head">
                  <UserAvatar avatarUrl={user?.avatar_url} initials={initials} />
                  <div>
                    <b>{user?.name ?? fallbackName}</b>
                    <span>{user?.email ?? ''}</span>
                    <em>{accountRoleLabel}</em>
                  </div>
                </div>
                <Link to="/profile" className="program-user-menu-item" role="menuitem">
                  {ICONS.profile}
                  <span>Profile</span>
                </Link>
                <button
                  type="button"
                  className="program-user-menu-item danger"
                  role="menuitem"
                  onClick={handleSignOut}
                >
                  {ICONS.logout}
                  <span>Sign out</span>
                </button>
              </div>
            )}
          </div>
        </header>

        <main className="program-content">
          {/* Suspense sits outside the keyed boundary, so it is already on screen when
              the next page's code loads: the router's transition keeps the current
              page visible until then. Only a first visit shows the page skeleton. */}
          <Suspense fallback={<SkeletonPage />}>
            <PageErrorBoundary key={location.pathname}>
              <Outlet />
            </PageErrorBoundary>
          </Suspense>
        </main>
      </div>
    </div>
  );
}
