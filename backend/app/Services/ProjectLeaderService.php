<?php

namespace App\Services;

use App\Models\ApprovalRequest;
use App\Models\AuditTrail;
use App\Models\Document;
use App\Models\Expense;
use App\Models\PayrollBatch;
use App\Models\Project;
use App\Models\ProjectUser;
use App\Models\User;
use App\Support\ManilaClock;
use Illuminate\Support\Collection;

/**
 * Read-only views for the Project Leader pages (Overview, Transactions).
 * Every figure comes from the existing services: ProjectFinancialService
 * (budget, spent, remaining, PS/MOOE, receipts), DashboardService (burn
 * rate, tranches), ProgramDashboardService (monthly trend),
 * DisbursementRoutingService (what is in routing) and
 * DisbursementListService (the List of disbursements).
 *
 * Nothing waits for the Project Leader's approval any more: purchase
 * requests and payroll are routed through the offices and paid by check.
 */
class ProjectLeaderService
{
    public const PER_PAGE = 25;
    /** Disbursements on the Overview (newest first). */
    public const RECENT_DISBURSEMENTS = 5;

    public function __construct(
        private ProjectFinancialService $financials,
        private DashboardService $dashboard,
        private ProgramDashboardService $program,
        private DisbursementRoutingService $routing,
        private DisbursementListService $disbursements
    ) {
    }

    /** 403 unless the user is a Project Leader of this project. */
    public function requireLeader(Project $project, User $user): void
    {
        abort_unless($user->hasRoleOn($project, 'project-leader'), 403, 'Only the Project Leader of this project can open this page.');
    }

    // ---------------------------------------------------------------- sidebar badges

    /**
     * requests: budget requests of this project decided since the leader
     *           last opened Project requests (their unread decision notifications)
     */
    public function badges(Project $project, User $user): array
    {
        return [
            'requests' => $this->unseenDecisions($project, $user)->count(),
        ];
    }

    /** Opening Project requests: the decisions shown there count as seen. */
    public function markDecisionsSeen(Project $project, User $user): void
    {
        $ids = $this->unseenDecisions($project, $user)->pluck('id');
        if ($ids->isNotEmpty()) {
            $user->unreadNotifications()->whereIn('id', $ids)->update(['read_at' => now()]);
        }
    }

    private function unseenDecisions(Project $project, User $user): Collection
    {
        return $user->unreadNotifications()->get()->filter(fn ($n) => ($n->data['kind'] ?? null) === 'budget_request'
            && in_array($n->data['event'] ?? null, ['approved', 'returned', 'rejected'], true)
            && (int) ($n->data['project_id'] ?? 0) === (int) $project->id)->values();
    }

    // ---------------------------------------------------------------- overview

    public function overview(Project $project, User $user): array
    {
        $project->loadMissing(['fundingAgency', 'libCategories', 'tranches']);
        $metrics = $this->financials->financials($project);
        $routing = $this->routing->inRouting($project);
        $tranches = $this->dashboard->trancheRows($project);
        $compliance = $this->financials->compliance($project);
        $requests = $this->budgetRequests($project);

        return [
            'project' => $project->statusFields() + [
                'id' => $project->id,
                'code' => $project->code,
                'title' => $project->title,
                // LIB (Form B) approval: draft | submitted | approved | returned.
                'lib_status' => $project->libStatus(),
                'funder' => $project->fundingAgency ? ($project->fundingAgency->acronym ?: $project->fundingAgency->name) : null,
                // The counterpart's owner (Form B field, else the IMPLEMENTING_AGENCY setting).
                'implementing_agency' => ProjectFinancialService::implementingAgencyName($project),
                'start_date' => $project->start_date?->toDateString(),
                'end_date' => $project->end_date?->toDateString(),
            ],
            'kpis' => [
                'total_budget' => $metrics['budget'],
                // Sums of the line items (no separately typed figure).
                'funder_share' => $this->financials->fundingTotals($project)['funder'],
                'counterpart' => $this->financials->fundingTotals($project)['implementing_agency'],
                'total_spent' => $metrics['spent'],
                'remaining' => $metrics['remaining'],
                'utilization_pct' => $metrics['utilization_pct'],
                // Purchase requests and payroll moving through the offices.
                'in_routing' => count($routing),
                'in_routing_amount' => round((float) collect($routing)->sum('amount'), 2),
            ],
            // The newest rows of the List of disbursements (same rows and order).
            'disbursements' => $this->recentDisbursements($project, $user),
            'alerts' => [
                'burn_rate' => $this->dashboard->burnRate($project, $metrics['budget'], $metrics['spent']),
                'next_tranche' => $this->nextTranche($tranches['items'], $requests),
                // 0 = no tranches set yet (next_tranche null then does not mean "all released").
                'tranche_count' => count($tranches['items']),
                // 0 = the Program Leader has not set up the line-item budget yet.
                'line_item_count' => $project->libCategories->count(),
                'missing_receipts' => [
                    'count' => $compliance['missing_receipt'],
                    'items' => array_slice($compliance['missing_items'], 0, 3),
                ],
            ],
            'monthly_expenses' => $this->program->monthlyExpenses(collect([$project]), ManilaClock::today()),
            'category_summary' => $this->program->categorySummary(collect([$project]), $metrics['budget']),
            'transactions' => $this->spentRows($project)->take(5)->values()->all(),
            'requests' => $requests->take(5)->values()->all(),
        ];
    }

    /**
     * The newest disbursements of the project (DisbursementListService, the
     * same rows as the List of disbursements), for an Overview.
     *
     * @return array<int, array<string, mixed>>
     */
    public function recentDisbursements(Project $project, User $user, int $limit = self::RECENT_DISBURSEMENTS): array
    {
        return array_slice($this->disbursements->list($project, $user)['disbursements'], 0, $limit);
    }

    /**
     * The first unreleased release (by planned date), with whether a fund release
     * for it is already pending.
     */
    private function nextTranche(array $tranches, Collection $requests): ?array
    {
        // Rows are in planned-date order (DashboardService::trancheRows).
        $next = collect($tranches)->where('is_released', false)->first();
        if (! $next) {
            return null;
        }
        $pending = $requests->first(fn ($r) => $r['type'] === 'fund_release' && (int) $r['project_tranche_id'] === (int) $next['id'] && $r['status'] === 'pending');

        return $next + ['requested' => (bool) $pending, 'request_id' => $pending['id'] ?? null];
    }

    /** This project's budget requests (same rows as GET budget-requests), newest first. */
    private function budgetRequests(Project $project): Collection
    {
        return $project->approvalRequests()
            ->whereIn('type', array_values(BudgetRequestService::TYPES))
            ->with(['reviewedBy', 'tranche'])
            ->orderByDesc('id')
            ->get()
            ->map(fn (ApprovalRequest $approval) => [
                'id' => $approval->id,
                'type' => array_search($approval->type, BudgetRequestService::TYPES, true) ?: $approval->type,
                'type_label' => $approval->typeLabel(),
                'title' => $approval->displayTitle(),
                'amount' => $approval->amount !== null ? (float) $approval->amount : null,
                'project_tranche_id' => $approval->project_tranche_id,
                // pending | approved | returned | withdrawn
                'status' => $approval->displayStatus(),
                'status_label' => $approval->statusLabel(),
                'reviewed_by' => $approval->reviewedBy?->name ?? $approval->reviewed_by_name,
                'reviewed_at' => $approval->reviewed_at?->toIso8601String(),
                'review_notes' => $approval->review_notes,
                'created_at' => $approval->created_at?->toIso8601String(),
            ]);
    }

    // ---------------------------------------------------------------- transactions

    /**
     * Spent transactions of the project, newest first, 25 per page: verified
     * expenses and verified payroll (one row per batch and line item), the
     * same records Total spent adds up.
     *
     * @param array{from?: string, to?: string, line_item?: int, category?: string, page?: int} $filters
     */
    public function transactions(Project $project, array $filters): array
    {
        $all = $this->spentRows($project, $filters);

        $total = $all->count();
        $amount = round((float) $all->sum('amount'), 2);
        $lastPage = max(1, (int) ceil($total / self::PER_PAGE));
        $page = min(max(1, (int) ($filters['page'] ?? 1)), $lastPage);

        return [
            'transactions' => $all->forPage($page, self::PER_PAGE)->values()->all(),
            'meta' => ['page' => $page, 'per_page' => self::PER_PAGE, 'total' => $total, 'last_page' => $lastPage, 'amount' => $amount],
            'line_items' => $project->libCategories()->orderBy('category_type')->orderBy('id')->get()
                ->map(fn ($item) => ['id' => $item->id, 'name' => $item->line_item_name, 'type' => $item->category_type])->values()->all(),
            // Names of the two funding sources ("DOST", "MSU"), for "Funded by".
            'labels' => ProjectFinancialService::sourceLabels($project),
        ];
    }

    /**
     * Every spent row (transactionRows() shape, plus `kind` expense / payroll),
     * newest first, with the Transactions filters applied.
     *
     * receipt=missing keeps only verified expenses without a receipt (the
     * "Missing receipts" KPI); payroll has no receipts, so it is left out.
     *
     * @param array{from?: string, to?: string, line_item?: int, category?: string, receipt?: string} $filters
     * @return \Illuminate\Support\Collection<int, array<string, mixed>>
     */
    public function spentRows(Project $project, array $filters = [])
    {
        $from = $filters['from'] ?? null;
        $to = $filters['to'] ?? null;
        $lineItem = $filters['line_item'] ?? null;
        $type = $filters['category'] ?? null;
        $missingReceipt = ($filters['receipt'] ?? null) === 'missing';

        $expenses = $this->spentQuery($project)
            ->when($missingReceipt, fn ($q) => ProjectFinancialService::missingReceipt($q))
            ->when($from, fn ($q) => $q->whereDate('expense_date', '>=', $from))
            ->when($to, fn ($q) => $q->whereDate('expense_date', '<=', $to))
            ->when($lineItem, fn ($q) => $q->where('lib_category_id', $lineItem))
            ->when($type, fn ($q) => $q->whereHas('libCategory', fn ($c) => $c->where('category_type', $type)))
            ->get();

        $payroll = ($missingReceipt ? collect() : ProjectFinancialService::payrollEntries([(int) $project->id]))
            ->filter(fn (array $p) => (! $from || $p['date'] >= $from) && (! $to || $p['date'] <= $to)
                && (! $lineItem || (int) $p['lib_category_id'] === (int) $lineItem)
                && (! $type || $p['type'] === $type));

        // Who prepared, approved and verified each batch (never the pay per person).
        $batches = PayrollBatch::query()->whereIn('id', $payroll->pluck('batch_id')->filter()->unique()->values())
            ->with(['preparedBy', 'submittedBy', 'plReviewedBy', 'verifiedBy'])->get()->keyBy('id');
        $people = $this->trailPeople((int) $project->id, $expenses, $batches);

        $payroll = $payroll
            ->map(fn (array $p) => [
                'kind' => 'payroll',
                'id' => $p['key'],
                'batch_id' => $p['batch_id'],
                'date' => $p['date'],
                'description' => $p['description'],
                'payee' => null,
                'reference_no' => $p['reference_no'],
                'line_item' => $p['line_item'],
                'category' => $p['type'],
                'amount' => $p['amount'],
                'receipts_count' => null,
                'documents_count' => $p['batch_id'] ? Document::query()->where('documentable_type', (new PayrollBatch())->getMorphClass())->where('documentable_id', $p['batch_id'])->count() : 0,
                'recorded_by' => $p['recorded_by'],
                'verified_by' => $p['verified_by'],
                'verified_at' => $p['verified_at'],
            ] + $this->payrollTrail($p, $p['batch_id'] ? $batches->get($p['batch_id']) : null, $people));

        return collect($this->transactionRows($expenses, $people))->concat($payroll)
            ->sortBy([['date', 'desc'], ['verified_at', 'desc']])
            ->values();
    }

    public function spentQuery(Project $project)
    {
        return ProjectFinancialService::onlySpent($project->expenses())
            ->with(['libCategory', 'recordedBy', 'plReviewedBy', 'verifiedBy', 'purchaseRequest'])
            ->withCount(['receipts', 'documents'])
            ->orderByDesc('expense_date')
            ->orderByDesc('id');
    }

    /**
     * Transactions rows for verified expenses: what was paid, to whom, when,
     * from which source, and the approval trail (trailPeople()).
     */
    public function transactionRows($expenses, ?array $people = null): array
    {
        $expenses = collect($expenses);
        $people ??= $this->trailPeople((int) ($expenses->first()?->project_id ?? 0), $expenses, collect());

        return $expenses->map(fn (Expense $expense) => [
            // An expense a payroll check created is shown as payroll (its batch's files).
            'kind' => $expense->source === Expense::SOURCE_PAYROLL ? 'payroll' : 'expense',
            'id' => $expense->id,
            'batch_id' => $expense->payroll_batch_id,
            'date' => $expense->expense_date?->toDateString(),
            'description' => $expense->description,
            'payee' => $expense->payee,
            'reference_no' => $expense->reference_no,
            'line_item' => $expense->libCategory?->line_item_name,
            'category' => $expense->libCategory?->category_type,
            'amount' => round((float) $expense->amount, 2),
            'receipts_count' => (int) $expense->receipts_count,
            'documents_count' => (int) $expense->documents_count,
            'recorded_by' => $expense->recordedBy?->name,
            'verified_by' => $expense->verifiedBy?->name,
            'verified_at' => $expense->verified_at?->toIso8601String(),
            'expense_date' => $expense->expense_date?->toDateString(),
            'funding_source' => $expense->funding_source ?: 'funder',
            'purchase_request' => $expense->purchaseRequest ? [
                'id' => $expense->purchaseRequest->id,
                'pr_no' => $expense->purchaseRequest->pr_no,
                'reference' => $expense->purchaseRequest->pr_no ?: $expense->purchaseRequest->reference(),
                'purpose' => $expense->purchaseRequest->description,
            ] : null,
            'submitted_at' => $expense->submitted_at?->toIso8601String(),
            'pl_reviewed_by' => $expense->plReviewedBy?->name,
            'pl_reviewed_at' => $expense->pl_reviewed_at?->toIso8601String(),
            'trail' => $this->expenseTrail($expense, $people),
        ])->values()->all();
    }

    /** Most likely role of a person for a step, in the order tried. */
    private const TRAIL_ROLES = [
        'submitted' => ['research-assistant', 'project-leader', 'finance-admin', 'researcher'],
        'approved' => ['project-leader'],
        'verified' => ['finance-admin', 'program-leader'],
        'returned' => ['project-leader', 'finance-admin', 'program-leader'],
    ];

    /**
     * Everything the trails need, in a few queries: each person's roles on
     * the project (and their primary role, as a fallback), their names, and
     * the returns on record (audit entries "returned" / "rejected").
     *
     * @param Collection<int, Expense> $expenses
     * @param Collection<int, PayrollBatch> $batches
     */
    private function trailPeople(int $projectId, Collection $expenses, Collection $batches): array
    {
        $returns = collect();
        foreach (['Expense' => $expenses, 'PayrollBatch' => $batches] as $type => $records) {
            $ids = $records->pluck('id')->filter()->values();
            if ($ids->isEmpty()) {
                continue;
            }
            $returns[$type] = AuditTrail::query()
                ->where('model_type', $type)->whereIn('model_id', $ids)
                ->whereIn('action', ['returned', 'rejected'])
                ->orderBy('created_at')->orderBy('id')
                ->get(['id', 'user_id', 'action', 'model_id', 'reason', 'created_at'])
                ->groupBy('model_id');
        }

        $userIds = $expenses->flatMap(fn (Expense $e) => [$e->recorded_by, $e->pl_reviewed_by, $e->verified_by])
            ->merge($batches->flatMap(fn (PayrollBatch $b) => [$b->prepared_by, $b->submitted_by, $b->pl_reviewed_by, $b->verified_by]))
            ->merge($returns->flatten(2)->pluck('user_id'))
            ->filter()->unique()->values();

        $users = $userIds->isEmpty() ? collect() : User::query()->whereIn('id', $userIds)->with('primaryRole')->get()->keyBy('id');
        $roles = $userIds->isEmpty() || ! $projectId ? collect() : ProjectUser::query()
            ->where('project_id', $projectId)->whereIn('user_id', $userIds)->with('role')->orderBy('id')->get()
            ->groupBy('user_id')
            ->map(fn (Collection $rows) => $rows->map(fn (ProjectUser $row) => $row->role?->slug)->filter()->unique()->values()->all());

        return ['users' => $users, 'roles' => $roles, 'returns' => $returns];
    }

    /** ['id', 'name', 'role'] of a user for a step, or null. */
    private function trailPerson(array $people, $userId, string $step): ?array
    {
        $user = $userId ? $people['users']->get($userId) : null;
        if (! $user) {
            return null;
        }

        $slugs = $people['roles']->get($user->id, []);
        $slug = collect(self::TRAIL_ROLES[$step])->first(fn ($s) => in_array($s, $slugs, true))
            ?? ($slugs[0] ?? $user->primaryRole?->slug);

        return ['id' => $user->id, 'name' => $user->name, 'role' => ProgramUserService::ROLE_LABELS[$slug] ?? null];
    }

    /** True when the user is a Project Leader of the project (their own records skip the approval step). */
    private function leadsProject(array $people, $userId): bool
    {
        return $userId && in_array('project-leader', $people['roles']->get($userId, []), true);
    }

    /** Earlier returns of a record, oldest first. */
    private function returnSteps(array $people, string $type, $id): array
    {
        $entries = $people['returns'][$type] ?? collect();

        return collect($entries->get($id, []))->map(fn (AuditTrail $entry) => [
            'step' => 'returned',
            'by' => $this->trailPerson($people, $entry->user_id, 'returned'),
            'at' => $entry->created_at?->toIso8601String(),
            'reason' => $entry->reason,
        ])->values()->all();
    }

    /** Approval step: by the Project Leader, skipped for their own record, or none on record (older data). */
    private function approvalStep(array $people, $reviewerId, $reviewedAt, bool $byLeader): array
    {
        if ($reviewerId) {
            return ['step' => 'approved', 'by' => $this->trailPerson($people, $reviewerId, 'approved'), 'at' => $reviewedAt?->toIso8601String(), 'note' => null];
        }

        return [
            'step' => 'approved',
            'by' => null,
            'at' => null,
            'note' => $byLeader ? 'Recorded by the Project Leader; sent straight to Finance' : 'No Project Leader approval on record.',
        ];
    }

    /**
     * Who did what on a verified expense, in order: earlier returns (with
     * their reason), recorded and submitted, approved, verified.
     */
    private function expenseTrail(Expense $expense, array $people): array
    {
        return array_merge($this->returnSteps($people, 'Expense', $expense->id), [
            ['step' => 'submitted', 'by' => $this->trailPerson($people, $expense->recorded_by, 'submitted'), 'at' => $expense->submitted_at?->toIso8601String()],
            $this->approvalStep($people, $expense->pl_reviewed_by, $expense->pl_reviewed_at, $this->leadsProject($people, $expense->recorded_by)),
            ['step' => 'verified', 'by' => $this->trailPerson($people, $expense->verified_by, 'verified'), 'at' => $expense->verified_at?->toIso8601String()],
        ]);
    }

    /**
     * Payroll detail for Transactions: period, number of personnel and the
     * trail (prepared, approved, verified). Never the pay per person, so it
     * is safe for every role that may open Transactions.
     */
    private function payrollTrail(array $entry, ?PayrollBatch $batch, array $people): array
    {
        if (! $batch) {
            // Older payroll rows without a batch: only the verifier is known.
            $verifier = $entry['verified_by'] ? ['id' => null, 'name' => $entry['verified_by'], 'role' => null] : null;

            return [
                'period' => $entry['period'] ?? null,
                'people' => $entry['people'] ?? null,
                'submitted_at' => null,
                'pl_reviewed_by' => null,
                'pl_reviewed_at' => null,
                'trail' => [
                    ['step' => 'submitted', 'by' => null, 'at' => null],
                    $this->approvalStep($people, null, null, false),
                    ['step' => 'verified', 'by' => $verifier, 'at' => $entry['verified_at']],
                ],
            ];
        }

        $submitter = $batch->submitted_by && (int) $batch->submitted_by !== (int) $batch->prepared_by
            ? $this->trailPerson($people, $batch->submitted_by, 'submitted') : null;
        $byLeader = $this->leadsProject($people, $batch->prepared_by) || $this->leadsProject($people, $batch->submitted_by);

        return [
            'period' => $batch->monthLabel(),
            'people' => $entry['people'] ?? null,
            'submitted_at' => $batch->submitted_at?->toIso8601String(),
            'pl_reviewed_by' => $batch->plReviewedBy?->name,
            'pl_reviewed_at' => $batch->pl_reviewed_at?->toIso8601String(),
            'trail' => array_merge($this->returnSteps($people, 'PayrollBatch', $batch->id), [
                ['step' => 'submitted', 'by' => $this->trailPerson($people, $batch->prepared_by, 'submitted'), 'submitted_by' => $submitter, 'at' => $batch->submitted_at?->toIso8601String()],
                $this->approvalStep($people, $batch->pl_reviewed_by, $batch->pl_reviewed_at, $byLeader),
                ['step' => 'verified', 'by' => $this->trailPerson($people, $batch->verified_by, 'verified'), 'at' => $batch->verified_at?->toIso8601String()],
            ]),
        ];
    }
}
