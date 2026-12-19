import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// No JSX renderer is set up for node:test, so the page and its styles are
// checked by source.
const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const page = source('pages/assistant/PurchaseRequests.jsx');
const css = source('styles/global.css');

test('Purchase requests: client-side paging wired through the shared helpers', () => {
  assert.match(page, /import \{ useRef, useState \} from 'react';/);
  assert.match(page, /import Pagination from '\.\.\/\.\.\/components\/common\/Pagination';/);
  assert.match(page, /import \{ PAGE_SIZE, pageSlice \} from '\.\.\/\.\.\/lib\/pagination';/);
  assert.doesNotMatch(page, /PER_PAGE/, 'the shared PAGE_SIZE (10), not a size of its own');
  // The list page lives in the URL (?page=) and clamps to the last page.
  assert.match(page, /const page = Math\.max\(1, Number\(get\('page'\)\) \|\| 1\);/);
  assert.match(page, /const top = useRef\(null\);/);
  assert.match(page, /<div className="ld-page" ref=\{top\}>/);
});

test('Purchase requests: the expanded line items are a two-column grid, PAGE_SIZE a page', () => {
  assert.match(page, /const roomLast = Math\.max\(1, Math\.ceil\(lines\.length \/ PAGE_SIZE\)\);/);
  assert.match(page, /const roomCurrent = Math\.min\(roomPage, roomLast\);/);
  assert.match(page, /const roomShown = pageSlice\(lines, roomCurrent, PAGE_SIZE\);/);
  assert.match(page, /<ul className="ld-mini-list pr-room-grid">/);
  assert.match(page, /roomShown\.map\(\(line\) =>/);
  assert.match(page, /<Pagination page=\{roomCurrent\} total=\{lines\.length\} perPage=\{PAGE_SIZE\} noun="line items" onChange=\{setRoomPage\} \/>/);
  // Opening the panel starts at page 1.
  assert.match(page, /if \(!roomOpen\) setRoomPage\(1\);/);
});

test('Purchase requests: the table is sliced PAGE_SIZE a page and the footer sits in the card', () => {
  assert.match(page, /const last = Math\.max\(1, Math\.ceil\(items\.length \/ PAGE_SIZE\)\);/);
  assert.match(page, /const currentPage = Math\.min\(page, last\);/);
  assert.match(page, /const shown = pageSlice\(items, currentPage, PAGE_SIZE\);/);
  assert.match(page, /<section className="program-card ld-list-card pr-list-card">/);
  assert.match(page, /<SubmissionTable items=\{shown\}/);
  assert.match(page, /<Pagination page=\{currentPage\} total=\{items\.length\} perPage=\{PAGE_SIZE\} noun="purchase requests" scrollTarget=\{top\} onChange=\{\(next\) => update\(\{ page: next > 1 \? String\(next\) : '' \}\)\} \/>/);
});

test('Purchase requests: status chips with counts go back to page 1; the rows keep their behaviour', () => {
  // Every request arrives at once; the chips count and filter them here.
  assert.match(page, /\?tab=all&type=purchase_request/);
  assert.match(page, /const chips = statusChips\(all, purchaseRequestLabel, PURCHASE_REQUEST_ORDER\);/);
  assert.match(page, /<StatusChips chips=\{chips\} value=\{status\} onChange=\{\(key\) => update\(\{ status: key, page: '' \}\)\} \/>/);
  assert.match(page, /<StatusNotes notes=\{notes\} \/>/);
  assert.doesNotMatch(page, /<select id="ra-pr-status"/, 'chips replace the Status dropdown');
  // The chips stay when a filter is chosen: only an empty project says "No purchase request".
  assert.match(page, /isEmpty=\{all\.length === 0\}/);
  assert.match(page, /pillType="purchase_request"/);
  // Resubmit is the Research Assistant's (the Project Leader reads the same page).
  assert.match(page, /onResubmit=\{encode \? actions\.resubmit : null\}/);
  assert.match(page, /New purchase request/);
  assert.match(source('components/assistant/SubmissionTable.jsx'), /<th scope="col">Status<\/th>/);
});

test('Purchase requests styles: the grid collapses to one column; the compact table has fixed columns', () => {
  assert.match(css, /\.pr-room-grid\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\);column-gap:28px\}/);
  assert.match(css, /\.pr-room-grid li:nth-child\(2\)\{border-top:none;padding-top:2px\}/);
  // The ≤900px breakpoint puts the line items back in one column.
  assert.match(css, /@media \(max-width: 900px\)\{\s*\.pr-room-grid\{grid-template-columns:1fr\}\s*\.pr-room-grid li:nth-child\(2\)\{border-top:1px solid var\(--pg2-line\);padding-top:11px\}\s*\}/);
  // Fixed desktop columns so page 2 (a new table) keeps the same left edges.
  // (The shared compact table, the same on Expenses and Tracking: compactLists.test.js.)
  // The Reference column follows the longest reference (120–220px): auto layout.
  assert.match(css, /@media \(min-width:901px\)\{\s*\.ra-table\.is-compact\{table-layout:auto\}/);
});

test('the record modal Download menu opens to the right and stays inside the dialog', () => {
  // The panel's Download button sits at the modal's left edge: a right-aligned
  // 180px menu would run off it, so this one follows the button's left edge
  // (align="start") from a fixed position that the dialog clips nowhere.
  const panel = source('components/assistant/AssistantRecordPanel.jsx');
  assert.match(panel, /<PurchaseRequestDownload requestId=\{item\.id\} reference=\{item\.reference\} fixed align="start" \/>/);
  assert.match(source('components/PurchaseRequestDownload.jsx'), /fixed=\{fixed\}/);
  assert.match(source('components/DownloadMenu.jsx'), /fixed=\{fixed\}/);
  const menu = source('components/ActionMenu.jsx');
  assert.match(menu, /closest\('\[role="dialog"\]'\)\?\.getBoundingClientRect\(\)/);
  assert.match(menu, /actionMenuPlacement\(\{ button, menu, bounds, align \}\)/);
});
