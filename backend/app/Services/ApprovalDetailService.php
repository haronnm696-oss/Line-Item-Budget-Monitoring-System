<?php

namespace App\Services;

use App\Http\Controllers\DocumentController;
use App\Models\ApprovalRequest;
use App\Models\AuditTrail;
use App\Models\Document;
use App\Models\Expense;
use App\Models\PayrollBatch;
use App\Models\Project;
use App\Models\ProjectTranche;
use App\Models\User;
use App\Support\ReleaseLiquidation;
use Illuminate\Support\Carbon;

/**
 * Everything the Program Leader needs to decide one approval request, for
 * the detail side panel: who asked and when, the status history, the
 * type-specific figures and the attachments. Figures come from
 * ProjectFinancialService so they match every other screen.
 */
class ApprovalDetailService
{
    private const HISTORY = [
        'requested' => 'Submitted',
        'approved' => 'Approved',
        'returned' => 'Returned',
        'rejected' => 'Returned',
        'resubmitted' => 'Resubmitted',
        'withdrawn' => 'Withdrawn',
    ];

    public function __construct(private ProjectFinancialService $financials)
    {
    }

    public function detail(ApprovalRequest $approval, User $viewer): array
    {
        $approval->loadMissing(['project', 'requestedBy.primaryRole', 'reviewedBy', 'withdrawnBy', 'tranche', 'liquidation']);
        $project = $approval->project;
        $batch = PayrollService::isEscalation($approval)
            ? PayrollBatch::query()->find(($approval->payload ?? [])['payroll_batch_id'] ?? 0)
            : null;
        $expense = ExpenseWorkflowService::isEscalation($approval)
            ? Expense::query()->with(['libCategory', 'recordedBy', 'plReviewedBy'])->find(($approval->payload ?? [])['expense_id'] ?? 0)
            : null;

        [$canDecide, $blocked] = $this->decidable($approval, $viewer);

        return [
            'id' => $approval->id,
            'type' => $approval->type,
            'type_label' => $approval->typeLabel(),
            'title' => $approval->displayTitle(),
            'description' => $approval->description,
            'justification' => $approval->justification,
            'amount' => $approval->amount !== null ? (float) $approval->amount : null,
            'project' => $project ? ['id' => $project->id, 'code' => $project->code, 'title' => $project->title] : null,
            'requested_by' => $approval->requestedBy ? [
                'id' => $approval->requestedBy->id,
                'name' => $approval->requestedBy->name,
                // Their role on this project (it may differ from their account role).
                'role' => $this->roleOnProject($approval->requestedBy, $approval->project_id),
            ] : null,
            'created_at' => $approval->created_at?->toIso8601String(),
            'resubmitted_at' => $approval->resubmitted_at?->toIso8601String(),
            'reviewed_at' => $approval->reviewed_at?->toIso8601String(),
            'reviewed_by' => $approval->reviewedBy?->name ?? $approval->reviewed_by_name,
            'withdrawn_at' => $approval->withdrawn_at?->toIso8601String(),
            'status' => $approval->displayStatus(),
            'status_label' => $approval->statusLabel(),
            'review_notes' => $approval->review_notes,
            'last_return_reason' => $approval->last_return_reason,
            'history' => $this->history($approval),
            'details' => $project ? ($expense ? $this->expense($expense) : $this->typeDetails($approval, $project, $batch)) : null,
            // Payroll files show pay per person: not listed for Researchers.
            // An escalated expense shows its receipts and other documents.
            'documents' => $this->documents($approval, $expense ?? ($batch && $viewer->canSeePersonnelPay((int) $batch->project_id) ? $batch : null)),
            // Approve / Return only inside the panel, for the Program Leader, on a pending request someone else made.
            'can_decide' => $canDecide,
            'blocked_text' => $blocked,
        ];
    }

    /** The requester's role name on the project, else their account role's (older or removed rows). */
    private function roleOnProject(User $user, $projectId): ?string
    {
        $slug = $projectId ? $user->roleOn((int) $projectId) : null;
        $name = $slug ? \App\Models\Role::where('slug', $slug)->value('name') : null;

        return $name ?? $user->primaryRole?->name;
    }

    /** @return array{0: bool, 1: ?string} */
    private function decidable(ApprovalRequest $approval, User $viewer): array
    {
        if (! $approval->isPending()) {
            return [false, null];
        }
        if (! $viewer->isProgramLeader()) {
            return [false, 'Waiting for the Program Leader.'];
        }
        // Archived: read-only (EnsureProjectWritable refuses the decision too).
        if ($approval->project?->isArchived()) {
            return [false, \App\Support\ArchivedProject::BLOCKED_TEXT];
        }
        if ((int) $approval->requested_by === (int) $viewer->id) {
            return [false, 'You cannot approve a request you created.'];
        }
        // Payroll is no longer approved: it is routed and paid by check.
        if (PayrollService::isEscalation($approval)) {
            return [false, ProgramDashboardService::PAYROLL_CLOSED];
        }
        // Expenses are no longer verified: the check counts them as spent.
        if (ExpenseWorkflowService::isEscalation($approval)) {
            return [false, ProgramDashboardService::EXPENSE_CLOSED];
        }

        return [true, null];
    }

    /** Submitted, returned (with reason), resubmitted, ... oldest first. */
    private function history(ApprovalRequest $approval): array
    {
        $entries = AuditTrail::query()
            ->with('user')
            ->where('model_type', 'ApprovalRequest')
            ->where('model_id', $approval->id)
            ->whereIn('action', array_keys(self::HISTORY))
            ->orderBy('created_at')->orderBy('id')
            ->get()
            ->map(fn (AuditTrail $entry) => [
                'event' => $entry->action === 'rejected' ? 'returned' : $entry->action,
                'label' => self::HISTORY[$entry->action],
                'at' => $entry->created_at ? Carbon::parse($entry->created_at)->toIso8601String() : null,
                'by' => $entry->user?->name,
                'reason' => $entry->reason,
            ])
            ->values();

        // Rows made before these entries existed (seeded, payroll escalations): fall back to the row itself.
        if (! $entries->contains('event', 'requested')) {
            $entries->prepend([
                'event' => 'requested', 'label' => 'Submitted',
                'at' => $approval->created_at?->toIso8601String(),
                'by' => $approval->requestedBy?->name, 'reason' => null,
            ]);
        }
        $decided = $approval->status === 'approved' ? 'approved' : ($approval->status === ApprovalRequest::STORED_RETURNED ? 'returned' : null);
        if ($decided && $approval->reviewed_at && ! $entries->contains('event', $decided)) {
            $entries->push([
                'event' => $decided, 'label' => self::HISTORY[$decided],
                'at' => $approval->reviewed_at->toIso8601String(),
                'by' => $approval->reviewedBy?->name ?? $approval->reviewed_by_name,
                'reason' => $decided === 'returned' ? $approval->review_notes : null,
            ]);
        }
        if ($approval->isWithdrawn() && ! $entries->contains('event', 'withdrawn')) {
            $entries->push([
                'event' => 'withdrawn', 'label' => 'Withdrawn',
                'at' => $approval->withdrawn_at->toIso8601String(),
                'by' => $approval->withdrawnBy?->name, 'reason' => null,
            ]);
        }

        return $entries->values()->all();
    }

    private function typeDetails(ApprovalRequest $approval, Project $project, ?PayrollBatch $batch): ?array
    {
        return match ($approval->type) {
            'disbursement' => $this->fundRelease($approval, $project),
            'budget_realignment' => $this->realignment($approval, $project),
            'liquidation' => $this->liquidation($approval, $project),
            'payroll' => $batch ? $this->payroll($approval, $batch) : null,
            LibApprovalService::TYPE => $this->lib($project),
            default => null,
        };
    }

    /**
     * The Project Leader's Line-Item Budget as it stands (Form B layout) and
     * its totals against the MOA grant.
     */
    private function lib(Project $project): array
    {
        $totals = $this->financials->fundingTotals($project);
        $grant = round((float) $project->funding_agency_amount, 2);

        return [
            'kind' => 'lib',
            'lib_status' => $project->libStatus(),
            'form_b' => $this->financials->formB($project),
            'labels' => ProjectFinancialService::sourceLabels($project),
            'totals' => $totals,
            'grant' => $grant > 0 ? $grant : null,
            'difference' => $grant > 0 ? round($totals['funder'] - $grant, 2) : null,
            'total_budget' => round((float) $project->total_approved_budget, 2),
        ];
    }

    private function fundRelease(ApprovalRequest $approval, Project $project): array
    {
        $tranches = ProjectTranche::query()->where('project_id', $project->id)->orderBy('sequence')->orderBy('id')->get();
        $released = ProjectTranche::sortByPlannedDate($tranches->where('status', 'released'));
        $metrics = $this->financials->financials($project);

        return [
            'kind' => 'fund_release',
            'tranche' => $approval->tranche ? $this->trancheRow($approval->tranche) : null,
            'released' => [
                'total' => ProjectFinancialService::releasedTotal($project),
                'tranches' => $released->map(fn (ProjectTranche $t) => $this->trancheRow($t))->values()->all(),
            ],
            // Earlier released releases with no approved liquidation (a warning beside Approve).
            'liquidation_warning' => ReleaseLiquidation::warning($project, $approval->project_tranche_id ? (int) $approval->project_tranche_id : null),
            'budget' => [
                'budget' => $metrics['budget'],
                'spent' => $metrics['spent'],
                'remaining' => $metrics['remaining'],
            ],
        ];
    }

    /**
     * Source and destination line items, before and after the move. Pending
     * (or returned / withdrawn): "before" is now and "after" applies the
     * amount. Approved: the move is already in the allocations, so "after"
     * is now and "before" takes it back out.
     */
    private function realignment(ApprovalRequest $approval, Project $project): array
    {
        $payload = $approval->payload ?? [];
        $amount = round((float) ($payload['amount'] ?? $approval->amount ?? 0), 2);
        $applied = $approval->status === 'approved';
        $rows = collect($this->financials->balancing($project)['line_items'])->keyBy('id');
        // Older requests have no source: they moved funder money.
        $source = ProjectFinancialService::source($payload['funding_source'] ?? null);
        $labels = ProjectFinancialService::sourceLabels($project);

        $side = function (?int $id, int $sign) use ($rows, $amount, $applied, $source) {
            $row = $id ? $rows->get($id) : null;
            if (! $row) {
                return null;
            }
            $bucket = $row['sources'][$source];
            $now = ['allocated' => $bucket['allocated'], 'spent' => $bucket['spent'], 'pending' => $bucket['pending'], 'available' => $bucket['available']];
            $moved = $now;
            $delta = $sign * $amount * ($applied ? -1 : 1);
            $moved['allocated'] = round($now['allocated'] + $delta, 2);
            $moved['available'] = round($now['available'] + $delta, 2);

            return [
                'id' => $row['id'], 'code' => $row['code'], 'name' => $row['name'], 'type' => $row['type'],
                'before' => $applied ? $moved : $now,
                'after' => $applied ? $now : $moved,
            ];
        };

        return [
            'kind' => 'realignment',
            'amount' => $amount,
            'applied' => $applied,
            'funding_source' => $source,
            'funding_source_label' => $source === \App\Models\LibCategory::SOURCE_COUNTERPART
                ? $labels['implementing_agency'] . ' counterpart'
                : $labels['funder'],
            'from' => $side((int) ($payload['from_lib_category_id'] ?? 0) ?: null, -1),
            'to' => $side((int) ($payload['to_lib_category_id'] ?? 0) ?: null, 1),
        ];
    }

    /**
     * The tranche being liquidated and the verified expenses charged against
     * it. Expenses are not linked to a tranche, so a tranche's expenses are
     * the verified ones dated from its release up to the day before the next
     * released tranche's release (the last released tranche runs to today).
     * The first released tranche starts at the project start date instead,
     * so expenses dated before the first release are counted too.
     */
    private function liquidation(ApprovalRequest $approval, Project $project): array
    {
        $trancheId = $approval->project_tranche_id ?? $approval->liquidation?->project_tranche_id;
        $tranche = $trancheId ? ProjectTranche::query()->where('project_id', $project->id)->find($trancheId) : null;

        $expenses = collect();
        $window = null;
        if ($tranche && $tranche->status === 'released' && $tranche->released_at) {
            $next = ProjectTranche::query()
                ->where('project_id', $project->id)
                ->where('status', 'released')
                ->whereNotNull('released_at')
                ->whereKeyNot($tranche->id)
                ->whereDate('released_at', '>', $tranche->released_at->toDateString())
                ->orderBy('released_at')
                ->first();
            $isFirst = ! ProjectTranche::query()
                ->where('project_id', $project->id)
                ->where('status', 'released')
                ->whereNotNull('released_at')
                ->whereKeyNot($tranche->id)
                ->whereDate('released_at', '<', $tranche->released_at->toDateString())
                ->exists();
            $start = $isFirst && $project->start_date ? Carbon::parse($project->start_date) : null;
            $fromStart = $start !== null && $start->lt($tranche->released_at);
            $from = $fromStart ? $start : $tranche->released_at;
            $window = [
                'from' => $from->toDateString(),
                'to' => $next?->released_at?->copy()->subDay()->toDateString(),
                // project_start (first released tranche) | release
                'starts' => $fromStart ? 'project_start' : 'release',
            ];

            $expenses = ProjectFinancialService::onlySpent(Expense::query()->where('project_id', $project->id))
                ->with('libCategory')
                ->whereDate('expense_date', '>=', $window['from'])
                ->when($window['to'], fn ($q, $to) => $q->whereDate('expense_date', '<=', $to))
                ->orderBy('expense_date')->orderBy('id')
                ->get();
        }

        // Spent = verified expenses and verified payroll: payroll in the window counts too.
        $payroll = $window === null ? collect() : ProjectFinancialService::payrollEntries([(int) $project->id])
            ->filter(fn (array $p) => $p['date'] >= $window['from'] && ($window['to'] === null || $p['date'] <= $window['to']))
            ->map(fn (array $p) => [
                'kind' => 'payroll',
                'id' => $p['key'],
                'date' => $p['date'],
                'reference_no' => $p['reference_no'],
                'payee' => null,
                'description' => $p['description'],
                'line_item' => $p['line_item'],
                'amount' => $p['amount'],
            ]);
        $rows = $expenses->map(fn (Expense $e) => [
            'kind' => 'expense',
            'id' => $e->id,
            'date' => $e->expense_date ? Carbon::parse($e->expense_date)->toDateString() : null,
            'reference_no' => $e->reference_no,
            'payee' => $e->payee,
            'description' => $e->description,
            'line_item' => $e->libCategory?->line_item_name,
            'amount' => round((float) $e->amount, 2),
        ])->concat($payroll)->sortBy('date')->values();

        return [
            'kind' => 'liquidation',
            'tranche' => $tranche ? $this->trancheRow($tranche) : null,
            'released_amount' => $tranche && $tranche->status === 'released' ? round((float) $tranche->amount, 2) : 0.0,
            'period' => $window,
            // Verified expenses and verified payroll in the period.
            'expenses' => $rows->all(),
            'expenses_total' => round((float) $rows->sum('amount'), 2),
        ];
    }

    private function payroll(ApprovalRequest $approval, PayrollBatch $batch): array
    {
        $rows = $batch->rows()->get();

        return [
            'kind' => 'payroll',
            'batch_id' => $batch->id,
            'month' => $batch->monthLabel(),
            'step' => (($approval->payload ?? [])['step'] ?? 'approve') === 'verify' ? 'Verify' : 'Approve',
            'workflow_status' => $batch->workflow_status,
            'people' => $rows->count(),
            'gross_total' => round((float) $rows->sum('gross_pay'), 2),
            'net_total' => round((float) $rows->sum('net_pay'), 2),
        ];
    }

    /** An expense whose verify step was escalated to the Program Leader. */
    private function expense(Expense $expense): array
    {
        return [
            'kind' => 'expense',
            'expense_id' => $expense->id,
            'step' => 'Verify',
            'reference' => $expense->reference_no ?: 'EXP-' . $expense->id,
            'description' => $expense->description,
            'payee' => $expense->payee,
            'expense_date' => $expense->expense_date?->toDateString(),
            'line_item' => $expense->libCategory?->line_item_name,
            'category' => $expense->libCategory?->category_type,
            'amount' => round((float) $expense->amount, 2),
            'workflow_status' => $expense->workflow_status,
            'recorded_by' => $expense->recordedBy?->name,
            'approved_by' => $expense->plReviewedBy?->name,
            'receipts_count' => $expense->receipts()->count(),
        ];
    }

    /** The request's own files, plus the record's files (escalated payroll batch or expense). */
    private function documents(ApprovalRequest $approval, $record): array
    {
        $documents = $approval->documents()->with('uploader')->orderBy('id')->get();
        if ($record) {
            $documents = $documents->concat($record->documents()->with('uploader')->orderBy('id')->get());
        }

        return $documents->map(fn (Document $d) => DocumentController::row($d))->values()->all();
    }

    private function trancheRow(ProjectTranche $tranche): array
    {
        return [
            'id' => $tranche->id,
            // "Release 2": its stored number (see ProjectTranche::releaseLabel).
            'name' => $tranche->releaseLabel(),
            'sequence' => $tranche->sequence,
            'amount' => round((float) $tranche->amount, 2),
            'planned_release_date' => $tranche->planned_release_date?->toDateString(),
            'status' => $tranche->status,
            'released_at' => $tranche->released_at?->toDateString(),
        ];
    }
}
