import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chunkGroups } from '../../chunkGroups.js';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = (path) => readFileSync(join(SRC, path), 'utf8');

function groupFor(id) {
  return chunkGroups
    .filter((group) => group.test.test(id))
    .sort((a, b) => b.priority - a.priority)[0]?.name ?? null;
}

test('vendor code gets its own chunks: react, the router, then every other package', () => {
  for (const sep of ['/', '\\']) {
    const nm = (path) => ['C:', 'app', 'node_modules', ...path.split('/')].join(sep);
    assert.equal(groupFor(nm('react/index.js')), 'vendor-react');
    assert.equal(groupFor(nm('react-dom/cjs/react-dom-client.production.js')), 'vendor-react');
    assert.equal(groupFor(nm('scheduler/index.js')), 'vendor-react');
    assert.equal(groupFor(nm('react-router/dist/index.mjs')), 'vendor-router');
    assert.equal(groupFor(nm('react-router-dom/dist/index.mjs')), 'vendor-router');
    assert.equal(groupFor(nm('axios/lib/axios.js')), 'vendor');
  }
  // App code is split by React.lazy, not forced into a group.
  assert.equal(groupFor('C:/app/src/pages/Login.jsx'), null);
  assert.match(readFileSync(join(SRC, '..', 'vite.config.js'), 'utf8'), /codeSplitting: \{ groups: chunkGroups \}/);
});

test('App.jsx imports no page directly: every page and both shells are lazy', () => {
  const app = source('App.jsx');
  assert.doesNotMatch(app, /from '\.\/pages\//);
  assert.doesNotMatch(app, /from '\.\/layouts\/(ProgramLayout|RoleLayout)'/);
  assert.match(app, /\} from '\.\/routes\/pages';/);
  assert.match(app, /<Suspense fallback=\{<AppLoading serverStages=\{false\} \/>\}>/);
  assert.match(app, /<TopProgress \/>/);
  // Landing too (the home route).
  assert.match(source('routes/HomeRoute.jsx'), /import \{ Landing \} from '\.\/pages';/);
});

test('every page in a role group is exported by routes/pages.js from that group', () => {
  const pages = source('routes/pages.js');
  const dir = join(SRC, 'routes', 'groups');
  const groups = readdirSync(dir).filter((file) => file.endsWith('.js'));
  assert.deepEqual(groups.sort(), ['assistant.js', 'auth.js', 'finance.js', 'leader.js', 'program.js', 'public.js', 'researcher.js', 'shared.js', 'shells.js']);
  for (const file of groups) {
    const group = file.replace('.js', '');
    assert.match(pages, new RegExp(`${group}: \\(\\) => import\\('\\./groups/${group}'\\)`), group);
    const names = [...readFileSync(join(dir, file), 'utf8').matchAll(/export \{ default as (\w+) \}/g)].map((match) => match[1]);
    assert.ok(names.length > 0, file);
    for (const name of names) {
      assert.match(pages, new RegExp(`export const ${name} = page\\('${group}', '${name}'\\);`), `${group}/${name}`);
    }
  }
});

test('the shell keeps the current page on screen while the next one loads, and prefetches on hover', () => {
  const shell = source('layouts/RoleShell.jsx');
  // Suspense outside the boundary keyed by path: it is already shown, so the
  // router's transition keeps the old page instead of a blank fallback.
  assert.match(shell, /<Suspense fallback=\{<SkeletonPage \/>\}>\s*<PageErrorBoundary key=\{location\.pathname\}>\s*<Outlet \/>/);
  assert.match(shell, /onMouseEnter=\{\(\) => preloadPage\(item\.to, roleCode\)\}/);
  assert.match(shell, /onFocus=\{\(\) => preloadPage\(item\.to, roleCode\)\}/);
  const lazy = source('routes/lazyPage.js');
  assert.match(lazy, /const Page = lazy\(\(\) => activity\.track\(preload\(\)\)\);/);
  assert.match(lazy, /promise\.catch\(\(\) => \{ promise = null; \}\);/);
});

test('every sidebar link has its page for prefetching', () => {
  const pages = source('routes/pages.js');
  const nav = source('layouts/roleNav.js');
  const links = [...new Set([...nav.matchAll(/\{ to: '([^']+)'/g)].map((match) => match[1]))];
  assert.ok(links.length > 10);
  for (const link of links) assert.match(pages, new RegExp(`'${link.replace(/[/-]/g, '\\$&')}': \\{`), link);
  // Shared paths pick the role's own page, as App.jsx's ByRole does.
  assert.match(pages, /'\/payroll': \{ FIN: FinancePayroll, other: AssistantPayroll \}/);
  assert.match(pages, /'\/purchase-requests': \{ FIN: FinancePurchaseRequests, other: PurchaseRequests \}/);
  assert.match(pages, /'\/budget': \{ RES: ResearcherBudget, other: LineItemBudget \}/);
});

test('loading states are skeletons shaped like the content, with the old text for screen readers', () => {
  const loadState = source('components/LoadState.jsx');
  assert.match(loadState, /return <SkeletonFor kind=\{skeleton\} label=\{loadingText\} \/>;/);
  assert.doesNotMatch(loadState, /aria-busy="true">\{loadingText\}/);
  const skeleton = source('components/Skeleton.jsx');
  assert.match(skeleton, /role="status" aria-busy="true"/);
  assert.match(skeleton, /<span className="pa-sr-only">\{label\}<\/span>/);
  // Built from the real classes, so the size matches.
  assert.match(skeleton, /className="program-card pl-kpi"/);
  assert.match(skeleton, /className="program-table skel-table"/);
  // Overviews wait with cards, the project page with a page skeleton.
  for (const page of ['FinanceDashboard', 'ProjectLeaderDashboard', 'ResearchAssistantDashboard', 'ResearcherDashboard']) {
    assert.match(source(`pages/dashboards/${page}.jsx`), /skeleton="cards"/, page);
  }
  assert.match(source('pages/ProjectDetail.jsx'), /skeleton="page"/);
  // The KPI row keeps its cards and greys only the figures.
  const kpis = source('components/ProjectKpiRow.jsx');
  assert.match(kpis, /const waiting = loading && !kpis;/);
  assert.match(kpis, /aria-busy=\{waiting \|\| undefined\}/);
  // The shimmer stops for reduced motion.
  assert.match(source('styles/global.css'), /@media \(prefers-reduced-motion: reduce\)\{\.skel\{animation:none\}\}/);
});
