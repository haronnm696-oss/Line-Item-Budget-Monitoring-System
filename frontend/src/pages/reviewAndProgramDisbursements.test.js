import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PROGRAM_NAV, ROLE_NAV } from '../layouts/roleNav.js';
import { ROUTE_ROLES, canOpen } from '../routes/access.js';
import { ENDPOINTS } from '../api/endpoints.js';
import {
  disbursementCsvHeaders, disbursementCsvRows, programDisbursementQuery, projectLabel,
} from '../lib/disbursements.js';
import { csvRows } from '../lib/csv.js';
import { REVIEW_STATUS, documentRowActions, reviewActions, reviewByLine, reviewPill } from '../lib/documentReview.js';
import { checkRows } from '../lib/routing.js';

// No JSX renderer is set up for node:test, so pages are checked as source.
const SRC = fileURLToPath(new URL('..', import.meta.url));
const source = (path) => readFileSync(join(SRC, path), 'utf8');

// ---------------------------------------------------------------- Program Leader: List of disbursements

test('Program Leader: "List of disbursements" under Records, Program Leader only', () => {
  const records = PROGRAM_NAV.find((group) => group.label === 'Records').items;
  assert.deepEqual(records.map((item) => item.to), ['/program-disbursements', '/program-reports', '/program-audit']);
  assert.equal(records[0].label, 'List of disbursements');
  assert.deepEqual(ROUTE_ROLES['/program-disbursements'], ['PRG']);
  for (const role of ['PL', 'RA', 'FIN', 'RES']) assert.equal(canOpen(role, '/program-disbursements'), false, role);
  assert.match(source('App.jsx'), /<Route path="\/program-disbursements" element=\{<ProgramDisbursements \/>\} \/>/);
  assert.equal(ENDPOINTS.programDisbursements, '/api/program/disbursements');
});

test('the page uses the same List of disbursements view, for every project, read only', () => {
  const page = source('pages/program/ProgramDisbursements.jsx');
  assert.match(page, /<DisbursementsView projectId=\{null\} role="PRG" query=\{query\} onQuery=\{update\} allProjects/);
  assert.match(page, /\['project', 'year', 'month', 'quarter', 'page'\]/);
  assert.match(page, /Read-only/);
  assert.doesNotMatch(page, /AddDisbursementDialog|Add disbursement/);

  const view = source('components/disbursements/DisbursementsView.jsx');
  // A Project filter and column, the date filters, the total and Export CSV.
  assert.match(view, /<label htmlFor=\{`\$\{idPrefix\}-project`\}>Project<\/label>/);
  assert.match(view, /\{allProjects && <th scope="col">Project<\/th>\}/);
  assert.match(view, /<th scope="row" colSpan=\{columns - 2\}>Total \(all \{rows\.length\} · \{scope\}\)<\/th>/);
  assert.match(view, />Export CSV<\/button>/);
  for (const label of ['Year', 'Quarter', 'Month']) assert.match(view, new RegExp(`>${label}</label>`));
  // No "In routing" tab on the all-projects list.
  assert.match(view, /showRouting && !allProjects && query\.tab === 'routing'/);
});

test('program query: the project id with the date filters', () => {
  assert.equal(programDisbursementQuery({}), '');
  assert.equal(programDisbursementQuery({ project: '7' }), '?project=7');
  assert.equal(programDisbursementQuery({ project: 7, year: 2026, quarter: 4 }), '?year=2026&quarter=4&project=7');
  assert.equal(programDisbursementQuery({ project: 'x', year: 2025 }), '?year=2025');
});

test('project label: code and title, archived marked', () => {
  assert.equal(projectLabel({ code: 'PRJ-1', title: 'Seaweed' }), 'PRJ-1 · Seaweed');
  assert.equal(projectLabel({ code: 'PRJ-2', title: 'Old', archived: true }), 'PRJ-2 · Old (archived)');
  assert.equal(projectLabel(null), '—');
});

test('CSV export: Project columns first on the Program Leader list, guarded cells', () => {
  const rows = [{ project: { code: 'PRJ-1', title: 'Seaweed, phase 2' }, date: '2026-11-02', check_no: 'CHK-1', payee: '=HACK()', purpose: 'Glassware', reference: 'PR-1', line_item: 'Supplies', category: 'MOOE', amount: 1250.5, prepared_by: 'Ana', kind: 'expense' }];
  const headers = disbursementCsvHeaders({ withProject: true });
  assert.deepEqual(headers.slice(0, 3), ['Project code', 'Project title', 'Date issued']);
  const csv = csvRows(disbursementCsvRows(rows, { withProject: true }), headers);
  const [head, line] = csv.split('\n');
  assert.equal(head, headers.join(','));
  assert.equal(line, `PRJ-1,"Seaweed, phase 2",2026-11-02,CHK-1,'=HACK(),Glassware,PR-1,Supplies,MOOE,1250.5,Ana`);
  assert.equal(disbursementCsvHeaders()[0], 'Date issued');
  assert.equal(Object.keys(disbursementCsvRows(rows)[0])[0], 'Date issued');
});

// ---------------------------------------------------------------- Payroll page

test('Payroll: "Prepare the <month> payroll" only for the Research Assistant; "<month> payroll" for the others', () => {
  const page = source('pages/assistant/AssistantPayroll.jsx');
  assert.match(page, /\{encode \? `Prepare the \$\{label\} payroll` : `\$\{label\} payroll`\}/);
  assert.doesNotMatch(page, />Prepare the \{label\} payroll</);
});

test('Payroll: a paid batch shows Check no., Date issued and Recorded by (PL, RA, Finance)', () => {
  assert.deepEqual(checkRows({ check_no: 'CHK-9', date_issued: '2026-12-01', issued_by: 'Ana Cruz' }), [
    { label: 'Check no.', value: 'CHK-9' },
    { label: 'Date issued', value: 'Dec 1, 2026' },
    { label: 'Recorded by', value: 'Ana Cruz' },
  ]);
  assert.deepEqual(checkRows({ check_no: null }), []);
  assert.deepEqual(checkRows(null), []);
  assert.match(source('pages/assistant/AssistantPayroll.jsx'), /\{batch\.workflow_status === 'paid' && <CheckDetails routing=\{record\?\.routing\} \/>\}/);
  const finance = source('pages/finance/FinancePayroll.jsx');
  assert.match(finance, /<CheckDetails routing=\{opened\.routing\} \/>/);
  assert.match(finance, /checkRows\(batch\.routing\)/);
});

// ---------------------------------------------------------------- Document review

test('review status is text plus an icon: New, Reviewed, Returned', () => {
  assert.deepEqual(Object.keys(REVIEW_STATUS), ['new', 'reviewed', 'returned']);
  for (const pill of Object.values(REVIEW_STATUS)) assert.ok(pill.label && pill.icon && pill.tone);
  assert.equal(reviewPill(null), null);
  assert.equal(reviewPill({ status: 'returned' }).label, 'Returned');
  assert.equal(reviewByLine({ status: 'new' }), '');
  assert.equal(reviewByLine({ status: 'returned', reviewed_by: 'Leader', reviewed_at: '2026-12-01T02:00:00Z' }), 'Returned by Leader, Dec 1, 2026');
});

test('only the Project Leader (can_review) has Mark reviewed and Return with note', () => {
  const none = { markReviewed: false, returnWithNote: false };
  assert.deepEqual(reviewActions({ review: { status: 'new' }, can_review: false }), none);
  assert.deepEqual(reviewActions({ review: null, can_review: true }), none);
  assert.deepEqual(reviewActions({ review: { status: 'new' }, can_review: true }), { markReviewed: true, returnWithNote: true });
  assert.deepEqual(reviewActions({ review: { status: 'reviewed' }, can_review: true }), { markReviewed: false, returnWithNote: true });
  assert.deepEqual(reviewActions({ review: { status: 'returned' }, can_review: true }), { markReviewed: true, returnWithNote: false });
});

test('Documents row actions: Preview, Download, Mark reviewed, Return, Delete, in that order', () => {
  const keys = (doc, options) => documentRowActions(doc, options).map((action) => action.key);
  // Project Leader, new file: both review actions.
  assert.deepEqual(keys({ review: { status: 'new' }, can_review: true }, { canPreview: true }), ['preview', 'download', 'review', 'return']);
  // Research Assistant, own file: no review actions, Delete last.
  assert.deepEqual(keys({ review: { status: 'returned' }, can_review: false, can_delete: true }, { canPreview: true }), ['preview', 'download', 'delete']);
  // A missing file has no Download; Hide while it is shown.
  const shown = documentRowActions({ available: false, review: null }, { canPreview: true, showing: true });
  assert.deepEqual(shown.map((action) => [action.key, action.short]), [['preview', 'Hide']]);
  // The menu names Return in full; the row button is short.
  const ret = documentRowActions({ review: { status: 'new' }, can_review: true }).find((action) => action.key === 'return');
  assert.deepEqual([ret.label, ret.short], ['Return with note', 'Return']);
  assert.equal(documentRowActions({ can_delete: true }).find((action) => action.key === 'delete').danger, true);
});

test('Return with note asks for the note in a confirmation; the badge reloads after a review', () => {
  const review = source('components/documents/useDocumentReview.jsx');
  assert.match(review, /<ConfirmDialog[\s\S]*reasonLabel="Note for the Research Assistant"[\s\S]*reasonRequiredText=\{RETURN_NOTE_REQUIRED\}[\s\S]*confirmLabel="Return document"/);
  assert.match(review, /async function send\(doc, body\) \{\s*const data = await apiWrite\('post', ENDPOINTS\.documentReview\(doc\.id\), body\);/);
  assert.match(review, /badges\.refreshBadges\(\)/);
  assert.match(source('components/assistant/ConfirmDialog.jsx'), /return \{ reason: reasonRequiredText \}/);
});

test('the review shows on the Documents page and on the PR, payroll and expense attachments', () => {
  const page = source('pages/assistant/Documents.jsx');
  assert.match(page, /<th scope="col" className="ra-doc-review-head">Review<\/th>/);
  assert.match(page, /<ReviewStatus review=\{doc\.review\} hint=\{!doc\.can_review\} compact \/>/);
  // Mark reviewed / Return come from the row's action list (buttons, or the "⋯" menu at ≤768px).
  assert.match(page, /else if \(key === 'review'\) review\.markReviewed\(doc\);/);
  assert.match(page, /else if \(key === 'return'\) review\.startReturn\(doc\);/);
  // DocumentList is the attachment list of purchase requests, payroll and expenses.
  const list = source('components/leader/DocumentList.jsx');
  assert.match(list, /<ReviewStatus review=\{doc\.review\} hint=\{!doc\.can_review\} \/>/);
  assert.match(list, /<ReviewActions doc=\{doc\} onDone=\{reviewed\} onError=\{failed\} \/>/);
});

test('Project Leader sidebar: a Documents badge with the "New" count', () => {
  const documents = ROLE_NAV.PL.flatMap((group) => group.items).find((item) => item.to === '/documents');
  assert.equal(documents.badge, 'documents');
  // The Research Assistant's Documents has no badge.
  assert.equal(ROLE_NAV.RA.flatMap((group) => group.items).find((item) => item.to === '/documents').badge, undefined);
  const layout = source('layouts/RoleLayout.jsx');
  assert.match(layout, /documents: Number\(data\?\.documents\) \|\| 0/);
  assert.match(layout, /new document\$\{count === 1 \? '' : 's'\} to review/);
});
