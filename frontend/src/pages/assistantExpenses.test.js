import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// No JSX renderer is set up for node:test, so the page and its styles are
// checked by source.
const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const page = source('pages/assistant/AssistantExpenses.jsx');
const css = source('styles/global.css');

test('Expenses: client-side paging wired through the shared helpers', () => {
  assert.match(page, /import \{ useRef, useState \} from 'react';/);
  assert.match(page, /import Pagination from '\.\.\/\.\.\/components\/common\/Pagination';/);
  assert.match(page, /import \{ pageSlice \} from '\.\.\/\.\.\/lib\/pagination';/);
  assert.match(page, /const PER_PAGE = 8;/);
  assert.match(page, /const page = Math\.max\(1, Number\(get\('page'\)\) \|\| 1\);/);
  assert.match(page, /const top = useRef\(null\);/);
  assert.match(page, /<div className="ld-page" ref=\{top\}>/);
});

test('Expenses: the table receives one page and the footer sits in the card', () => {
  assert.match(page, /const last = Math\.max\(1, Math\.ceil\(items\.length \/ PER_PAGE\)\);/);
  assert.match(page, /const currentPage = Math\.min\(page, last\);/);
  assert.match(page, /const shown = pageSlice\(items, currentPage, PER_PAGE\);/);
  assert.match(page, /<section className="program-card ra-expenses-card">/);
  assert.match(page, /<SubmissionTable items=\{shown\} caption="My expenses"/);
  assert.match(page, /<Pagination page=\{currentPage\} total=\{items\.length\} perPage=\{PER_PAGE\} noun="expenses" scrollTarget=\{top\} onChange=\{\(next\) => update\(\{ page: next > 1 \? String\(next\) : '' \}\)\} \/>/);
});

test('Expenses: the Status filter goes back to page 1; rows keep their behaviour', () => {
  assert.match(page, /onChange=\{\(event\) => update\(\{ status: event\.target\.value, page: '' \}\)\}/);
  assert.match(page, /onOpen=\{\(item\) => update\(\{ open: item\.key, expense: '' \}\)\}/);
  // The shared table (used by the Purchase requests page too) is not modified.
  assert.match(source('components/assistant/SubmissionTable.jsx'), /<th scope="col">Status and next step<\/th>/);
});

test('Expenses: Missing receipts stays the second card of the same row', () => {
  const row = page.slice(page.indexOf('<div className="pl-row pl-row-main ra-expenses-layout">'), page.indexOf('</LoadState>', page.indexOf('<div className="pl-row pl-row-main ra-expenses-layout">')));
  assert.match(row, /<section className="program-card ra-expenses-card">/);
  assert.match(row, /<section className="program-card">[\s\S]*program-card-title">Missing receipts</);
  assert.ok(row.indexOf('My expenses') < row.indexOf('Missing receipts'));
  // The shared 1.6fr / 1fr split stays the default; only wide desktops give
  // the table more room (2:1) so it wraps less. One column below 900px.
  assert.match(css, /\.pl-row-main\{grid-template-columns:minmax\(0,1\.6fr\) minmax\(0,1fr\)\}/);
  assert.match(css, /@media \(max-width: 900px\)\{\s*\.pl-row-main,\.pl-row-charts,\.pl-row-trend\{grid-template-columns:1fr\}/);
});

test('Expenses styles: fixed columns only on the wide desktop', () => {
  assert.match(
    css,
    /@media \(min-width:1200px\)\{\s*\.ra-expenses-layout\{grid-template-columns:minmax\(0,2fr\) minmax\(0,1fr\)\}\s*\.ra-expenses-card \.ra-table\{table-layout:fixed\}\s*\.ra-expenses-card \.ra-table th:nth-child\(1\)\{width:124px\}\s*\.ra-expenses-card \.ra-table th:nth-child\(3\)\{width:120px\}\s*\.ra-expenses-card \.ra-table th:nth-child\(4\)\{width:34%\}\,?\s*\}/,
  );
});
