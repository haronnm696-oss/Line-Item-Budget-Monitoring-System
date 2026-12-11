# Expenses & Receipts — Paged "My expenses" Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refine `/expenses` ("Expenses and receipts"): page the "My expenses" table 8 rows at a time through the shared `Pagination` component and `pageSlice` (range indicator, `?page=` in the URL, back to page 1 when the Status filter changes) so the page height stays bounded as expense records grow, and fix the desktop columns so REFERENCE / DESCRIPTION / AMOUNT / STATUS AND NEXT STEP keep the same edges on every page. The two-column layout with "Missing receipts" on the right, the shared ≤900px collapse and every existing action stay intact.

**Architecture:** Changes stay in `frontend/src/pages/assistant/AssistantExpenses.jsx` (slice + `Pagination`, `useUrlQuery` page) and a scoped CSS block in `frontend/src/styles/global.css`. `SubmissionTable.jsx` is shared with the Purchase requests page and is not modified; only the rows it receives change.

**Tech Stack:** React 19, node:test source assertions, oxlint, Vite build.

**Spec:** Session request (2026-12-11): client-side pagination for "My expenses" (8/page, `?page=`, range indicator, reset on Status change); keep the four columns aligned on desktop and collapsing cleanly at ≤900px; keep the Missing receipts card on the right; tests + build; report changed files and verification only. No commits, pushes or stashes.

## Global Constraints

- Keep the Status filter (`#ra-expenses-status`), expense reference links (`onOpen` → side panel), amounts, stage pill + next-step notes, Missing receipts card (upload action, "+N more"), loading/error/empty states and the Project line / LibBanner.
- Do not modify `SubmissionTable.jsx` (the Purchase requests page shares it); slice `items` in the page.
- The two-column layout stays `.pl-row pl-row-main` (1.6fr / 1fr, Missing receipts second) and keeps its existing `@media (max-width:900px)` single-column override; the table keeps the shared `.ra-table` card collapse.
- Client-side paging is safe: `ResearchAssistantController::submissions` returns the whole filtered list (no server paging).
- List page follows the RA convention (Tracking / Purchase requests): `?page=` read from the URL, display clamped to the last page, `scrollTarget` ref to the page top, page changes replace history via `update()`.
- 44px minimum control height, `<th scope="col">`, caption retained.
- Pre-existing failure (baseline, not ours): `src/lib/reportRows.test.js:37` — must remain the only failure; report it by name.

## Review Focus

1. **Page reset** — the Status select passes `page: ''` with the filter change; a stale `?page=9` clamps to the last page.
2. **Bounded height** — 8 rows a page inside the existing My expenses card, footer inside the card so Missing receipts does not jump.
3. **Column determinism** — fixed columns only on wide desktops (`min-width:1200px`): reference 124px, amount 120px, status 34%, description takes the rest; below that the shared auto layout keeps the responsive behaviour.
4. **Shared component untouched** — `SubmissionTable.jsx` has no diff; Purchase requests renders as before.
5. **Two columns preserved** — `.pl-row-main` untouched; Missing receipts stays the second (right) card above 900px and stacks below on mobile.

---

### Task 1: RED — source assertions in a new expenses test

**Files:**
- Create: `frontend/src/pages/assistantExpenses.test.js`

**Interfaces:**
- Produces (regexes must match Task 2/3 output exactly): `PER_PAGE = 8`, URL page read, `pageSlice`/`Pagination` wiring, status `page: ''`, `ra-expenses-card`, CSS fixed-column block.

- [ ] **Step 1: Write the five tests**

- [ ] **Step 2: Run to verify RED**

Run: `node --test src/pages/assistantExpenses.test.js`
Expected: FAIL (the page still renders every expense and has no footer).

### Task 2: CSS — fixed desktop columns scoped to the My expenses card

**Files:**
- Modify: `frontend/src/styles/global.css`

**Interfaces:**
- Produces: `@media (min-width:1200px){ .ra-expenses-card .ra-table{table-layout:fixed} … }` with the three widths.

- [ ] **Step 1: Apply the CSS edit**

- [ ] **Step 2: Run to verify partial GREEN**

Run: `node --test src/pages/assistantExpenses.test.js`
Expected: CSS-only test passes; JSX tests still fail.

### Task 3: GREEN — AssistantExpenses.jsx pagination

**Files:**
- Modify: `frontend/src/pages/assistant/AssistantExpenses.jsx`

**Interfaces:**
- Consumes: `pageSlice`, `Pagination`, `useRef`.
- Produces: `PER_PAGE = 8`; `top` ref; `page`/`last`/`currentPage`/`shown`; `items={shown}`; footer `Pagination`; Status passes `page: ''`; `ra-expenses-card` class.

- [ ] **Step 1: Add the paging state, slice and footer**

- [ ] **Step 2: Run to verify GREEN**

Run: `node --test src/pages/assistantExpenses.test.js`
Expected: PASS.

### Task 4: Verification

- [ ] **Step 1: Full frontend suite** — `node --test "src/**/*.test.js"` (from `frontend/`); only the pre-existing `reportRows.test.js:37` failure.

- [ ] **Step 2: Lint and build** — `npm run lint` exit 0 (pre-existing warnings only); `npm run build` ✓.

- [ ] **Step 3: Visual checks** (headless Chrome probe at 1440 / 1100 / 390 against the preview data)

  - 1440: "Showing 1–8 of N expenses", pages 1-2-3…, Prev/Next states, page changes `?page=`, columns share one left edge on every page, Missing receipts stays on the right; Status change drops `?page=`.
  - 1100: two cards side by side, table auto layout still fits, no horizontal page scroll.
  - 390: cards stack, table collapses to one card per expense, compact pager, no horizontal scroll.
  - Expense link opens the side panel; upload action on Missing receipts still present.

- [ ] **Step 4: Report** — changed files + verification results, pre-existing failure by name, no commits/pushes/stashes.

---

## Result

- `frontend/src/pages/assistant/AssistantExpenses.jsx` — "My expenses" pages 8 rows at a time via `pageSlice` + the shared `Pagination` (range, Prev/Next, page buttons, `?page=` in the URL, back to page 1 when Status changes; page clamped to the last one, scroll to the page top), row opens the side panel as before; the row carries `ra-expenses-layout`.
- `frontend/src/styles/global.css` — scoped `.ra-expenses-layout` 2:1 split and `.ra-expenses-card` fixed columns (124 / flexible / 120 / 34%), both only from 1200px; the shared `.ra-table` auto layout and the ≤900px single-column collapse are untouched.
- `frontend/src/pages/assistantExpenses.test.js` — five source tests (paging wiring, sliced rows + footer in the card, Status reset, Missing receipts second in the row, CSS scope), RED before the change.
- `docs/superpowers/plans/2026-12-11-expenses-pagination.md` — this plan.

Verification:
- `node --test src/pages/assistantExpenses.test.js` — 5/5 pass.
- Full suite — 706 tests, 705 pass; only the pre-existing `src/lib/reportRows.test.js:37` failure remains.
- `npm run lint` — exit 0 (pre-existing warnings only).
- `npm run build` — ✓ built (pre-existing chunk-size notice).
- Headless Chrome with the preview data (10 expenses on project 1): 1440 → 8 rows / 2 pages, "Showing 1–8 of 10 expenses", columns share one left edge on pages 1 and 2 (124 / 201 / 120 / 229), Missing receipts stays right, Status change drops `?page=`, reference opens the side panel, no console errors; 1100 → two cards side by side, no page overflow; 390 → cards stack (My expenses then Missing receipts), one collapsed card per expense, "Page 1 of 2" compact pager, no horizontal scroll.
