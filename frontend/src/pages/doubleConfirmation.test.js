import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// No JSX renderer is set up for node:test, so these check the component
// sources (the summaries themselves are tested in lib/confirmSummaries.test.js).
const SRC = fileURLToPath(new URL('..', import.meta.url));
const source = (path) => readFileSync(join(SRC, path), 'utf8');
const between = (text, from, to) => text.slice(text.indexOf(from), to ? text.indexOf(to, text.indexOf(from)) : undefined);

// ------------------------------------------------------------ ConfirmDialog

const dialog = source('components/assistant/ConfirmDialog.jsx');

test('ConfirmDialog: Escape is Cancel / Back, through the shared stack (only the top dialog closes)', () => {
  assert.match(dialog, /import \{ useEscapeKey \} from '\.\.\/\.\.\/lib\/useEscapeKey';/);
  assert.match(dialog, /useEscapeKey\(onClose, busy\);/);
  const hook = source('lib/useEscapeKey.js');
  assert.match(hook, /window\.addEventListener\('keydown', onKeyDown, true\);/);
  assert.match(hook, /escapeStack\.isTop\(token\)/);
  assert.match(hook, /event\.stopPropagation\(\);\s*if \(action === 'close'\) latest\.current\.onEscape\(\);/);
  assert.match(hook, /escapeStack\.remove\(token\);/);
});

test('ConfirmDialog: Cancel (or the reason field) has focus on open; focus returns to the opener', () => {
  assert.match(dialog, /<button ref=\{cancelRef\} type="button" className="program-btn" onClick=\{onClose\} disabled=\{busy\}>\{cancelLabel\}<\/button>/);
  assert.match(dialog, /const focusTarget = useRef\(confirmFocusTarget\(\{ reasonLabel \}\)\);/);
  assert.match(dialog, /focusTarget\.current === 'reason' \? reasonRef\.current : cancelRef\.current/);
  assert.match(dialog, /target\?\.focus\(\);/);
  assert.match(dialog, /if \(opener && typeof opener\.focus === 'function' && document\.contains\(opener\)\) opener\.focus\(\);/);
  // No autoFocus left on the reason field (focus is set once, above).
  assert.doesNotMatch(dialog, /autoFocus/);
  // The default cancel label is Cancel; Back on a review step.
  assert.match(dialog, /cancelLabel = review \? 'Back' : 'Cancel'/);
  assert.doesNotMatch(dialog, />Keep it</);
});

test('ConfirmDialog: summary rows, a note and the "Step 2 of 2" review line', () => {
  assert.match(dialog, /const rows = summaryRows\(summary\);/);
  assert.match(dialog, /<dl className="cd-summary">[\s\S]*<dt>\{row\.label\}<\/dt>[\s\S]*<dd>\{row\.value\}<\/dd>/);
  assert.match(dialog, /\{note && <p className="cd-note">/);
  assert.match(dialog, /\{review && <div className="cd-step">\{REVIEW_STEP_TEXT\}<\/div>\}/);
  assert.match(dialog, /\{busy \? busyLabel : confirmLabel\}/);
  const css = source('styles/global.css');
  for (const rule of ['.cd-overlay{', '.cd-summary{', '.cd-step{', '.cd-note{']) assert.ok(css.includes(rule), rule);
});

test('ConfirmDialog: rendered into document.body; its events never reach the form or panel under it', () => {
  assert.match(dialog, /return createPortal\(/);
  assert.match(dialog, /document\.body,\s*\);/);
  assert.match(dialog, /function submit\(event\) \{\s*event\.preventDefault\(\);\s*event\.stopPropagation\(\);/);
  assert.match(dialog, /onClick=\{\(event\) => \{ event\.stopPropagation\(\); if \(!busy\) onClose\(\); \}\}/);
  assert.match(dialog, /aria-modal="true"/);
  // Tab stays inside.
  assert.match(dialog, /if \(event\.key !== 'Tab' \|\| !panelRef\.current\) return;/);
});

// ------------------------------------------------------------ Review → Confirm

test('Create project: the form button reviews; "Create project" on step 2 saves; Back returns to the form', () => {
  const setup = source('components/program/ProjectSetup.jsx');
  assert.match(setup, /creating \? 'Review project' : 'Save details'/);
  assert.match(setup, /setReview\(\{ \.\.\.body, title: form\.title\.trim\(\), code: form\.code\.trim\(\) \}\);/);
  assert.match(setup, /\{\.\.\.projectCreateConfirm\(form, \{ funders, leaders \}\)\}\s*onClose=\{\(\) => setReview\(null\)\}/);
  assert.match(setup, /save\('post', ENDPOINTS\.programProjects, body, 'Project created\.'\);/);
  // Edit details saves at once (no confirmation on an ordinary save).
  assert.match(setup, /save\('patch', ENDPOINTS\.programProject\(projectId\), \{ \.\.\.body, \.\.\.printed \}, 'Project details saved\.'\);/);
});

test('Approve (LIB and budget requests) opens the confirmation; Return shows what goes back to whom', () => {
  const panel = source('components/program/ApprovalPanel.jsx');
  assert.match(panel, /onClick=\{\(\) => \{ problems\.reset\(\); setConfirming\(true\); \}\}>/);
  assert.match(panel, /\{confirming && approval\?\.can_decide && \(\s*<ConfirmDialog\s*\{\.\.\.approveConfirm\(approval, \{ itemCount: isLib \? formBSummary\(approval\.details\?\.form_b\)\.itemCount : null \}\)\}/);
  assert.match(panel, /onConfirm=\{\(_reason, fail\) => decide\('approved', fail\)\}/);
  assert.match(panel, /if \(confirmFail\) confirmFail\(\{\}, message\);/);
  assert.match(panel, /<p className="pa-return-summary">\{returnSummaryText\(approval\)\}<\/p>/);
});

test('Save check (Add disbursement / Enter the check): Review → Confirm, "counted as spent under" the line item', () => {
  const check = source('components/assistant/IssueCheckDialog.jsx');
  assert.match(check, /onSubmit=\{review\}/);
  assert.match(check, /\{busy \? 'Saving…' : 'Review check'\}/);
  assert.match(check, /\{\.\.\.checkConfirm\(record, \{ check_no: form\.check_no\.trim\(\), date_issued: form\.date_issued \}\)\}/);
  assert.match(check, /onConfirm=\{save\}/);
  assert.match(check, /useEscapeKey\(onClose, busy\);/);
  assert.match(check, /\{spentUnderText\(record\.routing\?\.charges\)\} It cannot be undone here\./);
  assert.doesNotMatch(check, /creates the verified expenses charged/);
  // Add disbursement uses the same dialog.
  assert.match(source('components/disbursements/AddDisbursementDialog.jsx'), /<IssueCheckDialog record=\{record\}/);

  const older = source('components/assistant/EnterExpenseCheckDialog.jsx');
  assert.match(older, /onSubmit=\{review\}/);
  assert.match(older, /\{\.\.\.expenseCheckConfirm\(expense, \{ check_no: form\.check_no\.trim\(\), date_issued: form\.date_issued \}\)\}\s*cancelLabel="Back"/);
  assert.match(older, /useEscapeKey\(onClose, busy\);/);
});

test('Terminate project: Review → Confirm; Record extension asks first; Mark completed names the project', () => {
  const menu = source('components/program/ProjectLifecycleMenu.jsx');
  const terminate = between(menu, 'function TerminateDialog', 'function ReopenDialog');
  assert.match(terminate, /\{busy \? 'Saving…' : 'Review termination'\}/);
  assert.match(terminate, /\{\.\.\.terminationConfirm\(\{ project, form, fileName: file\?\.name \}\)\}/);
  assert.match(terminate, /save\('post', ENDPOINTS\.programProjectTerminate\(projectId\), formBody\(form, file\), 'Project terminated\.'\);/);
  const extend = between(menu, 'function ExtendDialog', 'function CompleteDialog');
  assert.match(extend, /\{\.\.\.extensionConfirm\(\{ project, currentEndDate: lifecycle\.current_end_date, form, fileName: file\?\.name \}\)\}\s*cancelLabel="Back"/);
  const complete = between(menu, 'function CompleteDialog', 'function TerminateDialog');
  assert.match(complete, /Mark \{name \? <b>\{name\}<\/b> : 'this project'\} completed\?/);
});

test('Deactivate user: Review → Confirm; Reactivate saves at once', () => {
  const manage = source('components/program/ProgramUserManage.jsx');
  const status = between(manage, 'export function StatusDialog');
  assert.match(status, /if \(deactivating\) setReviewing\(true\);\s*else send\(\);/);
  assert.match(status, /deactivating \? 'Review deactivation' : 'Reactivate account'/);
  assert.match(status, /\{\.\.\.deactivateConfirm\(user, reason\)\}/);
});

// ------------------------------------------------------------ Other confirmations

test('Approve registration asks first (after its checks); Reject shows who is told', () => {
  const panel = source('components/program/RegistrationReviewPanel.jsx');
  assert.match(panel, /function askApprove\(\) \{\s*if \(busy \|\| !problems\.check\('approved'\)\) return;\s*setConfirming\(true\);/);
  assert.match(panel, /onClick=\{askApprove\}/);
  assert.match(panel, /\{\.\.\.registrationApproveConfirm\(user, \{ roleLabel, projectNames: chosenProjectNames \}\)\}/);
  assert.match(panel, /onConfirm=\{\(\) => \{ setConfirming\(false\); submit\('approved'\); \}\}/);
  assert.match(panel, /<p className="pa-return-summary">\{rejectSummaryText\(user\)\}<\/p>/);
});

test('Withdraw request, payroll document and Special Order file removal ask first', () => {
  const requests = source('pages/leader/MyRequests.jsx');
  assert.match(requests, /<ConfirmDialog\s*\{\.\.\.withdrawConfirm\(row\)\}/);
  assert.doesNotMatch(requests, /aria-label="Confirm withdrawal"/);

  const payroll = source('pages/assistant/AssistantPayroll.jsx');
  const own = between(payroll, 'function OwnDocuments');
  assert.match(own, /onClick=\{\(\) => setRemoving\(doc\)\}/);
  assert.match(own, /confirmLabel="Remove document"/);

  const personnel = source('components/personnel/PersonnelSection.jsx');
  assert.match(personnel, /onClick=\{\(\) => setConfirmRemove\(true\)\}/);
  assert.match(personnel, /title="Remove the Special Order file\?"/);
  assert.match(personnel, /onConfirm=\{\(\) => \{ setConfirmRemove\(false\); run\(\(\) => client\.delete\(endpoint\), 'Special Order removed\.'\); \}\}/);
});

test('Remove dialogs name the action, not "Remove" or "OK"', () => {
  const setup = source('components/program/ProjectSetup.jsx');
  assert.match(setup, /export function RemoveDialog\(\{ title, text, url, confirmLabel = 'Remove', onClose, onSaved \}\)/);
  assert.match(source('components/projects/LibSection.jsx'), /confirmLabel="Remove line item"/);
  assert.match(source('pages/program/ProgramProjectDetail.jsx'), /confirmLabel="Remove release"/);
  assert.match(source('components/personnel/PersonnelSection.jsx'), /confirmLabel="Remove from personnel"/);
  const documents = source('components/projects/ProjectDocumentsSection.jsx');
  assert.match(documents, /confirmLabel="Remove document"/);
  assert.doesNotMatch(documents, /text="Remove this file\?"/);
  // Cancel a purchase request: "Keep it", never a second "Cancel" next to "Cancel purchase request".
  assert.match(source('components/assistant/useRecordActions.jsx'), /confirmLabel=\{`Cancel \$\{noun\}`\}\s*cancelLabel="Keep it"/);
});

test('Record routing step has no confirmation (Undo exists), but focus starts inside and Escape is Cancel', () => {
  const step = source('components/assistant/RoutingStepDialog.jsx');
  assert.doesNotMatch(step, /ConfirmDialog/);
  assert.match(step, /useEscapeKey\(onClose, busy\);/);
  assert.match(step, /invalidProps\('rt-step-date', errors\.received_at\)\} autoFocus \/>/);
  // Undo keeps its confirmation.
  assert.match(source('components/assistant/useRecordActions.jsx'), /title="Remove the last office\?"/);
});

test('no confirmation on an ordinary draft save or while typing', () => {
  for (const path of ['components/assistant/PurchaseRequestDialog.jsx', 'components/leader/BudgetRequestDialog.jsx']) {
    assert.doesNotMatch(source(path), /ConfirmDialog|window\.confirm/, path);
  }
  const setup = source('components/program/ProjectSetup.jsx');
  const lineItem = between(setup, 'export function LineItemDialog', 'export function TrancheDialog');
  assert.doesNotMatch(lineItem, /ConfirmDialog/);
});
