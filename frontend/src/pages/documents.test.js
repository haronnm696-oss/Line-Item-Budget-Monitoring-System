import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// No JSX renderer is set up for node:test, so the page and its styles are
// checked by source.
const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const page = source('pages/assistant/Documents.jsx');
const css = source('styles/global.css');

test('Documents rows: a real table with DOCUMENT / TYPE / RECORD / REVIEW / UPLOADED / ACTIONS headers, one header each', () => {
  assert.match(page, /<table className="program-table ld-table ra-table ra-doc-table">/);
  const heads = [
    ['ra-doc-name-head', 'Document'], ['ra-doc-type-head', 'Type'], ['ra-doc-record-head', 'Record'],
    ['ra-doc-review-head', 'Review'], ['ra-doc-uploaded-head', 'Uploaded'], ['ra-doc-actions-head', 'Actions'],
  ];
  for (const [className, label] of heads) {
    assert.match(page, new RegExp(`<th scope="col" className="${className}">${label}</th>`), label);
    assert.match(page, new RegExp(`data-label="${label}"`), label);
  }
  // Exactly six headers: no second Review header, nothing positioned over another.
  assert.equal(page.match(/<th scope="col"/g).length, 6);
  assert.equal(page.match(/>Review<\/th>/g).length, 1);
  // "Uploaded by" and "Date uploaded" are one column now.
  assert.doesNotMatch(page, /ra-doc-by-head|ra-doc-date-head|data-label="Date uploaded"/);
  // The shared .ld-doc list (five other views use it) is gone from this page.
  assert.doesNotMatch(page, /ld-doc-list/);
  // Desktop horizontal scroll and the ≤900px collapse are the shared .ra-table ones.
  assert.match(page, /<div className="ra-table-scroll">/);
  assert.match(css, /\.ra-table-scroll \.program-table\{min-width:640px\}/);
});

test('Documents columns: fixed widths, the whole table fits at ≥1280px (no sideways scroll)', () => {
  assert.match(css, /\.ra-doc-table\{table-layout:fixed\}/);
  assert.match(css, /\.ra-doc-table th\{overflow:hidden;text-overflow:ellipsis\}/);
  const widths = {
    'ra-doc-type-head': 92, 'ra-doc-review-head': 132, 'ra-doc-uploaded-head': 140, 'ra-doc-actions-head': 232,
  };
  for (const [className, width] of Object.entries(widths)) {
    assert.match(css, new RegExp(`\\.ra-doc-table th\\.${className}\\{width:${width}px[;}]`), className);
  }
  // At 1280px: 1280 - 270 sidebar - 68 page padding - 50 card - 17 scrollbar = 875px for the table.
  const floor = Number(css.match(/\.ra-table-scroll \.ra-doc-table\{min-width:(\d+)px\}/)[1]);
  const fixed = Object.values(widths).reduce((sum, width) => sum + width, 0);
  assert.ok(floor <= 1280 - 270 - 68 - 50 - 17, `floor ${floor}px`);
  // Document and Record still get room of their own.
  assert.ok(floor - fixed >= 220, `${floor - fixed}px for Document and Record`);
  assert.match(css, /\.ra-table-scroll \.ra-doc-table\{min-width:0\}/);
  // The preview no longer takes a column beside the table: it opens under it.
  assert.doesNotMatch(css, /ra-docs-layout\{grid-template-columns:minmax\(0,1fr\) 340px\}/);
  assert.match(css, /\.ra-docs-layout\{display:flex;flex-direction:column;gap:14px;min-width:0\}/);
  assert.match(css, /\.ra-doc-table \.ld-doc-main span\{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis\}/);
  assert.match(css, /\.ra-doc-record\{overflow:hidden;text-overflow:ellipsis;white-space:nowrap\}/);
  assert.match(css, /\.ra-doc-actions-cell \.ld-doc-actions\{justify-content:flex-end\}/);
  assert.match(css, /\.ra-doc-table tr\.ra-doc-on,\.ra-doc-table tr\.ra-doc-on:hover\{background:#FBF3DF\}/);
  // The old list highlight rule is gone; other .ld-doc rules are untouched.
  assert.doesNotMatch(css, /\.ld-doc\.ra-doc-on\{/);
  assert.match(css, /\.ld-doc\{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px 0;border-top:1px solid var\(--pg2-line\)\}/);
});

test('Documents: client-side pagination, PAGE_SIZE (10) a page, ?page= in the URL, filters back to page 1', () => {
  assert.doesNotMatch(page, /DOCUMENTS_PER_PAGE/);
  // Without ?page=, the page of the document a notification names (?doc=), else 1.
  assert.match(page, /const focusPage = focusIndex >= 0 \? Math\.floor\(focusIndex \/ PAGE_SIZE\) \+ 1 : 1;/);
  assert.match(page, /const page = Math\.max\(1, Number\(get\('page'\)\) \|\| focusPage\);/);
  assert.match(page, /const last = Math\.max\(1, Math\.ceil\(documents\.length \/ PAGE_SIZE\)\);/);
  assert.match(page, /const currentPage = Math\.min\(page, last\);/);
  assert.match(page, /pageSlice\(documents, currentPage, PAGE_SIZE\)/);
  assert.match(page, /<Pagination page=\{currentPage\} total=\{documents\.length\} perPage=\{PAGE_SIZE\} noun="documents" scrollTarget=\{top\} onChange=\{\(next\) => update\(\{ page: next > 1 \? String\(next\) : '' \}\)\} \/>/);
  // A filter change or Clear returns to the first page.
  assert.match(page, /update\(\{ type: event\.target\.value, page: '' \}\)/);
  assert.match(page, /update\(\{ record: event\.target\.value, page: '' \}\)/);
  assert.match(page, /update\(\{ type: '', record: '', page: '' \}\)/);
});

test('Documents cells: name + size, type, record link + title, uploader (name and role), date, Preview/Hide and Download', () => {
  assert.match(page, /<b title=\{doc\.file_name\}>\{doc\.file_name\}<\/b>/);
  assert.match(page, /<span>\{sizeLabel\(doc\.size\)\}<\/span>/);
  // Uploaded: the name on top, the whole date under it (never cut).
  assert.match(page, /<td data-label="Uploaded" className="ra-doc-uploaded-cell">\s*<div className="ra-doc-record" title=\{uploaderText\(doc\)\}>\{uploaderText\(doc\)\}<\/div>[\s\S]*?<div className="ra-doc-date">\{formatDate\(doc\.uploaded_at\)\}<\/div>/);
  assert.match(css, /\.ra-doc-date\{margin-top:2px;font-size:12px;color:var\(--pg2-muted\);white-space:nowrap\}/);
  assert.doesNotMatch(css.match(/\.ra-doc-date\{[^}]*\}/)[0], /ellipsis|overflow/);
  assert.match(page, /\{TYPE_LABEL\[doc\.document_type\] \?\? doc\.document_type\}/);
  assert.match(page, /<Link to=\{recordLink\(doc\.record\)\}>\{doc\.record\.reference\}<\/Link>/);
  assert.match(page, /title=\{`\$\{doc\.record\.reference\} · \$\{doc\.record\.title\}`\}/);
  // The document lists without a table say which date it is too.
  for (const path of ['components/leader/DocumentList.jsx', 'components/projects/ProjectDocumentsSection.jsx']) {
    assert.match(source(path), / · uploaded \{formatDate\(doc\.uploaded_at\)\}/, path);
  }
  assert.match(page, /'aria-pressed': showing/);
  assert.match(page, /href=\{apiUrl\(doc\.download_url\)\}/);
  assert.match(page, /<span className="ld-file-missing" role="note">/);
});

test('Documents actions: always at the end of the row; at ≤768px the same actions in a "⋯" menu', () => {
  // One list of actions feeds both the buttons and the menu.
  assert.match(page, /const rowActions = documentRowActions\(doc, \{ canPreview, showing \}\);/);
  assert.match(page, /<div className="ld-doc-actions ra-doc-buttons">\s*\{rowActions\.map/);
  assert.match(page, /<RowMenu name=\{doc\.file_name\} options=\{rowActions\.map/);
  assert.match(css, /\.ra-doc-menu\{display:none;justify-content:flex-end\}/);
  assert.match(css, /@media \(max-width:768px\)\{\s*\.ra-doc-buttons\{display:none !important\}\s*\.ra-doc-menu\{display:flex\}/);
  // Return asks for a note once, for the buttons and the menu.
  assert.match(page, /const review = useDocumentReview\(\{/);
  assert.match(page, /\{review\.dialog\}/);
});

test('Documents review: "Reviewed by …" is the badge tooltip; the note of a returned file shows', () => {
  assert.match(page, /<ReviewStatus review=\{doc\.review\} hint=\{!doc\.can_review\} compact \/>/);
  const review = source('components/documents/DocumentReview.jsx');
  assert.match(review, /<span className="doc-review-pill" title=\{tip \|\| undefined\}>/);
  assert.match(review, /\{tip && <span className="pa-sr-only"> \{tip\}<\/span>\}/);
  assert.match(review, /\{!compact && by && <div className="project-code">\{by\}<\/div>\}/);
});

test('Documents preview: under the table at full width, once a file is chosen, with Close preview', () => {
  assert.match(page, /\{preview && \(\s*<section className="program-card ra-preview-card">/);
  assert.match(page, />Close preview<\/button>/);
  assert.doesNotMatch(page, /Nothing selected/);
  assert.match(css, /\.ra-preview-card \.ld-preview iframe\{height:60vh\}/);
  assert.match(css, /\.ra-preview-card \.ld-preview img\{max-height:60vh\}/);
  assert.doesNotMatch(css, /\.ra-preview-card\{position:sticky/);
  assert.match(css, /\.ld-preview iframe\{display:block;width:100%;height:60vh;border:0\}/);
});
