<?php

namespace App\Http\Controllers;

use App\Rules\DateInRange;
use App\Models\Expense;
use App\Models\LibCategory;
use App\Models\Project;
use App\Services\ExpenseWorkflowService;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

/**
 * Expenses of a project (read only) and "Enter check" on an older expense.
 * Expenses are no longer recorded, edited, submitted, approved or verified
 * by hand: new expenses come from the check of a purchase request or
 * payroll batch (DisbursementController). Project scoping is enforced by the
 * project.access middleware.
 */
class ExpenseController extends Controller
{
    public function __construct(private ExpenseWorkflowService $workflow)
    {
    }

    /** GET /api/projects/{project}/expenses?workflow_status= */
    public function index(Request $request, Project $project)
    {
        $data = $request->validate([
            'workflow_status' => ['nullable', Rule::in(array_keys(ExpenseWorkflowService::LABELS))],
        ]);

        $expenses = $project->expenses()
            ->with(['libCategory', 'recordedBy', 'plReviewedBy', 'verifiedBy'])
            ->withCount('receipts')
            ->when($data['workflow_status'] ?? null, fn ($q, $status) => $q->where('workflow_status', $status))
            ->orderByDesc('expense_date')
            ->orderByDesc('id')
            ->get()
            ->map(fn (Expense $expense) => $this->row($expense))
            ->values();

        return response()->json(['expenses' => $expenses]);
    }

    /**
     * POST /api/expenses/{expense}/enter-check { check_no, date_issued } — an
     * older expense submitted or approved before routing (Research Assistant).
     */
    public function enterCheck(Request $request, Expense $expense)
    {
        $data = $request->validate([
            'check_no' => ['required', 'string', 'max:50'],
            'date_issued' => ['bail', 'required', new DateInRange(), 'date_format:Y-m-d'],
        ]);
        $expense = $this->workflow->enterCheck($expense, $data['check_no'], $data['date_issued'], $request->user());

        return response()->json(['message' => 'Check ' . $expense->check_no . ' recorded. It is now spent.', 'expense' => $this->row($expense)]);
    }

    private function row(Expense $expense): array
    {
        $expense->loadMissing(['libCategory', 'recordedBy', 'plReviewedBy', 'verifiedBy']);
        $receipts = $expense->receipts_count ?? $expense->receipts()->count();

        return [
            'id' => $expense->id,
            'project_id' => $expense->project_id,
            'lib_category_id' => $expense->lib_category_id,
            'purchase_request_id' => $expense->purchase_request_id,
            'line_item' => $expense->libCategory?->line_item_name,
            'funding_source' => $expense->funding_source ?: LibCategory::SOURCE_FUNDER,
            'description' => $expense->description,
            'payee' => $expense->payee,
            'reference_no' => $expense->reference_no,
            'amount' => round((float) $expense->amount, 2),
            'expense_date' => $expense->expense_date?->toDateString(),
            'check_no' => $expense->check_no,
            'date_issued' => $expense->date_issued?->toDateString(),
            'source' => $expense->source,
            'status' => $expense->status,
            'workflow_status' => $expense->workflow_status,
            'workflow_label' => ExpenseWorkflowService::label($expense),
            'return_reason' => $expense->return_reason,
            'receipts_count' => (int) $receipts,
            'recorded_by' => $expense->recordedBy ? ['id' => $expense->recordedBy->id, 'name' => $expense->recordedBy->name] : null,
            'pl_reviewed_by' => $expense->plReviewedBy ? ['id' => $expense->plReviewedBy->id, 'name' => $expense->plReviewedBy->name] : null,
            'verified_by' => $expense->verifiedBy ? ['id' => $expense->verifiedBy->id, 'name' => $expense->verifiedBy->name] : null,
            'submitted_at' => $expense->submitted_at?->toIso8601String(),
            'pl_reviewed_at' => $expense->pl_reviewed_at?->toIso8601String(),
            'verified_at' => $expense->verified_at?->toIso8601String(),
        ];
    }
}
