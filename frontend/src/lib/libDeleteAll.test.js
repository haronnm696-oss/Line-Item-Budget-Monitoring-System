import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { deleteAllLineItems, projectCodeMatches } from './libStatus.js';

// No JSX renderer is set up for node:test, so the editor is checked by source.
const section = readFileSync(new URL('../components/projects/LibSection.jsx', import.meta.url), 'utf8');

const lib = (status, deleteAll, canEdit = true) => ({ status, can_edit: canEdit, delete_all: deleteAll });
const free = { shown: true, allowed: true, reason: null, count: 12, total: 750000 };

test('"Delete all line items" shows only to the Project Leader while Draft or Returned with line items', () => {
  for (const status of ['draft', 'returned']) {
    assert.deepEqual(deleteAllLineItems(lib(status, free)), { shown: true, disabled: false, reason: null, count: 12, total: 750000 }, status);
  }
  for (const status of ['submitted', 'approved']) {
    assert.equal(deleteAllLineItems(lib(status, free)).shown, false, status);
  }
  // Not the Project Leader (can_edit false), nothing to delete, or no state from the server.
  assert.equal(deleteAllLineItems(lib('draft', free, false)).shown, false);
  assert.equal(deleteAllLineItems(lib('draft', { ...free, count: 0 })).shown, false);
  assert.equal(deleteAllLineItems(lib('draft', { ...free, shown: false })).shown, false);
  assert.equal(deleteAllLineItems(lib('draft', undefined)).shown, false);
  assert.equal(deleteAllLineItems(null).shown, false);
});

test('"Delete all line items" is disabled with the server\'s reason when anything is linked (the Replace check)', () => {
  const reason = 'Personnel are linked to some line items, so they cannot all be deleted. Unlink the personnel first.';
  assert.deepEqual(deleteAllLineItems(lib('draft', { ...free, allowed: false, reason })), { shown: true, disabled: true, reason, count: 12, total: 750000 });
  // A refusal without words still says why it is disabled.
  assert.match(deleteAllLineItems(lib('draft', { ...free, allowed: false, reason: null })).reason, /cannot all be deleted/);
});

test('the second confirmation needs the project code exactly', () => {
  assert.equal(projectCodeMatches('WF-001', 'WF-001'), true);
  assert.equal(projectCodeMatches('  WF-001 ', 'WF-001'), true);
  for (const typed of ['', 'WF-00', 'wf-001', 'WF-0011', null]) assert.equal(projectCodeMatches(typed, 'WF-001'), false, String(typed));
  // No code to compare with: never enabled.
  assert.equal(projectCodeMatches('', ''), false);
  assert.equal(projectCodeMatches('x', undefined), false);
});

test('LibSection: a secondary danger button, the reason when disabled, and a dialog with count, amount and the typed code', () => {
  assert.match(section, /className="program-btn danger"\s+disabled=\{deleteAll\.disabled\}/);
  assert.doesNotMatch(section, /program-btn primary[^"]*"[^>]*>\s*Delete all line items/);
  assert.match(section, /\{deleteAll\.reason && \(\s*<p className="pu-hint lib-delete-all-reason" id="lib-delete-all-reason" role="note">/);
  assert.match(section, /aria-describedby=\{deleteAll\.reason \? 'lib-delete-all-reason' : undefined\}/);
  // Only an allowed delete opens the dialog.
  assert.match(section, /\{deleteAll\.shown && !deleteAll\.disabled && dialog\?\.kind === 'deleteAll' && \(/);
  // First confirmation: how many and how much; second: the project code.
  assert.match(section, /This deletes all \{items\} \(\{peso\(total\)\}\) of the Line-Item Budget\./);
  assert.match(section, /label=\{`Type the project code \$\{projectCode\} to confirm`\}/);
  assert.match(section, /disabled=\{busy \|\| !matches\}/);
  assert.match(section, /save\('delete', ENDPOINTS\.lineItems\(projectId\), undefined, 'All line items deleted\.'\)/);
});
