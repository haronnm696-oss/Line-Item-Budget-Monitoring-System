import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PAGE_SIZE, clampPage, lastPageOf, pageItems, pageRange, pageSlice, readPage, resetPage, withPage,
} from './pagination.js';

// No JSX renderer is set up for node:test, so the component is checked by source.
const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const component = source('components/common/Pagination.jsx');
const PAGES = {
  audit: source('pages/program/ProgramAudit.jsx'),
  approvals: source('pages/program/ProgramApprovals.jsx'),
  users: source('pages/program/ProgramUsers.jsx'),
};

test('10 rows a page, set in one place and matching the server default', () => {
  assert.equal(PAGE_SIZE, 10);
  assert.equal(lastPageOf(47), 5);
  assert.equal(lastPageOf(40), 4);
  assert.equal(lastPageOf(0), 1, 'an empty list still has page 1');
  assert.match(source('../../backend/app/Support/Paging.php'), /public const DEFAULT_PER_PAGE = 10;/);
  // The pages use the shared constant, never a number of their own.
  for (const [name, page] of Object.entries(PAGES)) {
    assert.doesNotMatch(page, /PAGE_SIZE = |per_page: \d|perPage=\{\d/, name);
  }
});

test('ellipsis: 20 pages on page 5 shows 1 … 4 5 6 … 20', () => {
  assert.deepEqual(pageItems(5, 20), [1, 'gap', 4, 5, 6, 'gap', 20]);
});

test('ellipsis keeps the first, last and neighbouring pages; a one-page gap shows the page', () => {
  assert.deepEqual(pageItems(1, 20), [1, 2, 'gap', 20]);
  assert.deepEqual(pageItems(20, 20), [1, 'gap', 19, 20]);
  assert.deepEqual(pageItems(3, 20), [1, 2, 3, 4, 'gap', 20], '1 2 3 4, not 1 … 2 3 4');
  assert.deepEqual(pageItems(4, 20), [1, 2, 3, 4, 5, 'gap', 20], 'a gap of only page 2 shows 2');
  assert.deepEqual(pageItems(17, 20), [1, 'gap', 16, 17, 18, 19, 20]);
  assert.deepEqual(pageItems(3, 5), [1, 2, 3, 4, 5]);
  assert.deepEqual(pageItems(2, 2), [1, 2]);
  assert.deepEqual(pageItems(9, 4), [1, 2, 3, 4], 'a page past the end counts as the last page');
});

test('Prev is disabled on the first page and Next on the last page', () => {
  assert.match(component, /aria-label="Previous page"\s+disabled=\{page <= 1\}/);
  assert.match(component, /aria-label="Next page"\s+disabled=\{page >= last\}/);
  // A click outside the range does nothing.
  assert.match(component, /if \(next < 1 \|\| next > last \|\| next === page\) return;/);
});

test('no page controls when everything fits on one page', () => {
  assert.match(component, /\{last > 1 && \(\s*<nav className="pg-nav" aria-label="Pagination">/);
  assert.equal(lastPageOf(10), 1);
  assert.equal(lastPageOf(11), 2);
});

test('accessibility: nav label, aria-current on the current page, labelled Prev / Next', () => {
  assert.match(component, /<nav className="pg-nav" aria-label="Pagination">/);
  assert.match(component, /aria-current=\{item === page \? 'page' : undefined\}/);
  assert.match(component, /aria-label=\{`Page \$\{item\}`\}/);
  assert.match(component, /<li key=\{`gap-\$\{index\}`\} className="pg-gap" aria-hidden="true">…<\/li>/);
  // Narrow screens: "Page 3 of 5" between Prev and Next.
  assert.match(component, /<span className="pg-compact">Page \{page\} of \{last\}<\/span>/);
});

test('"Showing 11–20 of 47" and the rows of a page', () => {
  assert.deepEqual(pageRange(1, PAGE_SIZE, 47), { from: 1, to: 10 });
  assert.deepEqual(pageRange(2, PAGE_SIZE, 47), { from: 11, to: 20 });
  assert.deepEqual(pageRange(5, PAGE_SIZE, 47), { from: 41, to: 47 });
  assert.deepEqual(pageRange(1, PAGE_SIZE, 0), { from: 0, to: 0 });
  const rows = Array.from({ length: 47 }, (_, index) => index + 1);
  assert.deepEqual(pageSlice(rows, 5), [41, 42, 43, 44, 45, 46, 47]);
  assert.deepEqual(pageSlice(rows, 2), [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  assert.match(component, /Showing \{from\}–\{to\} of \{total\} \{noun\}/);
});

test('page numbers and ellipsis for 10 a page: 200 rows is 20 pages', () => {
  const last = lastPageOf(200);
  assert.equal(last, 20);
  assert.deepEqual(pageItems(5, last), [1, 'gap', 4, 5, 6, 'gap', 20]);
  assert.deepEqual(pageItems(1, lastPageOf(47)), [1, 2, 'gap', 5]);
});

test('the page is read from and written to the URL; page 1 has no parameter', () => {
  assert.equal(readPage('?page=3'), 3);
  assert.equal(readPage(''), 1);
  for (const bad of ['?page=0', '?page=-2', '?page=abc', '?page=2.5']) assert.equal(readPage(bad), 1, bad);
  assert.equal(withPage('?q=ana&action=approved', 3).toString(), 'q=ana&action=approved&page=3', 'filters kept');
  assert.equal(withPage('?q=ana&page=3', 1).toString(), 'q=ana');
});

test('past the last page shows the last page', () => {
  assert.equal(clampPage(9, 4), 4);
  assert.equal(clampPage(0, 4), 1);
  assert.equal(clampPage(2, 4), 2);
  // An old ?page=4 link from 15 a page, 47 rows: still fits (5 pages now); ?page=9 goes to 5.
  assert.equal(clampPage(4, lastPageOf(47)), 4);
  assert.equal(clampPage(9, lastPageOf(47)), 5);
  for (const page of Object.values(PAGES)) {
    assert.match(page, /setSearchParams\(withPage\(window\.location\.search, lastPage\), \{ replace: true \}\)/);
  }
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
    assert.match(page, /const next = resetPage\(new URLSearchParams\(window\.location\.search\)\);\s*if \((value|term)\) next\.set\('q', (value|term)\);/, name);
  }
  // Approvals: the tab and every filter go through updateQuery.
  assert.match(PAGES.approvals, /function updateQuery\(changes\) \{\s*const next = resetPage\(new URLSearchParams\(searchParams\)\);/);
});

test('Load more is gone from every Program Leader list', () => {
  for (const [name, page] of Object.entries(PAGES)) {
    assert.doesNotMatch(page, /Load more|loadMore|visibleCount|has_more/, name);
    assert.match(page, /<Pagination/, name);
    assert.match(page, /scrollTarget=\{listTop\}/, name);
  }
  assert.match(PAGES.audit, /per_page: PAGE_SIZE/);
  assert.match(PAGES.users, /per_page: PAGE_SIZE/);
  // Approvals arrive whole: cut into pages on the client.
  assert.match(PAGES.approvals, /const pageRows = pageSlice\(approvals, shownPage\);/);
});

test('changing page scrolls smoothly to the top of the list (instantly with reduced motion)', () => {
  assert.match(component, /target\.scrollIntoView\(\{ behavior: reduce \? 'auto' : 'smooth', block: 'start' \}\)/);
  // A page change is a history entry (Back works); filters replace the entry.
  for (const page of [PAGES.audit, PAGES.users]) {
    assert.match(page, /function changePage\(next\) \{\s*setSearchParams\(withPage\(window\.location\.search, next\)\);/);
  }
});

test('while another page loads, the current rows stay (dimmed) instead of a loading block', () => {
  for (const page of [PAGES.audit, PAGES.users]) {
    assert.match(page, /const shown = current \?\? \(!error && result\?\.filterKey === filterKey \? result : null\);/);
    assert.match(page, /const loading = !shown && !error;/);
    assert.match(page, /pg-stale/);
  }
});

test('Users and roles: ?user= without a page lets the server open that person\'s page', () => {
  assert.match(PAGES.users, /const pageNumber = pageValue \|\| \(params\.user \? '' : '1'\);/);
  assert.match(PAGES.users, /const page = shown\?\.meta\?\.page \?\? readPage\(searchParams\);/);
});

test('styles: outline buttons of one height, maroon current page, top border, narrow-screen layout', () => {
  const css = source('styles/global.css');
  assert.match(css, /\.pg-foot\{[^}]*justify-content:space-between[^}]*border-top:1px solid #F1ECE4\}/);
  assert.match(css, /\.pg-btn\{[^}]*min-width:44px;min-height:44px[^}]*border:1px solid var\(--pg-border\);border-radius:10px;background:#fff/);
  assert.match(css, /\.pg-btn\.is-current\{background:var\(--pg-brand\);border-color:var\(--pg-brand\);color:#fff/);
  assert.match(css, /\.pg-btn:disabled\{opacity:\.45;cursor:not-allowed\}/);
  assert.match(css, /@media \(max-width: 640px\)\{\s*\.pg-foot\{flex-direction:column;align-items:stretch\}\s*\.pg-nav\{justify-content:space-between\}\s*\.pg-pages\{display:none\}\s*\.pg-compact\{display:inline\}/);
  assert.doesNotMatch(css, /\.pa-more\{/);
});
