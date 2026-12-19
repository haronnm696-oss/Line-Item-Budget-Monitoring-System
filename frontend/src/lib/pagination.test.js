import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PAGE_SIZE, PAGE_WINDOW, PAGE_WINDOW_COMPACT, clampPage, lastPageOf, pageRange, pageSlice, pageWindow, readPage, resetPage, withPage,
} from './pagination.js';

// No JSX renderer is set up for node:test, so the component is checked by source.
const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const component = source('components/common/Pagination.jsx');
const hook = source('lib/usePagedRows.js');
const css = source('styles/global.css');
const PAGES = {
  audit: source('pages/program/ProgramAudit.jsx'),
  approvals: source('pages/program/ProgramApprovals.jsx'),
  users: source('pages/program/ProgramUsers.jsx'),
};

// Every .jsx file under src/ (pages and components).
const SRC = fileURLToPath(new URL('../', import.meta.url));
function jsxFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return jsxFiles(path);
    return name.endsWith('.jsx') ? [path] : [];
  });
}
const ALL_JSX = jsxFiles(SRC).map((path) => [path.slice(SRC.length).replace(/\\/g, '/'), readFileSync(path, 'utf8')]);

test('10 rows a page, set in one place and matching the server default', () => {
  assert.equal(PAGE_SIZE, 10);
  assert.equal(lastPageOf(47), 5);
  assert.equal(lastPageOf(40), 4);
  assert.equal(lastPageOf(0), 1, 'an empty list still has page 1');
  assert.match(source('../../backend/app/Support/Paging.php'), /public const DEFAULT_PER_PAGE = 10;/);
  // Transactions (server paged) use the same default.
  assert.match(source('../../backend/app/Services/ProjectLeaderService.php'), /public const PER_PAGE = Paging::DEFAULT_PER_PAGE;/);
});

test('every list uses the one PAGE_SIZE: no page size of its own anywhere', () => {
  const pagers = ALL_JSX.filter(([, text]) => /<Pagination\b/.test(text));
  assert.ok(pagers.length >= 20, `paged lists found: ${pagers.length}`);
  for (const [name, text] of ALL_JSX) {
    assert.doesNotMatch(text, /\b[A-Z_]*PER_PAGE\b/, `${name}: a PER_PAGE constant of its own`);
    assert.doesNotMatch(text, /PAGE_SIZE = |per_page: \d|perPage=\{(?!PAGE_SIZE\})/, `${name}: a page size other than PAGE_SIZE`);
    // pageSlice gets PAGE_SIZE or nothing (its default is PAGE_SIZE).
    for (const [, args] of text.matchAll(/pageSlice\(([^)]*)\)/g)) {
      const parts = args.split(',').map((part) => part.trim());
      assert.ok(parts.length <= 2 || parts[2] === 'PAGE_SIZE', `${name}: pageSlice(${args})`);
    }
  }
  assert.doesNotMatch(source('lib/disbursements.js'), /PER_PAGE/);
  // The shared hook cuts PAGE_SIZE rows a page.
  assert.match(hook, /shown: pageSlice\(list, page, PAGE_SIZE\)/);
  assert.match(hook, /pager: \{ page, total: list\.length, perPage: PAGE_SIZE, onChange \}/);
  // Each caller scrolls its own list: <Pagination {...x.pager} scrollTarget={…} />.
  for (const [name, text] of ALL_JSX) {
    for (const [tag] of text.matchAll(/<Pagination \{\.\.\.\w+\.pager\}[^>]*>/g)) {
      assert.match(tag, /scrollTarget=\{\w+\}/, `${name}: ${tag}`);
    }
  }
});

test('sliding window: up to 5 pages in a row, centred on the current page', () => {
  assert.equal(PAGE_WINDOW, 5);
  // The start: page 1 of 12 → 1 2 3 4 5 (and page 2 or 3 the same).
  assert.deepEqual(pageWindow(1, 12), [1, 2, 3, 4, 5]);
  assert.deepEqual(pageWindow(2, 12), [1, 2, 3, 4, 5]);
  assert.deepEqual(pageWindow(3, 12), [1, 2, 3, 4, 5]);
  // The middle: page 7 of 12 → 5 6 7 8 9.
  assert.deepEqual(pageWindow(7, 12), [5, 6, 7, 8, 9]);
  assert.deepEqual(pageWindow(4, 12), [2, 3, 4, 5, 6]);
  // The end: page 12 of 12 → 8 9 10 11 12.
  assert.deepEqual(pageWindow(12, 12), [8, 9, 10, 11, 12]);
  assert.deepEqual(pageWindow(11, 12), [8, 9, 10, 11, 12]);
  // Fewer pages than the window: all of them.
  assert.deepEqual(pageWindow(2, 3), [1, 2, 3]);
  assert.deepEqual(pageWindow(1, 1), [1]);
  // A page past the end counts as the last page.
  assert.deepEqual(pageWindow(40, 12), [8, 9, 10, 11, 12]);
});

test('no ellipsis: the numbers are always consecutive, never "…"', () => {
  for (let last = 1; last <= 30; last += 1) {
    for (let page = 1; page <= last; page += 1) {
      for (const size of [PAGE_WINDOW, PAGE_WINDOW_COMPACT]) {
        const pages = pageWindow(page, last, size);
        assert.ok(pages.includes(page), `${page} of ${last} shows the current page`);
        assert.equal(pages.length, Math.min(size, last));
        pages.forEach((n, index) => {
          assert.equal(typeof n, 'number');
          if (index > 0) assert.equal(n, pages[index - 1] + 1, 'consecutive');
        });
      }
    }
  }
  // The code (comments aside) draws no gap marker.
  const code = component.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(code, /…|gap|ellipsis/i);
  assert.doesNotMatch(css, /\.pg-gap\b/);
});

test('phones: 3 numbers in a sliding window, always inside the 5-page one', () => {
  assert.equal(PAGE_WINDOW_COMPACT, 3);
  assert.deepEqual(pageWindow(1, 12, 3), [1, 2, 3]);
  assert.deepEqual(pageWindow(7, 12, 3), [6, 7, 8]);
  assert.deepEqual(pageWindow(12, 12, 3), [10, 11, 12]);
  for (let last = 1; last <= 20; last += 1) {
    for (let page = 1; page <= last; page += 1) {
      const wide = pageWindow(page, last);
      for (const n of pageWindow(page, last, 3)) assert.ok(wide.includes(n), `${n} (page ${page} of ${last})`);
    }
  }
  // The outer numbers and « » are marked .pg-wide and hidden at ≤480px, with the noun and dividers.
  assert.match(component, /const compact = new Set\(pageWindow\(page, last, PAGE_WINDOW_COMPACT\)\);/);
  assert.match(component, /className=\{compact\.has\(item\) \? undefined : 'pg-wide'\}/);
  assert.match(component, /step\('First page', '«', 1, atFirst, true\)/);
  assert.match(component, /step\('Last page', '»', last, atLast, true\)/);
  assert.match(css, /@media \(max-width: 480px\)\{[^}]*\.pg-foot\{flex-direction:column;justify-content:center;align-items:center;text-align:center\}\s*\.pg-noun,\.pg-wide,\.pg-divider\{display:none\}\s*\.pg-btn\{width:38px;height:38px\}/);
});

test('first and last page: « ‹ or › » are aria-disabled, greyed, without hover; a click does nothing', () => {
  assert.match(component, /const atFirst = page <= 1;/);
  assert.match(component, /const atLast = page >= last;/);
  assert.match(component, /step\('Previous page', '‹', page - 1, atFirst\)/);
  assert.match(component, /step\('Next page', '›', page \+ 1, atLast\)/);
  assert.match(component, /aria-disabled=\{disabled \|\| undefined\}/);
  assert.match(component, /if \(next < 1 \|\| next > last \|\| next === page\) return;/);
  assert.match(css, /\.pg-btn\[aria-disabled="true"\]\{color:var\(--pg-text-disabled\);cursor:default\}/);
  assert.match(css, /\.pg-btn:hover:not\(\[aria-disabled="true"\]\):not\(\.is-current\)\{background:var\(--pg-fill-ghost-hover\)\}/);
});

test('one page only: the group is hidden, "Showing … of …" stays', () => {
  assert.match(component, /\{last > 1 && \(\s*<nav className="pg-nav" aria-label="Pagination">/);
  assert.match(component, /Showing <b>\{from\}–\{to\}<\/b> of <b>\{total\}<\/b><span className="pg-noun"> \{noun\}<\/span>/);
  assert.ok(component.indexOf('pg-count') < component.indexOf('{last > 1 &&'), 'the count is outside the condition');
  assert.equal(lastPageOf(10), 1);
  assert.equal(lastPageOf(11), 2);
  assert.deepEqual(pageRange(1, PAGE_SIZE, 7), { from: 1, to: 7 });
});

test('accessibility: nav label, icon-only buttons with labels, aria-current on the current page', () => {
  assert.match(component, /<nav className="pg-nav" aria-label="Pagination">/);
  for (const label of ['First page', 'Previous page', 'Next page', 'Last page']) assert.match(component, new RegExp(`'${label}'`));
  assert.match(component, /aria-label=\{label\}/);
  assert.match(component, /<span aria-hidden="true">\{symbol\}<\/span>/);
  assert.match(component, /aria-current=\{item === page \? 'page' : undefined\}/);
  assert.match(component, /aria-label=\{`Page \$\{item\}`\}/);
  // Order: « ‹ | numbers | › ».
  const order = ["'First page'", "'Previous page'", 'pg-divider', 'pg-pages', 'pg-divider', "'Next page'", "'Last page'"];
  let at = -1;
  for (const mark of order) {
    const next = component.indexOf(mark, at + 1);
    assert.ok(next > at, mark);
    at = next;
  }
});

test('styles: one rounded group, 30px round buttons, maroon current page, colours from the theme', () => {
  assert.match(css, /\.pg-nav\{\s*display:inline-flex;align-items:center;gap:2px;padding:3px;min-width:0;\s*border:\.5px solid var\(--pg-border-strong\);border-radius:999px;\s*\}/);
  assert.match(css, /\.pg-btn\{\s*display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;padding:0;\s*border:0;border-radius:999px;background:transparent;/);
  assert.match(css, /\.pg-btn\.is-current\{background:var\(--pg-current\);color:#fff;cursor:default\}/);
  assert.match(css, /--pg-current:#6F1D2A;/);
  assert.match(css, /\.pg-count\{font-size:13px;color:var\(--pg-text-secondary\);/);
  assert.match(css, /\.pg-count b\{color:var\(--pg-text-primary\);font-weight:500\}/);
  // Light and dark: the colours come from the surface's ink (shell token, else the system --ink / --muted).
  assert.match(css, /--pg-text-primary:var\(--pg2-ink,var\(--ink\)\);/);
  assert.match(css, /--pg-text-secondary:var\(--pg2-muted,var\(--muted\)\);/);
  assert.match(css, /--pg-text-disabled:color-mix\(in srgb,var\(--pg-text-primary\) 32%,transparent\);/);
  assert.match(css, /--pg-fill-ghost-hover:color-mix\(in srgb,var\(--pg-text-primary\) 7%,transparent\);/);
});

test('"Showing 11–20 of 47" and the rows of a page', () => {
  assert.deepEqual(pageRange(1, PAGE_SIZE, 47), { from: 1, to: 10 });
  assert.deepEqual(pageRange(2, PAGE_SIZE, 47), { from: 11, to: 20 });
  assert.deepEqual(pageRange(5, PAGE_SIZE, 47), { from: 41, to: 47 });
  assert.deepEqual(pageRange(1, PAGE_SIZE, 0), { from: 0, to: 0 });
  const rows = Array.from({ length: 47 }, (_, index) => index + 1);
  assert.deepEqual(pageSlice(rows, 5), [41, 42, 43, 44, 45, 46, 47]);
  assert.deepEqual(pageSlice(rows, 2), [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
});

test('the page is read from and written to the URL; page 1 has no parameter', () => {
  assert.equal(readPage('?page=3'), 3);
  assert.equal(readPage(''), 1);
  for (const bad of ['?page=0', '?page=-2', '?page=abc', '?page=2.5']) assert.equal(readPage(bad), 1, bad);
  assert.equal(withPage('?q=ana&action=approved', 3).toString(), 'q=ana&action=approved&page=3', 'filters kept');
  assert.equal(withPage('?q=ana&page=3', 1).toString(), 'q=ana');
  // A second list on the same screen keeps its own parameter.
  assert.equal(readPage('?page=2&personnelPage=4', 'personnelPage'), 4);
  assert.equal(withPage('?page=2', 3, 'personnelPage').toString(), 'page=2&personnelPage=3');
  assert.match(hook, /setSearchParams\(params\);/);
});

test('past the last page shows the last page', () => {
  assert.equal(clampPage(9, 4), 4);
  assert.equal(clampPage(0, 4), 1);
  assert.equal(clampPage(2, 4), 2);
  for (const page of Object.values(PAGES)) {
    assert.match(page, /setSearchParams\(withPage\(window\.location\.search, lastPage\), \{ replace: true \}\)/);
  }
  assert.match(hook, /const page = clampPage\(wanted, lastPageOf\(list\.length\)\);/);
});

test('a filter or search change goes back to page 1', () => {
  const params = new URLSearchParams('?q=ana&page=4');
  params.set('action', 'approved');
  assert.equal(resetPage(params).toString(), 'q=ana&action=approved');

  // Audit log and Users: the search box, each filter and Clear filters.
  for (const name of ['audit', 'users']) {
    const page = PAGES[name];
    assert.match(page, /function setFilter\(key, value\) \{[\s\S]*?const next = resetPage\(new URLSearchParams\(window\.location\.search\)\);/, name);
    assert.match(page, /function clearFilters\(\) \{\s*const next = resetPage\(/, name);
  }
  // Approvals: the tab and every filter go through updateQuery.
  assert.match(PAGES.approvals, /function updateQuery\(changes\) \{\s*const next = resetPage\(new URLSearchParams\(searchParams\)\);/);
  // Lists filtered on the client: the hook's resetKey.
  assert.match(hook, /if \(lastKey\.current === resetKey\) return;/);
  assert.match(hook, /setSearchParams\(withPage\(window\.location\.search, 1, param\), \{ replace: true \}\);/);
  for (const [file, key] of [
    ['pages/AuditTrail.jsx', "resetKey: [q, action, recordType, dateFilter].join('|')"],
    ['pages/Projects.jsx', "resetKey: [search, status, agency, program].join('|')"],
    ['pages/program/ProgramProjects.jsx', 'resetKey: queryKey'],
    ['pages/finance/FinancePurchaseRequests.jsx', 'resetKey: status'],
    ['pages/program/ProgramExecutiveReport.jsx', 'resetKey: funder'],
  ]) {
    assert.ok(source(file).includes(key), `${file}: ${key}`);
  }
  // Transactions (server paged): a filter change drops ?page=.
  assert.match(source('pages/leader/Transactions.jsx'), /if \(!\('page' in changes\)\) next\.delete\('page'\);/);
});

test('changing page scrolls smoothly to the top of the list (instantly with reduced motion)', () => {
  assert.match(component, /target\.scrollIntoView\(\{ behavior: reduce \? 'auto' : 'smooth', block: 'start' \}\)/);
  // A page change is a history entry (Back works); filters replace the entry.
  for (const page of [PAGES.audit, PAGES.users]) {
    assert.match(page, /function changePage\(next\) \{\s*setSearchParams\(withPage\(window\.location\.search, next\)\);/);
  }
});

test('the lists that are paged now', () => {
  const paged = [
    'pages/leader/Transactions.jsx',
    'pages/leader/MyRequests.jsx',
    'pages/finance/FinancePayroll.jsx',
    'pages/finance/FinancePurchaseRequests.jsx',
    'pages/program/ProgramProjects.jsx',
    'pages/program/ProgramProjectDetail.jsx',
    'pages/program/ProgramExecutiveReport.jsx',
    'pages/AuditTrail.jsx',
    'pages/Projects.jsx',
    'components/personnel/PersonnelSection.jsx',
    'components/projects/ProjectDocumentsSection.jsx',
    'components/projects/PurchaseRequestsSection.jsx',
  ];
  for (const file of paged) assert.match(source(file), /<Pagination\b/, file);
  // Project page tabs: each list has its own page parameter.
  const detail = source('pages/program/ProgramProjectDetail.jsx');
  for (const param of ['releasesPage', 'teamPage', 'expensesPage', 'activityPage']) {
    assert.match(detail, new RegExp(`param: '${param}'`), param);
  }
});

test('not paged on purpose: Form B / LIB, PR items, Balancing query, Quarterly report, LIB checks, import preview, Overview cards', () => {
  for (const file of [
    'components/projects/FormBTable.jsx',
    'components/PurchaseRequestItemsTable.jsx',
    'pages/assistant/BalancingQuery.jsx',
    'components/reports/QuarterlyReportCard.jsx',
    'components/projects/LibChecks.jsx',
    'components/projects/FormBImport.jsx',
    'pages/dashboards/ResearcherDashboard.jsx',
    'pages/dashboards/ProjectLeaderDashboard.jsx',
    'pages/dashboards/ProgramLeaderDashboard.jsx',
    'pages/dashboards/ResearchAssistantDashboard.jsx',
    'pages/dashboards/FinanceDashboard.jsx',
  ]) {
    assert.doesNotMatch(source(file), /<Pagination\b|usePagedRows|pageSlice/, file);
  }
});

test('totals under a paged list are for every filtered row: "Total (all n)"', () => {
  const tx = source('pages/leader/Transactions.jsx');
  assert.match(tx, /<th scope="row" colSpan=\{3\}>Total \(all \{meta\?\.total \?\? 0\}\)<\/th>\s*<td className="num">\{peso\(meta\?\.amount \?\? 0\)\}<\/td>/);
  const disb = source('components/disbursements/DisbursementsView.jsx');
  assert.match(disb, /Total \(all \{rows\.length\} · \{scope\}\)<\/th>\s*<td className="num">\{peso\(meta\?\.amount \?\? 0\)\}<\/td>/);
});
