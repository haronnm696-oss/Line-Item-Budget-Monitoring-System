import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// No JSX renderer is set up for node:test, so the page and its styles are
// checked by source.
const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const page = source('pages/assistant/Documents.jsx');
const css = source('styles/global.css');

test('Documents rows: a real table with DOCUMENT / TYPE / RECORD / UPLOADED BY / DATE UPLOADED / ACTIONS headers', () => {
  assert.match(page, /<table className="program-table ld-table ra-table ra-doc-table">/);
  assert.match(page, /<th scope="col" className="ra-doc-name-head">Document<\/th>/);
  assert.match(page, /<th scope="col" className="ra-doc-type-head">Type<\/th>/);
  assert.match(page, /<th scope="col" className="ra-doc-record-head">Record<\/th>/);
  assert.match(page, /<th scope="col" className="ra-doc-by-head">Uploaded by<\/th>/);
  assert.match(page, /<th scope="col" className="ra-doc-date-head num">Date uploaded<\/th>/);
  assert.match(page, /<th scope="col" className="ra-doc-actions-head">Actions<\/th>/);
  for (const label of ['Document', 'Type', 'Record', 'Uploaded by', 'Date uploaded', 'Actions']) {
    assert.match(page, new RegExp(`data-label="${label}"`), label);
  }
  // The shared .ld-doc list (five other views use it) is gone from this page.
  assert.doesNotMatch(page, /ld-doc-list/);
  // Desktop horizontal scroll and the ≤900px collapse are the shared .ra-table ones.
  assert.match(page, /<div className="ra-table-scroll">/);
  assert.match(css, /\.ra-table-scroll \.program-table\{min-width:640px\}/);
});

test('Documents columns: fixed widths so rows align; name/meta and record truncate, actions right', () => {
  assert.match(css, /\.ra-doc-table\{table-layout:fixed\}/);
  assert.match(css, /\.ra-doc-table th\.ra-doc-name-head\{width:160px\}/);
  assert.match(css, /\.ra-doc-table th\.ra-doc-type-head\{width:88px\}/);
  assert.match(css, /\.ra-doc-table th\.ra-doc-by-head\{width:150px\}/);
  assert.match(css, /\.ra-doc-table th\.ra-doc-date-head\{width:112px\}/);
  assert.match(css, /\.ra-doc-table th\.ra-doc-actions-head\{width:250px;text-align:right\}/);
  // The doc table has its own floor and the list gets the wider column of the layout.
  // Wider since the Review column (New / Reviewed / Returned).
  assert.match(css, /\.ra-table-scroll \.ra-doc-table\{min-width:900px\}/);
  assert.match(css, /\.ra-doc-table th\.ra-doc-review-head\{width:150px\}/);
  assert.match(css, /\.ra-table-scroll \.ra-doc-table\{min-width:0\}/);
  assert.match(css, /@media \(min-width:901px\)\{\.ra-docs-layout\{grid-template-columns:minmax\(0,1fr\) 340px\}\}/);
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
  assert.match(page, /<td data-label="Uploaded by" className="ra-doc-by-cell">.*\{uploaderText\(doc\)\}/);
  assert.match(page, /\{TYPE_LABEL\[doc\.document_type\] \?\? doc\.document_type\}/);
  assert.match(page, /<Link to=\{recordLink\(doc\.record\)\}>\{doc\.record\.reference\}<\/Link>/);
  assert.match(page, /title=\{`\$\{doc\.record\.reference\} · \$\{doc\.record\.title\}`\}/);
  assert.match(page, /<td data-label="Date uploaded" className="num ra-doc-date-cell">\{formatDate\(doc\.uploaded_at\)\}<\/td>/);
  // The document lists without a table say which date it is too.
  for (const path of ['components/leader/DocumentList.jsx', 'components/projects/ProjectDocumentsSection.jsx']) {
    assert.match(source(path), / · uploaded \{formatDate\(doc\.uploaded_at\)\}/, path);
  }
  assert.match(page, /aria-pressed=\{showing\}/);
  assert.match(page, /\{showing \? 'Hide' : 'Preview'\}/);
  assert.match(page, /href=\{apiUrl\(doc\.download_url\)\}/);
  assert.match(page, /<span className="ld-file-missing" role="note">/);
});

test('Documents preview: frame and images capped at 50vh; the shared 60vh default stays for Project documents', () => {
  assert.match(css, /\.ra-preview-card \.ld-preview iframe\{height:50vh\}/);
  assert.match(css, /\.ra-preview-card \.ld-preview img\{max-height:50vh\}/);
  assert.match(css, /\.ld-preview iframe\{display:block;width:100%;height:60vh;border:0\}/);
});
