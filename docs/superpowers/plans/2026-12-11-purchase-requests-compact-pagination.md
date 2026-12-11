# Purchase Requests Page — Compact Line Items & Paged List Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refine `/purchase-requests`: lay the expanded "What a new purchase request can use" line items out in a compact two-column grid (one column on mobile) with its own client-side pagination (8 a page, Prev/Next, range count), and page the purchase requests table 8 rows at a time through the shared `Pagination` component and `pageSlice` (`?page=` in the URL, back to page 1 when the Status filter changes) so the page height stays bounded as lists grow. All existing filters, the New purchase request action, PR reference links, amounts, status pills/next steps and the responsive behaviour stay intact.

**Architecture:** Changes stay in `frontend/src/pages/assistant/PurchaseRequests.jsx` (local room paging, list paging via `useUrlQuery`), plus scoped CSS in `frontend/src/styles/global.css`. The shared `SubmissionTable` component is not modified; its table is sliced before it is rendered, and the page's list card gets a `pr-list-card` class so the fixed column widths apply only here (the Expenses page shares `SubmissionTable`).

**Tech Stack:** React 19, node:test source assertions, oxlint, Vite build.

**Spec:** Session request (2026-12-11, approved): 2-column line-item grid + panel pagination; table pagination via the existing `Pagination`/`pageSlice`, reset on Status change; keep REFERENCE / DESCRIPTION / AMOUNT / STATUS AND NEXT STEP aligned; tests + build; report changed files and verification only. No commits, pushes or stashes.

## Global Constraints

- Keep the Status filter, "New purchase request", the reference link (`ld-link` → side panel), `pillType="purchase_request"` pill, amount formatting, returned/next-step text and "Edit and resubmit".
- Do not modify `SubmissionTable.jsx` (also used by `AssistantExpenses.jsx`); slice `items` in the page and scope list-card styles under `.pr-list-card`.
- Reuse the shared responsive pattern: `.ra-table` already collapses to one card per row at `max-width:900px`; the fixed column widths apply above 900px only.
- Client-side paging is safe: `ResearchAssistantController::submissions` returns the whole filtered list (no server paging).
- List page follows the RA convention (Tracking): `?page=` read from the URL, display clamped to the last page, `scrollTarget` ref to the page top, page changes replace history via `update()`.
- Room paging is local state (the panel is a hint, not a list with a URL); it resets to page 1 when the panel is opened.
- 44px minimum control height (`.ld-page .program-btn`), `<th scope="col">`, caption retained.
- Pre-existing failure (baseline, not ours): `src/lib/reportRows.test.js:37` — must remain the only failure; report it by name.

## Review Focus

1. **Compact panel** — 8 rows a page in two columns = 4 rows; the grid uses the existing `.ld-mini-list` row styling (name/type + amount) with only the display/border overrides under `.pr-room-grid`; one column at ≤900px.
2. **List pagination** — `items` sliced with `pageSlice`; the `Pagination` footer sits inside the list card; `?page=` in the URL; Status passes `page: ''`.
3. **Column determinism** — fixed table layout on desktop (reference 124px, amount 124px, status 286px, description takes the rest) so page 2 does not shift columns; mobile keeps the shared collapse.
4. **Shared component untouched** — `SubmissionTable.jsx` has no diff; `AssistantExpenses.jsx` renders as before.
5. **Existing behaviour kept** — filters, record panel, create dialog, resubmit, empty/loading states.

---

### Task 1: RED — source assertions in a new purchase requests test

**Files:**
- Create: `frontend/src/pages/purchaseRequests.test.js`

**Interfaces:**
- Produces (regexes must match Task 2/3 output exactly): grid class, `PER_PAGE = 8`, room `pageSlice` + `Pagination` (noun "line items"), list `pageSlice` + `Pagination` (noun "purchase requests", `scrollTarget`), status `page: ''`, `.pr-list-card`, CSS grid/fixed-column rules.

- [x] **Step 1: Write the five tests**

- [x] **Step 2: Run to verify RED**

Run: `node --test src/pages/purchaseRequests.test.js`
Expected: FAIL (the page still renders one long list and no pagination).

### Task 2: CSS — compact two-column room grid and fixed table columns

**Files:**
- Modify: `frontend/src/styles/global.css`

**Interfaces:**
- Produces: `.pr-room-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));...}`, the ≤900px single-column override, and the `@media (min-width:901px)` fixed column widths for `.pr-list-card .ra-table`.

- [x] **Step 1: Apply the CSS edits**

- [x] **Step 2: Run to verify partial GREEN**

Run: `node --test src/pages/purchaseRequests.test.js`
Expected: CSS-only tests pass; JSX tests still fail.

### Task 3: GREEN — PurchaseRequests.jsx room grid + both paginations

**Files:**
- Modify: `frontend/src/pages/assistant/PurchaseRequests.jsx`

**Interfaces:**
- Consumes: `pageSlice` from `lib/pagination`, `Pagination` component, `useRef`.
- Produces: `PER_PAGE = 8`; `roomPage`/`roomCurrent`/`roomShown`; `page`/`last`/`currentPage`/`shown`; `top` ref on `.ld-page`; `pr-room-grid` list; two `Pagination` footers; status filter passes `page: ''`.

- [x] **Step 1: Restructure the room list and the table**

- [x] **Step 2: Run to verify GREEN**

Run: `node --test src/pages/purchaseRequests.test.js`
Expected: PASS (all tests).

### Task 4: Verification

- [x] **Step 1: Full frontend suite** — `node --test "src/**/*.test.js"` (from `frontend/`); only the pre-existing `reportRows.test.js:37` failure.

- [x] **Step 2: Lint and build** — `npm run lint` exit 0 (pre-existing warnings only); `npm run build` ✓.

- [x] **Step 3: Visual checks** (headless Chrome probe; temporary line items and purchase requests in the preview DB, removed afterwards)

  - 1440: 16 line items in two columns, "Showing 1–8 of 16 line items", page 2 shows 9–16; table "Showing 1–8 of N purchase requests", pages 1-2-3, columns aligned (every row's cells share the same left edges); Status change drops `?page=`; reference link/panel, amount and pill unchanged; page height bounded.
  - 1100: table columns stay aligned; grid still two columns above 900px.
  - 390: line items one per row, table one card per record, compact "Page 1 of N" pager; no horizontal scroll.

- [x] **Step 4: Report** — changed files + verification results, pre-existing failure by name, no commits/pushes/stashes.

---

## Result

- **Panel:** the expanded "What a new purchase request can use" line items are a two-column grid above 900px (one column below) using the existing `.ld-mini-list` rows, with the panel's own `Pagination` footer (8 a page, "Showing 1–8 of 16 line items", Prev/Next). Opening the panel starts at page 1; the footer only appears when there is more than one page. At 1440 the 16 lines are 8 visible + page 2 (9–16), 446px tall — the table starts right below it.
- **Table:** `items` are sliced with `pageSlice(items, currentPage, PER_PAGE)` and the shared `Pagination` sits inside the list card (8 a page, noun "purchase requests", `scrollTarget` on the page top, `?page=` in the URL, display clamped to the last page). The Status filter passes `page: ''`, so a filter change returns to page 1. Fixed desktop columns (reference 124 / description auto / amount 124 / status 286) keep every row and every page on the same left edges; the shared `SubmissionTable` and the Expenses page are untouched.
- **CSS:** `.pr-room-grid` (two columns, `column-gap:28px`, the second cell loses the top rule) plus a single-column override in the ≤900px media block; `.pr-list-card .ra-table` fixed layout only in `@media (min-width:901px)`.
- **Tests:** new `src/pages/purchaseRequests.test.js` (5 tests) — RED first (5/5 failing), green after the CSS + JSX steps. `src/lib/prNumberingAndCard.test.js` pins were updated for the new toggle handler (still collapsed by default with a chevron) and the `pr-room-grid` list.
- **Verification:** full suite 701 tests / 700 pass; the only failure is the pre-existing `src/lib/reportRows.test.js:37`. `npm run lint` exit 0. `npm run build` ✓.
- **Visuals (headless Chrome, 16 temporary line items and 21 temporary purchase requests, removed afterwards):**
  - 1440: collapsed by default; expanded panel shows 8 lines in two columns ("Showing 1–8 of 16 line items", page 2 = 9–16) in a 446px card; table "Showing 1–8 of 21 purchase requests", pages 1-2-3 with Prev disabled/Next enabled; page 2 → `?page=2` ("9–16"), page 3 → "17–21" (5 rows, Next disabled); all four columns share one left edge on every page (widths 124 / 518 / 124 / 286); Status → Drafts drops `?page=` ("1–4 of 4"), back to All restores page 1; reference link opens the record panel (`?open=purchase_request-9`); no horizontal page overflow.
  - 1100: panel still two columns, table columns aligned (description narrows; rows grow but stay bounded at 8).
  - 390: one line item per row, table collapses to one card per purchase request (shared `.ra-table` pattern), compact "Page 1 of 3" pager, footer ranges visible, no horizontal scroll.
  - No console errors.
