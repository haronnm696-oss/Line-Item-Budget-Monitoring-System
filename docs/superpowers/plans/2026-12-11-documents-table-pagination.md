# Documents Page — Table Rows, Pagination & Bounded Preview Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refine `/documents`: convert the stacked `.ld-doc` list into a real table (`DOCUMENT / TYPE / RECORD / DATE / ACTIONS`) reusing the shared `program-table`/`.ra-table` pattern and its ≤900px collapse, add client-side pagination (8/page, `?page=`, filters reset to page 1) via the shared `Pagination` component, and cap the preview frame/images at ~50vh so the page stays bounded and Project documents sits cleanly below. All filters, Preview/Hide, Download, record links and Project documents behavior stay intact.

**Architecture:** JSX restructure of `frontend/src/pages/assistant/Documents.jsx` only (table + `pageSlice`/`Pagination`), plus scoped CSS in `frontend/src/styles/global.css`. The shared `.ld-doc*` classes remain untouched — five other views (AssistantPayroll, PurchaseRequestDialog, BudgetRequestDialog, DocumentList, ProjectDocumentsSection) still use them. New scoped classes: `.ra-doc-table`, `.ra-doc-*-head/-cell`, `.ra-doc-record`.

**Tech Stack:** React 19, node:test source assertions, oxlint, Vite build.

**Spec:** Session request (2026-12-11, approved): real table with header row; main cell = name + size/uploader; type/record(link)/date in columns; Pagination + pageSlice at 8/page with `?page=`; preview capped ~50vh; tests + build, changed files only. No commits, pushes, or stashes.

## Global Constraints

- Keep filters (`?type=`, `?record=` in the URL via `useUrlQuery`), Clear filters, Preview/Hide toggle (`aria-pressed`), Download links, missing-file note, record links, and the Project documents section.
- Do **not** modify the shared `.ld-doc` rules or components; the other five users must render identically. Scope all new rules under `.ra-doc-*`.
- Reuse the shared responsive pattern: `.ra-table-scroll` wrapper + `program-table ld-table ra-table` classes; the existing `@media (max-width:900px)` `.ra-table` block collapses rows with no changes.
- Preview cap is scoped (` .ra-preview-card .ld-preview`), so the shared 60vh `.ld-preview iframe` (Project documents inline preview) is unchanged.
- Pagination follows the RA convention (Tracking page): page read from the URL, display clamped to the last page, `scrollTarget` ref, page changes replace history via `update()`.
- Client-side paging is safe: the API (`ResearchAssistantController::documents`) returns the whole filtered list.
- Pre-existing failure (baseline, not ours): `src/lib/reportRows.test.js:37` — must remain the only failure; report it by name.

## Review Focus

1. **Only `.ra-doc-*` rules** — the `.ld-doc` list/rows CSS must have no diff (other components rely on it); the old `.ld-doc.ra-doc-on` highlight rule is replaced by the scoped `tr.ra-doc-on` one.
2. **Column determinism** — `table-layout:fixed` with explicit header widths (160/88/auto/92/168) so every row's cells align; the record cell truncates with `title` giving the full text.
3. **Page reset on filters** — both selects and Clear pass `page: ''` with the filter change (Tracking precedent); a stale `?page=9` clamps to the last page.
4. **Preview bound** — 50vh iframe + image cap only under `.ra-preview-card`; default `.ld-preview` untouched.
5. **A11y kept** — 44px control height (`.ld-page .program-btn.sm`), `aria-pressed` on Preview/Hide, `<th scope="col">`, screen-reader caption, missing-file `role="note"`.

---

### Task 1: RED — source assertions in a new documents test

**Files:**
- Create: `frontend/src/pages/documents.test.js`

**Interfaces:**
- Produces (regexes must match Task 2/3 output exactly): table + header classes, `data-label` cells, pagination wiring, preview cap CSS.

- [ ] **Step 1: Write the five tests** (table headers, fixed column widths, pagination, cell content, preview cap — full text in the session log; each regex is byte-exact against Task 2/3).

- [ ] **Step 2: Run to verify RED**

Run: `node --test src/pages/documents.test.js`
Expected: FAIL — all five tests fail on the not-yet-made changes (feature missing, not typos).

### Task 2: GREEN — global.css scoped rules

**Files:**
- Modify: `frontend/src/styles/global.css`
  - line ~4203: replace `.ra-preview-card .ld-preview iframe{height:70vh}` with the 50vh frame + image cap.
  - line ~4205: replace `.ld-doc.ra-doc-on{…}` with `.ra-doc-table` rules (fixed layout, column widths, truncation, actions alignment, row highlight).

**Interfaces:**
- Consumes: nothing.
- Produces: `.ra-doc-table{table-layout:fixed}`, header width classes 160px/88px/92px/182px, `.ra-doc-record` ellipsis, `.ra-doc-actions-cell .ld-doc-actions{justify-content:flex-end}`, `tr.ra-doc-on` tint, `.ra-preview-card .ld-preview iframe{height:50vh}` + `img{max-height:50vh}`, the table's 620px desktop floor (reset to 0 under 900px), and the 340px preview column above 900px.

- [x] **Step 1: Apply the CSS edits**

- [x] **Step 2: Run to verify partial GREEN**

Run: `node --test src/pages/documents.test.js`
Expected: CSS-only tests pass; table/pagination tests still fail.

### Task 3: GREEN — Documents.jsx table + pagination

**Files:**
- Modify: `frontend/src/pages/assistant/Documents.jsx`

**Interfaces:**
- Consumes: `pageSlice` from `lib/pagination`, `Pagination` component, `useRef`.
- Produces: `DOCUMENTS_PER_PAGE = 8`; `page`/`last`/`currentPage`/`shown`; the five-column table; filters passing `page: ''`.

- [x] **Step 1: Restructure the list** — pagination state + ref on `.ld-page`; `<div className="ra-table-scroll"><table className="program-table ld-table ra-table ra-doc-table">` with caption/theads/tbody; cells Document (name + size/uploader with `data-label`), Type, Record (link + ` · ` + title in `.ra-doc-record` with `title`), Date (`num`), Actions (`.ld-doc-actions`); `<Pagination … noun="documents" scrollTarget={top} …/>` after the table div.

- [x] **Step 2: Run to verify GREEN**

Run: `node --test src/pages/documents.test.js`
Expected: PASS (all five tests).

### Task 4: Verification — suite, lint, build, visuals

**Files:** none modified.

- [x] **Step 1: Full frontend suite** — `node --test "src/**/*.test.js"` (from `frontend/`); only the pre-existing `reportRows.test.js:37` failure.

- [x] **Step 2: Lint and build** — `npm run lint` exit 0 (pre-existing warnings only); `npm run build` ✓.

- [x] **Step 3: Visual checks** (headless Chrome probe; temp DB rows for a many-document state, removed afterwards)
  - 1440: five-column header row; all rows' type/record/date/actions cell left edges align; "Showing 1–8 of N documents"; Prev/disabled + page numbers + Next; page 2 shows rows 9–N and the range updates; filter change returns to page 1; Preview opens the capped (~50vh) frame, row tinted, Hide toggles back; Download href present; record link href intact; Project documents directly below.
  - ≤900px: `.ra-table` collapse (no header row, cells stacked); preview stacks below the list.
  - Confirm five other `.ld-doc` users render unchanged (Project documents card above all).

- [x] **Step 4: Report** — changed files + verification results, pre-existing failure by name, no commits/pushes/stashes.

---

## Result

- **Table:** rows are a real table (`program-table ld-table ra-table ra-doc-table`) with caption and DOCUMENT / TYPE / RECORD / DATE / ACTIONS headers plus `data-label` cells. The shared `.ld-doc*` rules are untouched (the old `.ld-doc.ra-doc-on` highlight is replaced by the scoped `tr.ra-doc-on`); the five other `.ld-doc` users render as before. The main cell keeps name + size/uploader; type, record (reference link + title, `title` tooltip) and date have their own columns.
- **Columns:** `table-layout:fixed`, 160px name / 88px type / auto record / 92px date / 182px actions; the record cell truncates on one line. `.ra-docs-layout` gives the list the wider column (340px preview above 900px) and the doc table has a 620px desktop floor (reset to 0 under 900px) — measured at 1440: table 696 = scroll container 696 (no sideways scroll), buttons 160px inside the 162px actions content box, header not clipped.
- **Pagination:** `DOCUMENTS_PER_PAGE = 8` through `pageSlice` + the shared `Pagination` (range, page numbers, Prev/Next, `scrollTarget`). `?page=` is read from the URL and display is clamped to the last page; page changes replace history (Tracking convention); both filters and Clear pass `page: ''`.
- **Preview:** `.ra-preview-card .ld-preview iframe{height:50vh}` and `.ra-preview-card .ld-preview img{max-height:50vh}`; the shared 60vh `.ld-preview` default (Project documents inline preview) is unchanged.
- **Tests:** `src/pages/documents.test.js` (new, 5 tests) — RED first (all five failing), then green after the CSS and JSX steps.
- **Verification:** documents.test.js 5/5. Full suite 696 tests / 695 pass; the only failure is the pre-existing `src/lib/reportRows.test.js:37`. `npm run lint` exit 0 (pre-existing warnings only; none in the changed files). `npm run build` ✓ (vite 8.3.0).
- **Visuals (headless Chrome, 16 temporary DB rows, removed afterwards):**
  - 1440: header row with all five labels; rows uniform 71px and every column shares one left edge; “Showing 1–8 of 23 documents”, pages 1-2-3, Prev disabled/Next enabled; page 2 → 9–16, page 3 → 17–23 (7 rows, list card shrinks 710→639, Project documents moves up to y≈959); type filter drops `?page=` and shows “1–4 of 4”; Clear restores “1–8 of 23”; preview iframe exactly 600px = 50vh at a 1200 viewport (card 716px vs list 710px), row tinted, `aria-pressed` toggles, Hide closes it; Download href and record link intact; Project documents directly below.
  - 1100: table keeps its 620px floor and scrolls inside the list card (expected shared pattern).
  - 390: `.ra-table` collapse — one card per document, table 308px = container 308px (no horizontal scroll), header hidden, Page 1 of 3 compact pager, preview and Project documents stacked below.
  - No console errors.
