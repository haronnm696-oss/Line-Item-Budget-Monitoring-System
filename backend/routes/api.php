<?php

use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;
use App\Http\Controllers\AuthController;
use App\Http\Controllers\ApprovalController;
use App\Http\Controllers\AuditTrailController;
use App\Http\Controllers\BalancingController;
use App\Http\Controllers\BudgetRequestController;
use App\Http\Controllers\DashboardController;
use App\Http\Controllers\DocumentController;
use App\Http\Controllers\ProjectDocumentController;
use App\Http\Controllers\DisbursementController;
use App\Http\Controllers\ExpenseController;
use App\Http\Controllers\FinanceController;
use App\Http\Controllers\LibController;
use App\Http\Controllers\LibImportController;
use App\Http\Controllers\NotificationController;
use App\Http\Controllers\PayrollController;
use App\Http\Controllers\PersonnelController;
use App\Http\Controllers\ProfileAvatarController;
use App\Http\Controllers\ProgramApprovalController;
use App\Http\Controllers\ProgramAuditController;
use App\Http\Controllers\ProgramDashboardController;
use App\Http\Controllers\ProgramProjectController;
use App\Http\Controllers\ProgramProjectSetupController;
use App\Http\Controllers\ProgramUserController;
use App\Http\Controllers\ProjectController;
use App\Http\Controllers\ProjectLeaderController;
use App\Http\Controllers\PurchaseRequestController;
use App\Http\Controllers\ReportController;
use App\Http\Controllers\ResearchAssistantController;

/*
|--------------------------------------------------------------------------
| API Routes
|--------------------------------------------------------------------------
|
| Here is where you can register API routes for your application. These
| routes are loaded by the RouteServiceProvider within a group which
| is assigned the "api" middleware group. Enjoy building your API!
|
*/

// Gmail + password auth (Sanctum SPA cookie flow).
// Email is globally unique; each user has one primary role that
// decides which dashboard they land on after login.
Route::post('/login', [AuthController::class, 'login'])->middleware('web', 'throttle:10,1');
Route::post('/register', [AuthController::class, 'register'])->middleware('web', 'throttle:5,1');
// The one list of MSU-Main colleges / units and departments (public: Create account needs it).
Route::get('/academic-units', fn () => response()->json(\App\Support\AcademicUnits::payload()))->middleware('throttle:60,1');
Route::post('/forgot-password', [AuthController::class, 'forgotPassword'])->middleware('web', 'throttle:5,1');
// Password reset by emailed 6-digit code: request -> verify -> new password.
Route::post('/forgot-password/verify', [AuthController::class, 'verifyResetCode'])->middleware('web', 'throttle:10,1');
Route::post('/reset-password', [AuthController::class, 'resetPassword'])->middleware('web', 'throttle:10,1');
Route::post('/logout', [AuthController::class, 'logout'])->middleware('web');
Route::get('/me', [AuthController::class, 'me'])->middleware('auth:sanctum', 'active.account');

// Dashboard analytics & quick actions.
// active.account: a deactivated user loses access on the next request.
// project.access: routes naming a project (or a project's record) are open
// only to the Program Leader and users assigned to that project.
Route::middleware(['auth:sanctum', 'active.account', 'project.access'])->group(function () {
    Route::get('/dashboard/program-leader', [DashboardController::class, 'programLeader']);
    Route::get('/projects', [ProjectController::class, 'index']);
    Route::get('/projects/{project}', [ProjectController::class, 'show']);
    Route::get('/projects/{project}/tranches', [DashboardController::class, 'tranches']);
    Route::get('/projects/{project}/burn-rate', [DashboardController::class, 'burnRate']);
    Route::get('/projects/{project}/compliance', [DashboardController::class, 'compliance']);

    Route::get('/audit', [AuditTrailController::class, 'index']);

    // Read-only. Decisions are Program Leader-only: POST /program/approvals/{approval}/decision.
    Route::get('/approvals', [ApprovalController::class, 'index']);
    // One request for the review panel (details, history, attachments).
    Route::get('/approvals/{approval}', [ApprovalController::class, 'show']);

    // Expense workflow (ExpenseWorkflowService): draft -> submitted ->
    // endorsed ("Approved by Project Leader") -> verified, or returned.
    Route::get('/projects/{project}/expenses', [ExpenseController::class, 'index']);
    Route::post('/projects/{project}/expenses', [ExpenseController::class, 'store']);
    Route::patch('/expenses/{expense}', [ExpenseController::class, 'update']);
    Route::delete('/expenses/{expense}', [ExpenseController::class, 'destroy']);
    Route::post('/expenses/{expense}/submit', [ExpenseController::class, 'submit']);
    Route::post('/expenses/{expense}/endorse', [ExpenseController::class, 'endorse']);
    Route::post('/expenses/{expense}/return', [ExpenseController::class, 'returnExpense']);
    Route::post('/expenses/{expense}/verify', [ExpenseController::class, 'verify']);
    Route::post('/expenses/{expense}/reject', [ExpenseController::class, 'reject']);
    // Earlier PATCH form of verify / reject, same rules.
    Route::patch('/expenses/{expense}/verify', [ExpenseController::class, 'verify']);
    Route::patch('/expenses/{expense}/reject', [ExpenseController::class, 'reject']);

    // Payroll (PayrollService): create / compute a month's rows; submit,
    // approve / return and verify / reject act on the month's batch.
    // A verified batch counts as spent (ProjectFinancialService).
    Route::get('/projects/{project}/payroll', [PayrollController::class, 'index']);
    Route::post('/projects/{project}/payroll', [PayrollController::class, 'store']);
    Route::post('/projects/{project}/payroll/compute', [PayrollController::class, 'compute']);
    Route::patch('/payroll/{payroll}', [PayrollController::class, 'update']);
    Route::post('/payroll-batches/{payrollBatch}/submit', [PayrollController::class, 'submit']);
    Route::post('/payroll-batches/{payrollBatch}/endorse', [PayrollController::class, 'endorse']);
    Route::post('/payroll-batches/{payrollBatch}/return', [PayrollController::class, 'returnBatch']);
    Route::post('/payroll-batches/{payrollBatch}/verify', [PayrollController::class, 'verify']);
    Route::post('/payroll-batches/{payrollBatch}/reject', [PayrollController::class, 'reject']);
    // Personnel (PersonnelService): the team appointed by Special Order, paid
    // honoraria through payroll. Read here by role; Program Leader edits below.
    Route::get('/projects/{project}/personnel', [PersonnelController::class, 'index']);

    // Purchase requests (PurchaseRequestService): draft -> submitted ->
    // approved by Project Leader, or returned; an approved request ends as
    // fulfilled (an expense is linked) or cancelled. No Finance step.
    Route::get('/projects/{project}/purchase-requests', [PurchaseRequestController::class, 'index']);
    Route::post('/projects/{project}/purchase-requests', [PurchaseRequestController::class, 'store']);
    Route::patch('/purchase-requests/{purchaseRequest}', [PurchaseRequestController::class, 'update']);
    Route::delete('/purchase-requests/{purchaseRequest}', [PurchaseRequestController::class, 'destroy']);
    Route::post('/purchase-requests/{purchaseRequest}/submit', [PurchaseRequestController::class, 'submit']);
    Route::post('/purchase-requests/{purchaseRequest}/endorse', [PurchaseRequestController::class, 'endorse']);
    Route::post('/purchase-requests/{purchaseRequest}/return', [PurchaseRequestController::class, 'returnRequest']);
    Route::post('/purchase-requests/{purchaseRequest}/cancel', [PurchaseRequestController::class, 'cancel']);
    // Finance/Admin: PR, SAI and ALOBS numbers and dates of an approved request.
    Route::patch('/purchase-requests/{purchaseRequest}/numbers', [PurchaseRequestController::class, 'numbers']);
    // MSU Purchase Request form (PDF print view and CSV); not for Researchers.
    Route::get('/purchase-requests/{purchaseRequest}/form', [PurchaseRequestController::class, 'form']);
    Route::get('/purchase-requests/{purchaseRequest}/form/csv', [PurchaseRequestController::class, 'formCsv']);

    // Document routing (DisbursementRoutingService): the Research Assistant
    // records each office (PR: OP -> OVCRED -> Budget -> Accounting ->
    // Cashier; payroll from OVCRED), then the Cashier's check, which creates
    // the verified expenses. Actions answer 403 until LIB_ROUTING_ENABLED.
    Route::post('/purchase-requests/{purchaseRequest}/routing-steps', [DisbursementController::class, 'stepForRequest']);
    Route::post('/purchase-requests/{purchaseRequest}/back-to-draft', [DisbursementController::class, 'requestBackToDraft']);
    Route::post('/purchase-requests/{purchaseRequest}/cancel-routing', [DisbursementController::class, 'cancelRequest']);
    Route::post('/purchase-requests/{purchaseRequest}/issue-check', [DisbursementController::class, 'issueForRequest']);
    Route::post('/payroll-batches/{payrollBatch}/routing-steps', [DisbursementController::class, 'stepForBatch']);
    Route::post('/payroll-batches/{payrollBatch}/back-to-draft', [DisbursementController::class, 'batchBackToDraft']);
    Route::post('/payroll-batches/{payrollBatch}/cancel', [DisbursementController::class, 'cancelBatch']);
    Route::post('/payroll-batches/{payrollBatch}/issue-check', [DisbursementController::class, 'issueForBatch']);
    Route::patch('/routing-steps/{routingStep}', [DisbursementController::class, 'correctStep']);
    Route::delete('/routing-steps/{routingStep}', [DisbursementController::class, 'undoStep']);
    // Read-only: what is in routing, and the List of disbursements.
    Route::get('/projects/{project}/routing', [DisbursementController::class, 'routing']);
    Route::get('/projects/{project}/disbursements', [DisbursementController::class, 'index']);

    // Budget requests from the Project Leader to the Program Leader.
    Route::get('/projects/{project}/budget-requests', [BudgetRequestController::class, 'index']);
    Route::post('/projects/{project}/budget-requests', [BudgetRequestController::class, 'store']);
    // A returned request: its maker edits and resubmits it, or withdraws it.
    Route::post('/budget-requests/{approval}/resubmit', [BudgetRequestController::class, 'resubmit']);
    Route::post('/budget-requests/{approval}/withdraw', [BudgetRequestController::class, 'withdraw']);

    // LIB (Form B): the Project Leader prepares the line items while Draft or
    // Returned and submits them; the Program Leader approves or returns the
    // "LIB approval" request (POST /program/approvals/{approval}/decision).
    Route::get('/projects/{project}/lib', [LibController::class, 'show']);
    Route::post('/projects/{project}/lib/submit', [LibController::class, 'submit']);
    Route::post('/projects/{project}/line-items', [LibController::class, 'storeLineItem']);
    // Form B from a CSV file: the template, the preview (dry run) and the import (confirm=1).
    Route::get('/projects/{project}/line-items/import-template', [LibImportController::class, 'template'])->middleware('throttle:form-b-import');
    Route::post('/projects/{project}/line-items/import', [LibImportController::class, 'import'])->middleware('throttle:form-b-import');
    Route::patch('/line-items/{libCategory}', [LibController::class, 'updateLineItem']);
    Route::delete('/line-items/{libCategory}', [LibController::class, 'destroyLineItem']);

    // Balancing query per line item.
    Route::get('/projects/{project}/balancing', [BalancingController::class, 'show']);

    // Project Leader pages (read-only; decisions use the workflow routes above).
    Route::get('/projects/{project}/leader-overview', [ProjectLeaderController::class, 'overview']);
    Route::get('/projects/{project}/leader-badges', [ProjectLeaderController::class, 'badges']);
    Route::post('/projects/{project}/budget-requests/seen', [ProjectLeaderController::class, 'requestsSeen']);
    Route::get('/projects/{project}/review-queue', [ProjectLeaderController::class, 'queue']);
    Route::get('/projects/{project}/review-queue/{type}/{id}', [ProjectLeaderController::class, 'show'])->where('id', '[0-9]+');
    // Verified (spent) expenses, 25 per page; any member of the project.
    Route::get('/projects/{project}/transactions', [ProjectLeaderController::class, 'transactions']);

    // Research Assistant pages (read-only; changes use the workflow routes above).
    Route::get('/projects/{project}/assistant-overview', [ResearchAssistantController::class, 'overview']);
    Route::get('/projects/{project}/assistant-badges', [ResearchAssistantController::class, 'badges']);
    Route::get('/projects/{project}/my-submissions', [ResearchAssistantController::class, 'submissions']);
    Route::get('/projects/{project}/my-submissions/{type}/{id}', [ResearchAssistantController::class, 'show'])->where('id', '[0-9]+');
    // Finance/Admin pages (read-only; verify / reject use the workflow routes above).
    Route::get('/projects/{project}/finance-overview', [FinanceController::class, 'overview']);
    Route::get('/projects/{project}/finance-badges', [FinanceController::class, 'badges']);
    Route::get('/projects/{project}/verification-queue', [FinanceController::class, 'queue']);
    Route::get('/projects/{project}/verification-queue/{type}/{id}', [FinanceController::class, 'show'])->where('id', '[0-9]+');
    Route::get('/projects/{project}/payroll-batches', [FinanceController::class, 'payrollBatches']);
    // Notify RA: ask for the missing receipt of a verified expense (Finance/Admin).
    Route::post('/expenses/{expense}/request-receipt', [FinanceController::class, 'requestReceipt']);
    // Read-only budget summary for any project member (Researcher, Finance/Admin).
    Route::get('/projects/{project}/budget-summary', [FinanceController::class, 'summary']);

    // Project documents (MOA, Forms A/B/C): any member views; uploads below (Program Leader).
    Route::get('/projects/{project}/project-documents', [ProjectDocumentController::class, 'index']);

    // Every document of the project's records (project members).
    Route::get('/projects/{project}/documents', [ResearchAssistantController::class, 'documents']);

    // Documents attached to a record (project members only).
    Route::get('/expenses/{expense}/documents', [DocumentController::class, 'indexForExpense']);
    Route::post('/expenses/{expense}/documents', [DocumentController::class, 'storeForExpense']);
    Route::get('/payroll-batches/{payrollBatch}/documents', [DocumentController::class, 'indexForPayrollBatch']);
    Route::post('/payroll-batches/{payrollBatch}/documents', [DocumentController::class, 'storeForPayrollBatch']);
    Route::get('/purchase-requests/{purchaseRequest}/documents', [DocumentController::class, 'indexForPurchaseRequest']);
    Route::post('/purchase-requests/{purchaseRequest}/documents', [DocumentController::class, 'storeForPurchaseRequest']);
    Route::get('/approvals/{approval}/documents', [DocumentController::class, 'indexForApproval']);
    Route::post('/approvals/{approval}/documents', [DocumentController::class, 'storeForApproval']);
    Route::get('/documents/{document}/download', [DocumentController::class, 'download']);
    Route::delete('/documents/{document}', [DocumentController::class, 'destroy']);

    // In-app notifications of the signed-in user.
    Route::get('/notifications', [NotificationController::class, 'index']);
    Route::get('/notifications/unread-count', [NotificationController::class, 'unreadCount']);
    Route::patch('/notifications/read-all', [NotificationController::class, 'markAllRead']);
    Route::patch('/notifications/{id}/read', [NotificationController::class, 'markRead']);

    // Pending registrations are reviewed only through /program/registrations
    // (Program Leader, below). The older /users/pending and
    // /users/{user}/approve routes were removed.

    Route::get('/projects/{project}/payroll-register', [ReportController::class, 'payrollRegister']);
    Route::get('/projects/{project}/form-b', [ReportController::class, 'formB']);
    Route::get('/projects/{project}/reports/{type}', [ReportController::class, 'export']);
    // Signature block names of the program-wide printed reports.
    Route::get('/report-signatories', [ReportController::class, 'signatories']);

    // Program-wide dashboard: all projects visible to a Program Leader.
    Route::middleware('role.program-leader')->group(function () {
        Route::get('/program/overview', [ProgramDashboardController::class, 'overview']);
        Route::get('/program/projects', [ProgramProjectController::class, 'index']);
        Route::get('/program/projects/export', [ProgramProjectController::class, 'export']);
        // New project dialog: is this code free? (before {project} so it is not read as an id)
        Route::get('/program/projects/code-check', [ProgramProjectSetupController::class, 'codeCheck'])->middleware('throttle:60,1');
        Route::get('/program/projects/{project}', [ProgramProjectController::class, 'show']);
        // Project set-up: details, Project Leader, Line-Item Budget, tranches.
        Route::get('/program/project-options', [ProgramProjectSetupController::class, 'options']);
        // Funders: full name and short name (labels the funder column).
        Route::get('/program/funders', [\App\Http\Controllers\ProgramFunderController::class, 'index']);
        Route::post('/program/funders', [\App\Http\Controllers\ProgramFunderController::class, 'store']);
        Route::patch('/program/funders/{fundingAgency}', [\App\Http\Controllers\ProgramFunderController::class, 'update']);
        Route::post('/program/projects', [ProgramProjectSetupController::class, 'store']);
        Route::patch('/program/projects/{project}', [ProgramProjectSetupController::class, 'update']);
        // Project status lifecycle (ProjectLifecycleService): extension, completion, termination, reopen.
        Route::get('/program/projects/{project}/status', [\App\Http\Controllers\ProgramProjectStatusController::class, 'show']);
        Route::post('/program/projects/{project}/extension', [\App\Http\Controllers\ProgramProjectStatusController::class, 'extend']);
        Route::post('/program/projects/{project}/complete', [\App\Http\Controllers\ProgramProjectStatusController::class, 'complete']);
        Route::post('/program/projects/{project}/terminate', [\App\Http\Controllers\ProgramProjectStatusController::class, 'terminate']);
        Route::post('/program/projects/{project}/reopen', [\App\Http\Controllers\ProgramProjectStatusController::class, 'reopen']);
        Route::post('/program/projects/{project}/tranches', [ProgramProjectSetupController::class, 'storeTranche']);
        Route::post('/program/projects/{project}/tranches/split', [ProgramProjectSetupController::class, 'splitTranches']);
        Route::post('/program/projects/{project}/tranches/renumber', [ProgramProjectSetupController::class, 'renumberTranches']);
        Route::patch('/program/tranches/{projectTranche}', [ProgramProjectSetupController::class, 'updateTranche']);
        Route::delete('/program/tranches/{projectTranche}', [ProgramProjectSetupController::class, 'destroyTranche']);
        Route::post('/program/projects/{project}/personnel', [PersonnelController::class, 'store']);
        Route::patch('/program/personnel/{personnel}', [PersonnelController::class, 'update']);
        Route::delete('/program/personnel/{personnel}', [PersonnelController::class, 'destroy']);
        Route::post('/program/personnel/{personnel}/special-order', [PersonnelController::class, 'uploadSpecialOrder']);
        Route::delete('/program/personnel/{personnel}/special-order', [PersonnelController::class, 'removeSpecialOrder']);
        Route::post('/program/projects/{project}/documents', [ProjectDocumentController::class, 'store']);
        Route::delete('/program/project-documents/{document}', [ProjectDocumentController::class, 'destroy']);
        Route::get('/program/approvals', [ProgramApprovalController::class, 'index']);
        // Read-only: entries are never edited or deleted through the API.
        Route::get('/program/audit', [ProgramAuditController::class, 'index']);
        Route::post('/program/approvals/{approval}/decision', [ProgramDashboardController::class, 'decision']);

        // Account review and per-project role management.
        Route::get('/program/registrations', [ProgramUserController::class, 'registrations']);
        Route::get('/program/registrations/count', [ProgramUserController::class, 'registrationCount']);
        Route::post('/program/registrations/{user}/decision', [ProgramUserController::class, 'decideRegistration']);
        Route::get('/program/users', [ProgramUserController::class, 'index']);
        Route::post('/program/users', [ProgramUserController::class, 'store']);
        Route::patch('/program/users/{user}', [ProgramUserController::class, 'updateDetails']);
        Route::patch('/program/users/{user}/status', [ProgramUserController::class, 'updateStatus']);
        Route::patch('/program/users/{user}/role', [ProgramUserController::class, 'updateRole']);
        // One Program Leader: the role moves only by transfer (password confirmed).
        Route::post('/program/transfer-program-leader', [ProgramUserController::class, 'transferProgramLeader'])->middleware('throttle:5,1');
        Route::post('/program/assignments', [ProgramUserController::class, 'assign']);
        Route::patch('/program/assignments/{user}/{project}', [ProgramUserController::class, 'updateAssignment']);
        Route::delete('/program/assignments/{user}/{project}', [ProgramUserController::class, 'removeAssignment']);
    });
});

// Profile photo: upload/remove act on the signed-in user only; any signed-in
// user may view a photo.
Route::middleware(['auth:sanctum', 'active.account'])->group(function () {
    Route::post('/profile/avatar', [ProfileAvatarController::class, 'store'])->middleware('throttle:20,1');
    Route::delete('/profile/avatar', [ProfileAvatarController::class, 'destroy']);
    // Change password (every role): the other sessions are signed out.
    Route::post('/profile/password', [\App\Http\Controllers\ProfilePasswordController::class, 'update'])->middleware('throttle:5,1');
    Route::get('/users/{user}/avatar', [ProfileAvatarController::class, 'show']);
});

Route::middleware(['auth:sanctum', 'active.account'])->get('/user', function (Request $request) {
    return $request->user();
});
