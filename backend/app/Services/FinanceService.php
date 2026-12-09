<?php

namespace App\Services;

use App\Models\Document;
use App\Models\Expense;
use App\Models\PayrollBatch;
use App\Models\Project;
use App\Models\User;
use App\Notifications\WorkflowNotification;
use App\Services\Concerns\RunsWorkflow;
use Illuminate\Support\Carbon;
use Illuminate\Validation\ValidationException;

/**
 * Finance/Admin views (Overview, Payroll list), read only: nothing is
 * verified by hand any more. Purchase requests and payroll are routed
 * through the offices and the Cashier's check counts them as spent
 * (DisbursementRoutingService); the List of disbursements shows what was
 * paid (DisbursementListService). Every figure comes from
 * ProjectFinancialService.
 */
class FinanceService
{
    use RunsWorkflow;

    public function __construct(
        private ProjectFinancialService $financials,
        private PayrollService $payroll,
        private DisbursementRoutingService $routing,
        private ProjectLeaderService $leader
    ) {
    }

    public function requireFinance(Project $project, User $user): void
    {
        abort_unless($user->hasRoleOn($project, 'finance-admin'), 403, 'Only Finance/Admin staff of this project can open this page.');
    }

    // ---------------------------------------------------------------- overview

    public function overview(Project $project, User $user): array
    {
        $metrics = $this->financials->financials($project);
        $compliance = $this->financials->compliance($project);
        $routing = $this->routing->inRouting($project);
        [$start, $end] = $this->thisMonth();
        $spentThisMonth = $this->financials->verifiedBetween($project, $start, $end);

        return [
            'project' => [
                'id' => $project->id,
                'code' => $project->code,
                'title' => $project->title,
                'project_leader' => $project->usersWithRole('project-leader')->orderBy('name')->pluck('name')->join(', ') ?: null,
            ],
            'kpis' => [
                // Purchase requests and payroll moving through the offices.
                'in_routing' => count($routing),
                'in_routing_amount' => round((float) collect($routing)->sum('amount'), 2),
                // Amount that became spent this month (expenses and payroll),
                // and the counts of expenses and payroll batches, kept separate.
                'verified_this_month' => $spentThisMonth['amount'],
                'verified_this_month_expenses' => $spentThisMonth['expenses'],
                'verified_this_month_payroll' => $spentThisMonth['payroll_batches'],
                'month_label' => Carbon::now('Asia/Manila')->format('F Y'),
                'missing_receipts' => $compliance['missing_receipt'],
                'receipt_compliance_pct' => $compliance['compliance_pct'],
                'verified_with_receipt' => $compliance['verified_with_receipt'],
                'verified_expenses' => $compliance['verified'],
                'total_spent' => $metrics['spent'],
                'total_budget' => $metrics['budget'],
                'utilization_pct' => $metrics['utilization_pct'],
            ],
            // The newest rows of the List of disbursements (same rows and order).
            'disbursements' => $this->leader->recentDisbursements($project, $user),
            'late_receipts' => array_slice($this->lateReceipts($project), 0, 5),
        ];
    }

    /** Every payroll batch of the project, newest period first, with its next step (read only). */
    public function payrollBatches(Project $project, User $user): array
    {
        return PayrollBatch::query()->where('project_id', $project->id)
            ->orderByDesc('pay_year')->orderByDesc('pay_month')
            ->get()
            ->map(fn (PayrollBatch $batch) => $this->payrollItem($batch))
            ->values()->all();
    }

    // ---------------------------------------------------------------- receipts

    /**
     * Receipts added to an expense after it was verified (late receipts).
     * Information only: the expense is not verified again.
     */
    public function lateReceipts(Project $project): array
    {
        $expenses = ProjectFinancialService::onlySpent($project->expenses())->whereNotNull('verified_at')->get()->keyBy('id');
        if ($expenses->isEmpty()) {
            return [];
        }

        return Document::query()
            ->with('uploader')
            ->where('documentable_type', (new Expense())->getMorphClass())
            ->whereIn('documentable_id', $expenses->keys())
            ->where('document_type', Document::TYPE_RECEIPT)
            ->orderByDesc('uploaded_at')->orderByDesc('id')
            ->get()
            ->filter(fn (Document $doc) => $doc->uploaded_at && $doc->uploaded_at->greaterThan($expenses[$doc->documentable_id]->verified_at))
            ->take(10)
            ->map(function (Document $doc) use ($expenses) {
                $expense = $expenses[$doc->documentable_id];

                return [
                    'document_id' => $doc->id,
                    'expense_id' => $expense->id,
                    'key' => 'expense-' . $expense->id,
                    'reference' => $expense->reference_no ?: 'EXP-' . $expense->id,
                    'title' => $expense->description,
                    'amount' => round((float) $expense->amount, 2),
                    'uploaded_by' => $doc->uploader?->name,
                    'uploaded_at' => $doc->uploaded_at?->toIso8601String(),
                    'verified_at' => $expense->verified_at?->toIso8601String(),
                ];
            })->values()->all();
    }

    /**
     * "Notify RA": ask for the missing receipt of a verified expense. The
     * person who recorded it and the project's Research Assistants are
     * notified; one audit entry.
     */
    public function requestReceipt(Expense $expense, User $actor): int
    {
        $project = $expense->project;
        $this->requireFinance($project, $actor);
        if (! $expense->awaitsLateReceipt()) {
            throw ValidationException::withMessages(['expense' => ['Only a verified expense without a receipt can be asked for one.']]);
        }

        $recipients = $this->activeUser($expense->recorded_by)
            ->merge($this->projectMembers($project->id, 'research-assistant'))
            ->unique('id')
            ->reject(fn (User $user) => (int) $user->id === (int) $actor->id)
            ->values();

        AuditLogger::transaction(fn () => AuditLogger::write('receipt_requested', $expense, [], [
            'notified' => $recipients->pluck('id')->all(),
        ], $actor));

        $what = trim(implode(' · ', array_filter([$expense->reference_no, $expense->description])));
        $this->notifyUsers($recipients, new WorkflowNotification([
            'kind' => 'expense',
            'event' => 'receipt_requested',
            'title' => 'Receipt needed',
            'message' => "{$actor->name} (Finance/Admin) asks for the receipt of a verified expense: {$what} (₱" . number_format((float) $expense->amount, 2) . ').',
            'expense_id' => $expense->id,
            'project_id' => $expense->project_id,
            'project' => $project->title,
            'actor' => $actor->name,
            'reason' => null,
            'link' => '/expenses?project=' . $expense->project_id . '&open=expense-' . $expense->id,
        ]), $actor);

        return $recipients->count();
    }

    // ---------------------------------------------------------------- rows

    /** One payroll batch for the Finance/Admin Payroll list (no pay per person). */
    private function payrollItem(PayrollBatch $batch): array
    {
        $batch->loadMissing(['rows', 'plReviewedBy', 'verifiedBy', 'preparedBy', 'submittedBy']);
        $rows = $batch->rows;
        $preparer = $batch->submittedBy ?? $batch->preparedBy;
        $person = fn ($u) => $u ? ['id' => $u->id, 'name' => $u->name] : null;

        return [
            'key' => 'payroll-' . $batch->id,
            'type' => 'payroll',
            'type_label' => 'Payroll',
            'id' => $batch->id,
            'project_id' => (int) $batch->project_id,
            'workflow_status' => $batch->workflow_status,
            'return_reason' => $batch->workflow_status === 'returned' ? $batch->return_reason : null,
            'submitted_at' => $batch->submitted_at?->toIso8601String(),
            'approved_by' => $person($batch->plReviewedBy),
            'approved_at' => $batch->pl_reviewed_at?->toIso8601String(),
            'verified_by' => $batch->workflow_status === 'verified' ? $person($batch->verifiedBy) : null,
            'verified_at' => $batch->verified_at?->toIso8601String(),
            'documents_count' => $batch->documents()->count(),
            'reference' => $batch->reference(),
            'title' => 'Payroll ' . $batch->monthLabel(),
            'month' => $batch->monthKey(),
            'details' => $rows->count() . ' ' . ($rows->count() === 1 ? 'person' : 'people') . ' · gross ₱' . number_format((float) $rows->sum('gross_pay'), 2),
            'category' => 'PS',
            'amount' => round((float) $rows->sum('gross_pay'), 2),
            'workflow_label' => PayrollService::LABELS[$batch->workflow_status] ?? $batch->workflow_status,
            'next_step' => match ($batch->workflow_status) {
                'draft', 'returned' => 'Being prepared',
                'verified' => 'Verified (counted in spent)',
                'paid' => 'Paid by check' . ($batch->check_no ? ' no. ' . $batch->check_no : '') . ' (counted in spent)',
                'cancelled' => 'Cancelled' . ($batch->cancel_reason ? ': “' . $batch->cancel_reason . '”' : ''),
                default => $this->payroll->waitingText($batch),
            },
            'submitted_by' => ['id' => $preparer?->id, 'name' => $preparer?->name],
            // Routing of the batch (offices, check) for the timeline.
            'routing' => $this->routing->summary($batch),
            // Verified payroll is spent, charged to each person's PS line item.
            'counts_as_spent' => true,
        ];
    }

    /** First and last moment of the current month in Manila, as stored (app timezone). */
    private function thisMonth(): array
    {
        $now = Carbon::now('Asia/Manila');

        return [
            $now->copy()->startOfMonth()->setTimezone(config('app.timezone')),
            $now->copy()->endOfMonth()->setTimezone(config('app.timezone')),
        ];
    }

    protected function stageLabels(): array
    {
        return PayrollService::LABELS;
    }

    protected function noun(): string
    {
        return 'record';
    }
}
