# RA Overview — Recent-Records Alignment & Balancing-Grid Layout Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refine two sections of the Research Assistant Overview (`/dashboard/research-assistant`): (1) "My latest records" rows get one consistent badge column track so status badges, dates and amounts form clean vertical columns on desktop (the ≤900px card collapse stays); (2) "Balancing query" moves the Line item selector onto its own row above the metric grid, which becomes a full-width grid that adapts 4-or-5 cards without an orphaned 4+1 wrap (3 columns 900–1200px, 2 columns ≤900px), with a subtle green tint on "Available". The existing rule that renders "Older, waiting" only when `legacy > 0` is kept (Option B, user-approved).

**Architecture:** CSS-only layout change in `frontend/src/styles/global.css` plus one className in `frontend/src/components/assistant/BalancingCheck.jsx` (`BalanceFigures` adds `is-legacy` when `legacy > 0`). No JSX restructuring: `.ra-balance-row` keeps field + `BalanceFigures` children; a single-column grid stacks them. All links, tooltips (`Tip`), calculations (`peso`, balancing payload), data fetching and responsive collapse rules untouched.

**Tech Stack:** React 19, plain CSS tokens, node:test source-assertion tests (no JSX renderer), oxlint, Vite build.

**Spec:** Session request (2026-12-11), Option B approved: (1) fixed badge track sized to the widest possible status badge — measured in-page at 1440: widest = "Approved (before routing)" **167px** ("Cancelled (partly fulfilled)" 166, "Archived (not counted)" 152, "Waiting for the check" 142) ⇒ **170px** track; (2) selector on its own row above the grid; keep `legacy > 0` gating; desktop 4/5 columns by card count, 3 cols 900–1200px, 2 cols ≤900px, no orphaned card; subtle green tint on Available; (3) tests + build, report changed files. No commits, pushes, or stashes.

## Global Constraints

- **NO commits, pushes, or stashes** — explicit user directive; it overrides this skill's commit steps. Every task ends at a verification step.
- Keep all existing links (`Every line item`, record links), tooltips (`Tip` on In routing / Older, waiting), calculations and data (balancing payload, `peso()`), and the hide-when-zero rule for "Older, waiting" (`legacy > 0 && …` stays).
- Responsive behavior intact: the ≤900px media block keeps `.ra-recent-row` card collapse (main full width, date col 1, amount col 2/row 3) and `.ra-balance-grid` 2 columns for **both** 4- and 5-card states (the ≤1200 `.is-legacy` rule must not outlive it — equal specificity, later source wins, so the ≤900 selector list is extended).
- Only `.ra-recent-row` / `.ra-balance-*` rules change; `.fin-recent-row` (Finance), `.ra-payroll-totals` + `.ra-balance` cards (AssistantPayroll) must render byte-identical — the Available tint is scoped `.ra-balance-grid .ra-balance.is-available` so payroll's Gross card never gets it.
- Design tokens honoured: green tint uses light values in the `--pg-healthy` family (`#F2F9F5` bg / `#BFE3CD` border, matching `.program-banner.ok`), status stays text + icon (colour is extra emphasis only), controls keep 44px min-height.
- Pre-existing failure (baseline, not ours): `src/lib/reportRows.test.js:37` "the Reports page: a month picker on the Monthly summary card" — must remain the ONLY failure after our work; report it by name.

## Review Focus

1. **Badge track width** — 170px ≥ 167px widest pill; the pill keeps `justify-self:start` so every badge's left edge lands on the same x. A track narrower than 167 would let `white-space:nowrap` pills overflow into the date column — pinned by the exact `170px` in the Task 1 regex.
2. **Mobile collapse** — the desktop template change must not leak past 900px; pinned by the `minmax(0,1fr) auto;row-gap:6px` assertion (existing rule, stays green).
3. **4 vs 5 cards** — `is-legacy` class is the only branch; the `legacy > 0` card render and the class condition use the same variable (both pinned), so grid state can never disagree with card count.
4. **Cascade order** — `.ra-balance-grid.is-legacy` (specificity 0,2,0) from ≤1200 would beat the plain ≤900 rule; pinned by the extended ≤900 selector list.
5. **Payroll isolation** — tint selector requires `.ra-balance-grid` ancestor; AssistantPayroll's `.ra-payroll-totals` has none.

---

### Task 1: RED — layout assertions in uiConsistency.test.js

**Files:**
- Modify: `frontend/src/pages/uiConsistency.test.js` (append two tests after the last test, line 253).

**Interfaces:**
- Produces (regexes must match Task 2/3 output exactly): desktop recent template with `170px` badge track; `.ra-balance-row` single column + capped field; `is-legacy` class expression; base 4-col + `.is-legacy` 5-col; `@media (max-width: 1200px)` 2/3-col pair; ≤900 selector list; Available tint rule.

- [x] **Step 1: Append the two tests**

```js
test('RA Overview recent rows: one fixed badge track on desktop, the card collapse under 900px', () => {
  const css = source('styles/global.css');
  // Fixed track (widest stage pill measured at 167px, "Approved (before routing)"): badge, date and amount line up row to row.
  assert.match(css, /\.ra-recent-row\{display:grid;grid-template-columns:minmax\(0,1fr\) 170px 110px 130px;/);
  assert.match(css, /\.ra-recent-row \.program-pill\{margin-top:0;justify-self:start\}/);
  // Under 900px the rows collapse to cards exactly as before.
  assert.match(css, /\.ra-recent-row\{grid-template-columns:minmax\(0,1fr\) auto;row-gap:6px\}/);
});

test('RA Overview balancing: the Line item picker on its own row, a 4-or-5-card grid that never leaves a card alone', () => {
  const css = source('styles/global.css');
  const check = source('components/assistant/BalancingCheck.jsx');
  // The picker stacks above the grid, capped so the select is not full-bleed.
  assert.match(css, /\.ra-balance-row\{display:grid;grid-template-columns:1fr;gap:12px;align-items:start\}/);
  assert.match(css, /\.ra-balance-row \.ra-balance-line\{margin:0;max-width:340px\}/);
  // "Older, waiting" still renders only while there is any (Option B), and the grid knows which count it has.
  assert.match(check, /\{legacy > 0 && \(/);
  assert.match(check, /className=\{`ra-balance-grid\$\{legacy > 0 \? ' is-legacy' : ''\}`\}/);
  // Desktop: 4 cards in 4 columns, 5 in 5 — no orphaned 4+1.
  assert.match(css, /\.ra-balance-grid\{display:grid;grid-template-columns:repeat\(4,minmax\(0,1fr\)\);gap:10px;margin-top:12px\}/);
  assert.match(css, /\.ra-balance-grid\.is-legacy\{grid-template-columns:repeat\(5,minmax\(0,1fr\)\)\}/);
  // 900–1200px: 2 columns for 4 cards (2+2), 3 for 5 (3+2) — never a lone card.
  assert.match(css, /@media \(max-width: 1200px\)\{\s*\.ra-balance-grid\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}\s*\.ra-balance-grid\.is-legacy\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\)\}\s*\}/);
  // ≤900px keeps two columns for both states (the existing rule, selector extended).
  assert.match(css, /\.ra-balance-grid,\.ra-balance-grid\.is-legacy\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}/);
  // Available: subtle green tint; the value stays text + icon, colour is extra.
  assert.match(css, /\.ra-balance-grid \.ra-balance\.is-available\{border-color:#BFE3CD;background:#F2F9F5\}/);
});
```

- [x] **Step 2: Run to verify RED**

Run: `node --test src/pages/uiConsistency.test.js`
Expected: FAIL — the new tests fail on the not-yet-made CSS/JSX (feature missing, not typos); all other tests in the file still pass.

### Task 2: GREEN — global.css layout rules

**Files:**
- Modify: `frontend/src/styles/global.css`
  - line 4164 block: add `.ra-balance-grid.is-legacy` rule after `.ra-balance-grid`.
  - after 4169 (`is-available b`): add the scoped tint rule.
  - line 4178: desktop recent template `auto` → `170px`.
  - line 4186-4187: `.ra-balance-row` single column + field cap.
  - before the `@media (max-width: 900px)` block (line 4207): insert `@media (max-width: 1200px)` with the 2/3-col pair.
  - line 4208: extend selector to `.ra-balance-grid,.ra-balance-grid.is-legacy`.

**Interfaces:**
- Consumes: nothing (pure CSS).
- Produces: layout only; `.fin-recent-row`, `.ra-payroll-totals` rules untouched.

- [x] **Step 1: Apply the six edits** (exact rule texts in Task 1 regexes)

- [x] **Step 2: Run to verify partial GREEN**

Run: `node --test src/pages/uiConsistency.test.js`
Expected: CSS assertions pass; the `is-legacy` className assertion still fails (BalancingCheck not yet changed).

### Task 3: GREEN — BalancingCheck.jsx grid state class

**Files:**
- Modify: `frontend/src/components/assistant/BalancingCheck.jsx` (line 61, `BalanceFigures`).

**Interfaces:**
- Consumes: `legacy` (already computed, line 59).
- Produces: `className={`ra-balance-grid${legacy > 0 ? ' is-legacy' : ''}`}`.

- [x] **Step 1: Add the class** — one line; card render, `pendingTip`, `negative`/`is-over`/`is-available` untouched.

- [x] **Step 2: Run to verify GREEN**

Run: `node --test src/pages/uiConsistency.test.js`
Expected: PASS (all tests in file).

### Task 4: Verification — full suite, lint, build, visuals

**Files:** none modified.

- [x] **Step 1: Full frontend suite**

Run: `node --test "src/**/*.test.js"` (from `frontend/`)
Expected: only the pre-existing `reportRows.test.js:37` failure (report it by name).

- [x] **Step 2: Lint and build**

Run: `npm run lint` (exit 0, pre-existing warnings only) and `npm run build` (succeeds).

- [x] **Step 3: Visual checks (headless Chrome probe, temp dir, not the repo)**

- 1440: badge left edges identical across rows (probe rects); dates/amounts on fixed x; picker row above a single-row 5-card grid (or 4 evenly spread when no legacy pending — switch the select to verify both); Available tinted green; `Tip` icons and `Every line item` link present.
- 1100 (900–1200 band): 5 cards → 3+2, 4 cards → 2+2, no lone card.
- 390: recent rows collapse to the card layout (main full width, date/amount row); balance grid 2 columns as before.
- Payroll page: Gross card has no green tint (scoping check).

- [x] **Step 4: Report**

List changed files + verification results; mention the pre-existing failure by name; confirm no commits/pushes/stashes.

---

## Result (2026-12-11)

- RED → GREEN as planned: `uiConsistency.test.js` **16/16** (14 pre-existing + 2 new). Full suite **691 tests / 690 pass** — the only failure is the pre-existing `src/lib/reportRows.test.js:37` ("the Reports page: a month picker on the Monthly summary card, default the current month"). `npm run lint` exit 0 (pre-existing warnings only), `npm run build` ✓ (pre-existing chunk-size warning).
- Visual/behavioral checks (headless Chrome, measurements + element screenshots):
  - **1440 recent rows**: all 5 rows now share `pillLeft=618, dateLeft=800, amtLeft=922` (before: pill left 644 vs 715 — 71px jag); ≤900px card collapse intact (`mainFullWidth`, `dateCol1`, `amountBelow` all true at 390).
  - **1440 balancing**: picker (340px) on its own row above the grid, left edges flush (`pickerX == gridX == 329`); 5-card state → `is-legacy`, 5 columns, single row (`rowCount=1`), cards 202px; 4-card state (switched select) → plain class, 4 columns × 256px, single row — no orphan in either state; Available computed `rgb(242,249,245)` on `rgb(191,227,205)`; both `Tip` icons and the `/balancing-query` link present.
  - **1100 (900–1200 band)**: 5 cards → 3+2, 4 cards → 2+2 — never a lone card.
  - **390**: picker above, 2-column grid (existing 2+2+1 for 5 cards, unchanged behavior), recent rows collapsed as before.
  - **Payroll isolation**: a synthetic `.ra-payroll-totals .ra-balance.is-available` card computes `rgba(0,0,0,0)` (untinted) while the Overview card is tinted — the scoped selector does not leak.
- Note: the ≤900px `.is-legacy` neutralization is required — `.ra-balance-grid.is-legacy` (specificity 0,2,0) from the ≤1200 block would otherwise beat the plain ≤900 rule; the ≤900 selector list was extended to `.ra-balance-grid,.ra-balance-grid.is-legacy`.
- Widest-badge measurement (in-page, `.program-shell` styles): "Approved (before routing)" 167px > "Cancelled (partly fulfilled)" 166 > "Archived (not counted)" 152 ⇒ 170px track.
- No commits, pushes, or stashes.
