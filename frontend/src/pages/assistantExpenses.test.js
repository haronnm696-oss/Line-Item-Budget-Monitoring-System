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
  assert.match(page, /import \{ PAGE_SIZE, pageSlice \} from '\.\.\/\.\.\/lib\/pagination';/);
  assert.doesNotMatch(page, /PER_PAGE/, 'the shared PAGE_SIZE (10), not a size of its own');
  assert.match(page, /const page = Math\.max\(1, Number\(get\('page'\)\) \|\| 1\);/);
  assert.match(page, /const top = useRef\(null\);/);
  assert.match(page, /<div className="ld-page" ref=\{top\}>/);
});

test('Expenses: the table receives one page and the footer sits in the card', () => {
  assert.match(page, /const last = Math\.max\(1, Math\.ceil\(items\.length \/ PAGE_SIZE\)\);/);
  assert.match(page, /const currentPage = Math\.min\(page, last\);/);
  assert.match(page, /const shown = pageSlice\(items, currentPage, PAGE_SIZE\);/);
  assert.match(page, /<section className="program-card ra-expenses-card">/);
  assert.match(page, /<SubmissionTable items=\{shown\} caption="Project expenses"/);
  assert.match(page, /<Pagination page=\{currentPage\} total=\{items\.length\} perPage=\{PAGE_SIZE\} noun="expenses" scrollTarget=\{top\} onChange=\{\(next\) => update\(\{ page: next > 1 \? String\(next\) : '' \}\)\} \/>/);
});

test('Expenses: status chips with counts go back to page 1; rows keep their behaviour', () => {
  // Every expense arrives at once; the chips count and filter them here.
  assert.match(page, /\?tab=all&type=expense/);
  assert.match(page, /const chips = statusChips\(all, expenseLabel, EXPENSE_ORDER\);/);
  assert.match(page, /const status = chipValue\(get\('status'\), chips\);/);
  assert.match(page, /onChange=\{\(key\) => update\(\{ status: key, receipt: '', page: '' \}\)\}/);
  assert.doesNotMatch(page, /<select/, 'chips replace the Status dropdown');
  assert.match(page, /onOpen=\{\(item\) => update\(\{ open: item\.key, expense: '' \}\)\}/);
});

test('Expenses: no Missing receipts card; a pill beside the title says it and filters', () => {
  assert.doesNotMatch(page, /Missing receipts/);
  assert.doesNotMatch(page, /ra-expenses-layout|pl-row-main/, 'the table is full width');
  // Every expense of the project (each row says who prepared it): "Project expenses", no "by you".
  assert.match(page, /<div className="program-card-head sc-head">\s*\{\/\*[^*]*\*\/\}\s*<div className="program-card-title">Project expenses<\/div>/);
  assert.doesNotMatch(page, /Recorded by you|My expenses/);
  // The pill: green when every paid expense has a receipt, red with the count otherwise.
  assert.match(page, /<span className="sc-receipts is-ok" role="status">\s*<span aria-hidden="true">✓<\/span> Every paid expense has a receipt/);
  assert.match(page, /className="sc-receipts is-missing"\s*aria-pressed=\{onlyMissing\}/);
  assert.match(page, /\{missingReceiptText\(missing\.length\)\}/);
  // Pressing it shows only those expenses (the server's compliance rule: receipt_missing), on page 1.
  assert.match(page, /const missing = all\.filter\(\(item\) => item\.receipt_missing\);/);
  assert.match(page, /update\(onlyMissing \? \{ receipt: '', page: '' \} : \{ receipt: 'missing', status: '', page: '' \}\)/);
  assert.match(page, /const items = onlyMissing \? missing : filterByChip\(all, status, expenseLabel\);/);
  assert.match(css, /\.sc-receipts\.is-ok\{background:var\(--pg-healthy-bg\);color:var\(--pg-healthy\)\}/);
  assert.match(css, /\.sc-receipts\.is-missing\{background:var\(--pg-risk-bg\);color:var\(--pg-risk\)/);
});
