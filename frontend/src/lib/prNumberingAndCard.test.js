import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { newRequestCardLabel } from './routing.js';
import { purchaseRequestText } from './transactionDetails.js';

// No JSX renderer is set up for node:test, so the pages are checked by source.
const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const page = source('../pages/assistant/PurchaseRequests.jsx');
const dialog = source('../components/assistant/PurchaseRequestDialog.jsx');

test('the card header is one line with the line-item count', () => {
  assert.equal(newRequestCardLabel(16), 'What a new purchase request can use (16 line items)');
  assert.equal(newRequestCardLabel(1), 'What a new purchase request can use (1 line item)');
  assert.equal(newRequestCardLabel(undefined), 'What a new purchase request can use (0 line items)');
});

test('the card is collapsed by default and opens with a chevron button', () => {
  assert.match(page, /const \[roomOpen, setRoomOpen\] = useState\(false\);/);
  assert.match(page, /aria-expanded=\{roomOpen\}\s*aria-controls="ra-pr-room-list"/);
  assert.match(page, /onClick=\{\(\) => \{\s*if \(!roomOpen\) setRoomPage\(1\);\s*setRoomOpen\(\(value\) => !value\);\s*\}\}/);
  assert.match(page, /className="pr-room-chevron"/);
  assert.match(page, /\{newRequestCardLabel\(lines\.length\)\}/);
  // The list sits in the controlled region, hidden until opened.
  const region = page.slice(page.indexOf('<div id="ra-pr-room-list"'), page.indexOf('</section>', page.indexOf('<div id="ra-pr-room-list"')));
  assert.match(region, /hidden=\{!roomOpen\}/);
  assert.match(region, /<ul className="ld-mini-list pr-room-grid">/);
  // The control is a real button, at least 44px tall, with the focus outline.
  const css = source('../styles/global.css');
  assert.match(css, /\.pr-room-toggle\{[^}]*min-height:44px/);
  assert.match(css, /\.pr-room-toggle:focus-visible\{outline:2px solid var\(--pg-brand\)/);
  assert.match(css, /\.pr-room-toggle\[aria-expanded="true"\] \.pr-room-chevron\{transform:rotate\(90deg\)\}/);
});

test('the PR dialog keeps its hint when a line item is picked', () => {
  assert.match(dialog, /<div className="ld-hint">\{newRequestHint\(room\.available, room\.inRouting\)\}<\/div>/);
});

test('purchase requests show the sequential reference, never PR-{id}', () => {
  // The dialog names the request by its reference (edit title and the "Saved" message).
  assert.match(dialog, /Edit purchase request\$\{request\.reference \? ` \$\{request\.reference\}` : ''\}/);
  assert.match(dialog, /reference: data\.purchase_request\.reference/);
  assert.match(dialog, /const reference = step\.reference \?\? request\?\.reference \?\? null;/);
  // Finance and Program Leader lists use the server's reference (the office PR No. first when set).
  const finance = source('../pages/finance/FinancePurchaseRequests.jsx');
  assert.doesNotMatch(finance, /`PR-\$\{row\.id\}`/);
  assert.match(finance, /row\.pr_no \|\| row\.reference/);
  assert.match(source('../components/projects/PurchaseRequestsSection.jsx'), /\{row\.reference && <div className="project-code">\{row\.reference\}<\/div>\}/);
  // The transaction details read the reference the server sends.
  assert.equal(purchaseRequestText({ id: 41, reference: 'PR-2026-003', purpose: 'Glassware' }), 'PR-2026-003 · Glassware');
});
