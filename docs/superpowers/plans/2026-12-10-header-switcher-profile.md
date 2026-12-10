# Header Switcher & Profile Role Display Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop repeating roles in the top header — the project switcher chip omits the role text when the project assignment role equals the account role (showing a distinct project-level role only when it differs), and the profile pill + dropdown head always show the account-level role.

**Architecture:** Two source changes in existing components. `WorkspaceSwitcher.jsx` renders its `ws-switch-role` span conditionally by comparing `workspace.role` against `user.account_role` (both frontend role codes `PRG|PL|RES|RA|FIN`), in both the single-workspace static variant and the multi-workspace ActionMenu button. `RoleShell.jsx` derives its label from `ROLE_MAP[user.account_role]` instead of the active `roleInfo`, in the chip (line 464) and dropdown head (line 476). No routing, auth, notification, or menu behavior changes.

**Tech Stack:** React 19, node:test source-assertion tests (no JSX renderer), oxlint, Vite build.

**Spec:** Session request (2026-12-10): (1) profile pill & dropdown head show the account-level role, keeping avatar, name, email, role pill, Profile, Sign out intact; (2) switcher chip omits the role when the project role matches the account role, shows a distinct indicator only when it differs, aria-label/hover "Working on … as Role" unchanged; (3) update affected tests without weakening intent; (4) run tests + build, report changed files. No commits, pushes, or stashes.

## Global Constraints

- **NO commits, pushes, or stashes** — explicit user directive; it overrides this skill's commit steps. Every task ends at a verification step.
- Keep all behavior: project switching (ActionMenu → `switchWorkspace`), role context (sidebar/routes/badges), notifications, profile link, sign out.
- `workingOn()` aria-label/hover string `` `Working on ${workspace.code} as ${workspace.role_label}` `` stays byte-identical (test-pinned).
- Role comparison is by code: `workspace.role !== user?.account_role`; `user?.account_role` absent ⇒ role still shown (today's behavior).
- Label fallback chain preserved: `ROLE_MAP[user?.account_role]?.label ?? roleInfo?.label ?? fallbackName`.
- Program Leader (no workspaces): switcher still returns `null`; profile still reads "Program Leader".
- No CSS changes unless visual verification shows a concrete defect (44px controls, focus styles, design tokens untouched).
- Pre-existing failure (baseline, not ours): `src/lib/reportRows.test.js:37` "the Reports page: a month picker on the Monthly summary card" — must remain the ONLY failure after our work; report it by name.

## Review Focus

1. **Both switcher variants** (static `only.*` text and ActionMenu `workspace.*` button) must be conditional — both regexes pinned in Task 1; a fix to only one fails the suite.
2. **`account_role` missing** on the user object ⇒ the role must still render; pinned by the exact `user?.account_role` comparison form in both Task 1 regexes (`!== undefined` ⇒ true).
3. **Profile label fallback** (`roleInfo` → `fallbackName`) must survive the ROLE_MAP swap — pinned by the exact `const accountRoleLabel = …` regex in Task 3.
4. **Program Leader path** — switcher `return null` stays (existing assertion in the switcher test); ROLE_MAP lookup yields the same "Program Leader" label as before.
5. **requiredFields.test.js chip pins** (title/ellipsis/hidden-text CSS, `className="program-user-chip" title=…`) must stay green — the chip's class/title attributes are not touched.

---

### Task 1: RED — conditional-role assertions in rolePages.test.js

**Files:**
- Modify: `frontend/src/pages/rolePages.test.js:73-79` (switcher test title + role-span assertion), insert a new profile test after the switcher test (ends line 105).

**Interfaces:**
- Produces (regexes must match Task 2/3 markup exactly): `user?.account_role` comparison in both chip variants; `accountRoleLabel` derived from `ROLE_MAP` in RoleShell.

- [x] **Step 1: Update the switcher test**

Title (line 73) becomes:

```js
test('the workspace switcher: "<CODE>" alone when the project role is the account role, "<CODE> · <Role>" only when it differs, labelled "Working on <CODE> as <Role>", one ActionMenu, headings, role pills', () => {
```

Replace line 79 with:

```js
  // The role text renders only when the project role differs from the account role — both chip variants.
  assert.match(switcher, /<b className="ws-switch-code">\{workspace\.code\}<\/b>\s*\{workspace\.role !== user\?\.account_role && \(\s*<span className="ws-switch-role"> · \{workspace\.role_label\}<\/span>\s*\)\}/);
  assert.match(switcher, /<b className="ws-switch-code">\{only\.code\}<\/b>\s*\{only\.role !== user\?\.account_role && \(\s*<span className="ws-switch-role"> · \{only\.role_label\}<\/span>\s*\)\}/);
```

- [x] **Step 2: Add the profile test** (new test after the switcher test, line 105)

```js
test('the profile pill and dropdown head show the account role; the switcher owns the project role', () => {
  const shell = source('layouts/RoleShell.jsx');
  assert.match(shell, /import \{ ROLE_MAP \} from '\.\.\/lib\/roles';/);
  assert.match(shell, /const accountRoleLabel = ROLE_MAP\[user\?\.account_role\]\?\.label \?\? roleInfo\?\.label \?\? fallbackName;/);
  assert.match(shell, /<span>\{accountRoleLabel\}<\/span>/);
  assert.match(shell, /<em>\{accountRoleLabel\}<\/em>/);
  // The active (workspace) role no longer labels the profile.
  assert.doesNotMatch(shell, /roleLabel = roleInfo\?\.label/);
});
```

- [x] **Step 3: Run to verify RED**

Run: `node --test src/pages/rolePages.test.js`
Expected: FAIL — new assertions against `WorkspaceSwitcher.jsx`/`RoleShell.jsx` (feature missing, not typos); all other tests in the file still pass.

### Task 2: GREEN — WorkspaceSwitcher.jsx conditional role

**Files:**
- Modify: `frontend/src/components/WorkspaceSwitcher.jsx` (destructure line 30-40 comment block, static variant lines 48-57, button content lines 74-89).

**Interfaces:**
- Consumes: `user.account_role` from `useAuth()` (already on the effective user, `AuthContext.jsx:127`).
- Produces: chip shows `<b class="ws-switch-code">CODE</b>` only when `role === account_role`; otherwise the existing `ws-switch-role` span.

- [x] **Step 1: Implement the conditionals**

- Destructure `user` in `useAuth()`.
- Static variant: `{only.role !== user?.account_role && (\n<span className="ws-switch-role"> · {only.role_label}</span>\n)}` after the `ws-switch-code` `<b>`.
- Button content: same with `workspace.*` after the `ws-switch-code` `<b>`.
- Update the two comments that say the chip shows "<CODE> · <Role>" so they describe the conditional.
- `workingOn()`, `buttonLabel`, menu rows, role pills untouched.

- [x] **Step 2: Run to verify partial GREEN**

Run: `node --test src/pages/rolePages.test.js`
Expected: switcher assertions pass; the new profile test still fails (RoleShell not yet changed).

### Task 3: GREEN — RoleShell.jsx account-role label

**Files:**
- Modify: `frontend/src/layouts/RoleShell.jsx` (import block, line 337, chip line 464, dropdown head line 476).

**Interfaces:**
- Consumes: `ROLE_MAP` from `../lib/roles`; `user.account_role` from `useAuth()`.

- [x] **Step 1: Implement the label swap**

- `import { ROLE_MAP } from '../lib/roles';`
- Line 337: `const accountRoleLabel = ROLE_MAP[user?.account_role]?.label ?? roleInfo?.label ?? fallbackName;`
- Chip second line and dropdown `<em>` render `{accountRoleLabel}`.

- [x] **Step 2: Run to verify GREEN**

Run: `node --test src/pages/rolePages.test.js`
Expected: PASS (all tests in file).

### Task 4: Verification — full suite, lint, build, visuals

**Files:** none modified (CSS only if a visual defect is proven).

- [x] **Step 1: Full frontend suite**

Run: `node --test "src/**/*.test.js"`
Expected: 688+ tests, only the pre-existing `reportRows.test.js:37` failure (report it by name).

- [x] **Step 2: Lint and build**

Run: `npm run lint` (only pre-existing warnings) and `npm run build` (succeeds).

- [x] **Step 3: Visual checks at 1440** (headless Chrome probe, temp dir, not the repo)

- Matching-role account (`project.leader@gmail.com`): switcher chip = code only; profile = name + "Project Leader"; dropdown head shows account role; Profile/Sign out present; bell + switching still work.
- Differing-role account (found via read-only preview-DB query): switcher = `CODE · Role`; profile = account role.
- Program Leader: no switcher chip, profile unchanged.

- [x] **Step 4: Report**

List changed files + verification results; mention the pre-existing failure by name; confirm no commits/pushes/stashes.

---

## Result (2026-12-10)

- RED → GREEN as planned: `rolePages.test.js` (20/20), full suite **689 tests / 688 pass** — the only failure is the pre-existing `src/lib/reportRows.test.js:37` ("the Reports page: a month picker on the Monthly summary card", stale after commit `fe46813`). `npm run lint` exit 0 (pre-existing warnings only), `npm run build` ✓.
- Visuals at 1440 (headless Chrome): matching role → chip `MOST-RD-2026-001` only; differing role → `MOST-RD-2026-002 · Research Assistant` with profile `Project Leader`; menu variant open (heading/check/role pills intact); dropdown head (avatar, name, email, role pill) → Profile → Sign out; menu-click switch navigates to `/dashboard/project-leader?project=1` and re-hides the role; Program Leader unchanged (no chip, "Program Leader").
- The preview DB had no differing-role account, so a temporary `project_user` row (user 2 → project 2 as Research Assistant) was inserted for the check and **deleted afterwards** (row id 18; scratch SQLite only).
- CSS untouched — no visual defect found (plan constraint held).
- Observed, pre-existing, NOT touched: `ActionMenu.jsx` `resize` listener reuses `onScroll`, whose `contains(event.target)` throws for resize events (target is `window`, not a Node) — fired once during probing; file has no diff vs HEAD.
- No commits, pushes, or stashes.
