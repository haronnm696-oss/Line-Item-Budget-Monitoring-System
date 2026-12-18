import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { backTarget, historyIndex, overviewPath, parentPath, showBackButton } from './backNav.js';
import { ROLE_NAV } from '../layouts/roleNav.js';

// No JSX renderer is set up for node:test: the header is checked as source.
const shell = readFileSync(new URL('../layouts/RoleShell.jsx', import.meta.url), 'utf8');
const header = shell.slice(shell.indexOf('<header className="program-topbar">'), shell.indexOf('</header>'));

const OVERVIEWS = {
  PRG: '/program-dashboard',
  PL: '/dashboard/project-leader',
  RA: '/dashboard/research-assistant',
  FIN: '/dashboard/finance',
  RES: '/dashboard/researcher',
};

test("every role's Overview is its first sidebar item", () => {
  for (const [code, path] of Object.entries(OVERVIEWS)) {
    assert.equal(overviewPath(ROLE_NAV[code]), path, code);
    assert.equal(ROLE_NAV[code][0].items[0].label, 'Overview', code);
  }
  assert.equal(overviewPath(undefined), null);
});

test("Back is hidden on the role's Overview and shown on every other page", () => {
  for (const [code, path] of Object.entries(OVERVIEWS)) {
    assert.equal(showBackButton(path, path), false, code);
    assert.equal(showBackButton(`${path}/`, path), false, code);
  }
  assert.equal(showBackButton('/program-projects', '/program-dashboard'), true);
  assert.equal(showBackButton('/program-projects/12', '/program-dashboard'), true);
  assert.equal(showBackButton('/transactions', '/dashboard/finance'), true);
  assert.equal(showBackButton('/profile', '/dashboard/researcher'), true);
  assert.equal(showBackButton('/anything', null), false);
});

test('Back goes one page back only when an earlier in-app page exists', () => {
  // Opened on entry 4, two pages since: back one page.
  assert.equal(backTarget({ index: 6, entryIndex: 4, overview: '/program-dashboard' }), -1);
  assert.equal(backTarget({ index: 5, entryIndex: 4, overview: '/program-dashboard' }), -1);
});

test('with no earlier in-app page, Back goes to the parent page', () => {
  // Opened from a link, after sign-in or after a reload: still on the first entry.
  // Program Leader project page -> the projects list.
  assert.equal(backTarget({ index: 4, entryIndex: 4, pathname: '/program-projects/12', overview: '/program-dashboard' }), '/program-projects');
  // Other detail pages -> their list page.
  assert.equal(backTarget({ index: 0, entryIndex: 0, pathname: '/program-reports/executive', overview: '/program-dashboard' }), '/program-reports');
  assert.equal(backTarget({ index: 0, entryIndex: 0, pathname: '/projects/5', overview: '/dashboard/finance' }), '/projects');
  // List pages -> the role's Overview.
  assert.equal(backTarget({ index: 0, entryIndex: 0, pathname: '/program-projects', overview: '/program-dashboard' }), '/program-dashboard');
  assert.equal(backTarget({ index: 0, entryIndex: 0, pathname: '/transactions', overview: '/dashboard/finance' }), '/dashboard/finance');
  // Went back past where the app opened, or no router state.
  assert.equal(backTarget({ index: 2, entryIndex: 4, pathname: '/budget', overview: '/dashboard/researcher' }), '/dashboard/researcher');
  assert.equal(backTarget({ index: null, entryIndex: null, pathname: '/submissions', overview: '/dashboard/project-leader' }), '/dashboard/project-leader');
});

test('parentPath: one level up, never the /dashboard redirect', () => {
  assert.equal(parentPath('/program-projects/12', '/program-dashboard'), '/program-projects');
  assert.equal(parentPath('/program-projects/12?tab=team', '/program-dashboard'), '/program-projects');
  assert.equal(parentPath('/profile', '/dashboard/researcher'), '/dashboard/researcher');
  assert.equal(parentPath('/dashboard/other', '/dashboard/finance'), '/dashboard/finance');
  assert.equal(parentPath(undefined, '/dashboard/finance'), '/dashboard/finance');
});

test('history index reads React Router state', () => {
  assert.equal(historyIndex({ usr: null, key: 'abc', idx: 3 }), 3);
  assert.equal(historyIndex(null), null);
  assert.equal(historyIndex({}), null);
  assert.equal(historyIndex({ idx: '3' }), null);
});

test('header: chevron-only Back left of the greeting, aria-label "Back", hidden on Overview', () => {
  const back = header.indexOf('program-back-btn');
  assert.notEqual(back, -1);
  assert.ok(back < header.indexOf('program-back-divider'), 'divider after the button');
  assert.ok(header.indexOf('program-back-divider') < header.indexOf('program-topbar-title'), 'divider before the greeting');
  assert.match(header, /\{backShown && \(\s*<>\s*<button type="button" className="program-icon-btn program-back-btn" onClick=\{goBack\} aria-label="Back" title="Back">\s*\{ICONS\.back\}\s*<\/button>\s*<span className="program-back-divider" aria-hidden="true" \/>\s*<\/>\s*\)\}/);
  // No text label: the button holds only the icon.
  const button = header.slice(back, header.indexOf('</button>', back));
  assert.equal(button.slice(button.indexOf('>') + 1).trim(), '{ICONS.back}');
  assert.match(shell, /back: \(\s*<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">\s*<path d="M15 6l-6 6 6 6" \/>/);
  assert.match(shell, /const backShown = showBackButton\(location\.pathname, overview\);/);
  assert.match(shell, /const \[entryIndex\] = useState\(\(\) => historyIndex\(window\.history\.state\)\);/);
  // Falls back to the parent page, keeping ?project= like the sidebar links.
  assert.match(shell, /backTarget\(\{ index: historyIndex\(window\.history\.state\), entryIndex, pathname: location\.pathname, overview \}\)/);
  assert.match(shell, /if \(target === -1\) navigate\(-1\);\s*else navigate\(navTo \? navTo\(target\) : target\);/);
});

test('Back look: 36px round, transparent, brand chevron, gold on hover/focus, divider hidden on mobile', () => {
  const css = readFileSync(new URL('../styles/global.css', import.meta.url), 'utf8');
  const rule = css.match(/\.program-shell \.program-icon-btn\.program-back-btn\{([^}]*)\}/)?.[1] ?? '';
  assert.match(rule, /width:36px;height:36px/);
  assert.match(rule, /border-radius:50%;border-color:transparent;background:transparent/);
  assert.match(rule, /color:var\(--brand-dark\)/);
  assert.match(css, /\.program-back-btn:hover,\s*\.program-shell \.program-icon-btn\.program-back-btn:focus-visible\{\s*background:var\(--gold-soft\)/);
  assert.match(css, /\.program-back-divider\{\s*flex:0 0 1px;width:1px;height:24px;margin:0 2px;align-self:center;\s*background:var\(--line\);/);
  // Mobile (<= 900px, where the menu button shows): the button stays, the divider hides.
  assert.match(css, /\.program-shell \.program-icon-btn\.program-menu-btn\{display:inline-flex\}\s*\.program-back-divider\{display:none\}/, 'divider hidden on mobile');
});

test('desktop: no divider beside Back when nothing follows it (no switcher)', () => {
  const css = readFileSync(new URL('../styles/global.css', import.meta.url), 'utf8');
  // WorkspaceSwitcher renders nothing with one project: the divider is then right before the spacer.
  assert.match(css, /\.program-back-divider:has\(\+ \.spacer\)\{display:none\}/);
  const order = header.slice(header.indexOf('program-back-divider'));
  assert.ok(order.indexOf('<WorkspaceSwitcher />') < order.indexOf('<span className="spacer" />'), 'the switcher sits between the divider and the spacer');
});

// Public pages (sign-in, registration, policies, 404) sit outside the shell and keep their own links.
const PUBLIC_PAGES = new Set(['ForgotPassword.jsx', 'Landing.jsx', 'Login.jsx', 'NotFound.jsx', 'Policy.jsx', 'Register.jsx', 'ResetPassword.jsx']);

test('no in-page "Back to …" links remain on any signed-in page: the header Back is the only one', () => {
  const pagesDir = new URL('../pages/', import.meta.url);
  const files = readdirSync(pagesDir, { recursive: true })
    .map(String)
    .filter((file) => file.endsWith('.jsx') && !PUBLIC_PAGES.has(file.split(/[\\/]/).pop()));
  assert.ok(files.length > 10, 'pages were found');
  for (const file of files) {
    const source = readFileSync(new URL(file.replaceAll('\\', '/'), pagesDir), 'utf8');
    assert.doesNotMatch(source, /Back to /, file);
    assert.doesNotMatch(source, /←/, file);
  }
});
