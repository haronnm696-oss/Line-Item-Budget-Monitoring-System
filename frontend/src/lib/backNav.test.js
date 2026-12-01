import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { backTarget, historyIndex, overviewPath, showBackButton } from './backNav.js';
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

test('Back falls back to the Overview when there is no earlier in-app page', () => {
  // Opened from a link, after sign-in or after a reload: still on the first entry.
  assert.equal(backTarget({ index: 4, entryIndex: 4, overview: '/program-dashboard' }), '/program-dashboard');
  assert.equal(backTarget({ index: 0, entryIndex: 0, overview: '/dashboard/finance' }), '/dashboard/finance');
  // Went back past where the app opened, or no router state.
  assert.equal(backTarget({ index: 2, entryIndex: 4, overview: '/dashboard/researcher' }), '/dashboard/researcher');
  assert.equal(backTarget({ index: null, entryIndex: null, overview: '/dashboard/project-leader' }), '/dashboard/project-leader');
});

test('history index reads React Router state', () => {
  assert.equal(historyIndex({ usr: null, key: 'abc', idx: 3 }), 3);
  assert.equal(historyIndex(null), null);
  assert.equal(historyIndex({}), null);
  assert.equal(historyIndex({ idx: '3' }), null);
});

test('header: "← Back" button left of the greeting, hidden on Overview, aria-label "Go back"', () => {
  const back = header.indexOf('program-back-btn');
  assert.notEqual(back, -1);
  assert.ok(back < header.indexOf('program-topbar-title'), 'left of the greeting');
  assert.match(header, /\{backShown && \(\s*<button type="button" className="program-icon-btn program-back-btn" onClick=\{goBack\} aria-label="Go back">/);
  assert.match(header, /<span aria-hidden="true">←<\/span>\s*<span className="program-back-text" aria-hidden="true">Back<\/span>/);
  assert.match(shell, /const backShown = showBackButton\(location\.pathname, overview\);/);
  assert.match(shell, /const \[entryIndex\] = useState\(\(\) => historyIndex\(window\.history\.state\)\);/);
  // Falls back to the Overview, keeping ?project= like the sidebar links.
  assert.match(shell, /if \(target === -1\) navigate\(-1\);\s*else navigate\(navTo \? navTo\(target\) : target\);/);
  const css = readFileSync(new URL('../styles/global.css', import.meta.url), 'utf8');
  assert.match(css, /\.program-shell \.program-icon-btn\.program-back-btn\{/);
});

test('the project page keeps its "← Back to projects" link', () => {
  const detail = readFileSync(new URL('../pages/program/ProgramProjectDetail.jsx', import.meta.url), 'utf8');
  assert.match(detail, /Back to projects/);
});
