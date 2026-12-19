<?php

namespace App\Services;

use App\Support\AuditEntryPresenter;
use App\Support\ManilaClock;
use App\Support\Percent;
use App\Models\ApprovalRequest;
use App\Models\AuditTrail;
use App\Models\Document;
use App\Models\Expense;
use App\Models\FundingAgency;
use App\Models\LibCategory;
use App\Models\PayrollBatch;
use App\Models\Project;
use App\Models\ProjectReport;
use App\Models\ProjectTranche;
use App\Support\ReleaseWording;
use App\Support\WaitingNotifications;
use App\Models\User;
use Carbon\Carbon;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

class ProgramDashboardService
{
    /**
     * Newest paid expenses and activity entries a project's detail sends; the
     * page shows them PAGE_SIZE (10) at a time. The Audit log has everything.
     */
    public const DETAIL_LIST_LIMIT = 100;

    /** An older payroll escalation: refused (payroll is routed and paid by check now). */
    public const PAYROLL_CLOSED = 'Payroll is no longer approved here: it is routed through the offices and paid by check.';
    /** An older escalated expense verify step: expenses are no longer verified (the check makes them spent). */
    public const EXPENSE_CLOSED = 'Expenses are no longer verified here: the Research Assistant enters the check, which counts it as spent.';

    public function __construct(private ProjectFinancialService $financials)
    {
    }

    /**
     * Build the single program-wide dashboard payload.
     *
     * @return array<string, mixed>
     */
    public function overview(?string $funder = null): array
    {
        $today = ManilaClock::today();
        $projects = $this->projects($funder);
        $rows = $projects
            ->map(fn (Project $project) => $this->projectRow($project, $today))
            ->values();

        $approvals = $this->approvalRows($projects, $today);
        $verifiedCount = (int) $rows->sum('verified_count');
        $receiptCount = (int) $rows->sum('receipts_count');
        $oldestWaiting = (int) ($approvals->max('days_waiting') ?? 0);
        $budget = round((float) $rows->sum('budget'), 2);
        $spent = round((float) $rows->sum('spent'), 2);
        $released = round((float) $rows->sum('released'), 2);

        return [
            'meta' => [
                'generated_at' => now()->toIso8601String(),
                'funder' => $funder,
                'project_count' => $rows->count(),
            ],
            'kpis' => [
                'portfolio_budget' => round((float) $rows->sum('budget'), 2),
                'total_disbursed' => round((float) $rows->sum('spent'), 2),
                'utilization_pct' => $this->pct((float) $rows->sum('spent'), (float) $rows->sum('budget')),
                'health' => [
                    'healthy' => $rows->where('health', 'Healthy')->count(),
                    'watch' => $rows->where('health', 'Watch')->count(),
                    'at_risk' => $rows->where('health', 'At risk')->count(),
                    'awaiting_release' => $rows->where('health', self::AWAITING_RELEASE)->count(),
                    'closed' => $rows->where('health', 'Closed')->count(),
                    'closeout' => $rows->where('health', self::CLOSEOUT)->count(),
                ],
                // Verified expenses with a receipt document, all projects.
                'avg_receipt_compliance' => $verifiedCount > 0
                    ? round(($receiptCount / $verifiedCount) * 100, 1)
                    : null,
                'pending_approvals' => $approvals->count(),
                'pending_approvals_total' => $approvals->count(),
                'oldest_waiting_days' => $oldestWaiting,
                // Same value as total_disbursed (verified expenses); the
                // clearer name is what the Overview now reads.
                'total_spent' => $spent,
                'remaining' => round($budget - $spent, 2),
                'remaining_pct' => $this->pct($budget - $spent, $budget),
                // Funds the funder has actually released (released tranches).
                'total_released' => $released,
                'not_yet_released' => round(max($budget - $released, 0), 2),
                'released_pct' => $this->pct($released, $budget),
            ],
            'projects' => $rows->all(),
            // The dashboard inbox is intentionally short; the Approvals page
            // exposes the full queue.
            'approvals' => $approvals->take(3)->values()->all(),
            'funders' => $this->funderOptions(),
            'funding_sources' => $this->fundingSources($rows),
            'deadlines' => $this->deadlines($projects, $today),
            'monthly_expenses' => $this->monthlyExpenses($projects, $today),
            'category_summary' => $this->categorySummary($projects, $budget),
        ];
    }

    /**
     * Spent per calendar month of the current year: verified expenses by
     * expense_date and verified payroll by its entry date
     * (ProjectFinancialService::spentEntries()). Months after the current
     * month are future slots with no amount: the Overview is descriptive
     * only and never projects ahead.
     *
     * @return array<int, array{month: string, label: string, amount: float|null, is_future: bool}>
     */
    public function monthlyExpenses(Collection $projects, Carbon $today): array
    {
        $year = (int) $today->year;
        $totals = array_fill(1, 12, 0.0);

        ProjectFinancialService::spentEntries($projects->pluck('id')->map(fn ($id) => (int) $id)->all())
            ->filter(fn (array $entry) => $entry['date'] && (int) substr($entry['date'], 0, 4) === $year)
            ->each(function (array $entry) use (&$totals) {
                $totals[(int) substr($entry['date'], 5, 2)] += $entry['amount'];
            });

        return collect(range(1, 12))->map(function (int $month) use ($year, $today, $totals) {
            $date = Carbon::create($year, $month, 1);
            $future = $month > (int) $today->month;

            return [
                'month' => $date->format('Y-m'),
                'label' => $date->format('M'),
                'amount' => $future ? null : round($totals[$month], 2),
                'is_future' => $future,
            ];
        })->all();
    }

    /**
     * PS vs MOOE: allocated from line items, spent (verified expenses and
     * verified payroll) through their line item. Spending whose line item is
     * missing or not PS/MOOE is reported as uncategorized so the parts always
     * add up to total spent.
     *
     * @return array<string, mixed>
     */
    public function categorySummary(Collection $projects, float $approvedBudget): array
    {
        $allocated = ['PS' => 0.0, 'MOOE' => 0.0];
        foreach ($projects as $project) {
            foreach ($project->libCategories as $category) {
                if (array_key_exists($category->category_type, $allocated)) {
                    $allocated[$category->category_type] += (float) $category->allocated_amount;
                }
            }
        }

        $spent = ['PS' => 0.0, 'MOOE' => 0.0];
        $uncategorized = 0.0;
        $uncategorizedCount = 0;
        ProjectFinancialService::spentEntries($projects->pluck('id')->map(fn ($id) => (int) $id)->all())
            ->each(function (array $entry) use (&$spent, &$uncategorized, &$uncategorizedCount) {
                if (array_key_exists((string) $entry['type'], $spent)) {
                    $spent[$entry['type']] += $entry['amount'];
                } else {
                    $uncategorized += $entry['amount'];
                    $uncategorizedCount++;
                }
            });

        $bucket = fn (string $type) => [
            'allocated' => round($allocated[$type], 2),
            'spent' => round($spent[$type], 2),
            'remaining' => round($allocated[$type] - $spent[$type], 2),
            'utilization_pct' => $this->pct($spent[$type], $allocated[$type]),
        ];
        $lineItemsTotal = round($allocated['PS'] + $allocated['MOOE'], 2);

        return [
            'ps' => $bucket('PS'),
            'mooe' => $bucket('MOOE'),
            'uncategorized' => [
                'spent' => round($uncategorized, 2),
                'count' => $uncategorizedCount,
            ],
            'line_items_total' => $lineItemsTotal,
            'approved_budget' => round($approvedBudget, 2),
            'matches_budget' => abs($lineItemsTotal - $approvedBudget) < 0.005,
        ];
    }

    /**
     * Projects page: the same project rows the overview builds, so spent %,
     * health and the health reason can never differ between the two pages.
     *
     * @return array<string, mixed>
     */
    public function projectList(array $filters = []): array
    {
        $today = ManilaClock::today();
        $funder = $filters['funder'] ?? null;
        // The "Archived" filter lists only archived projects; otherwise they are left out.
        $archived = ! empty($filters['archived']);
        $all = $this->projects($funder, $archived)
            ->map(fn (Project $project) => $this->projectRow($project, $today))
            ->values();

        // Every filter except "at risk", so the toggle can show its count.
        $base = $all->filter(fn (array $row) => $this->matchesFilters($row, $filters))->values();
        $atRiskCount = $base->where('health', 'At risk')->count();
        $rows = ! empty($filters['risk'])
            ? $base->where('health', 'At risk')->values()
            : $base;
        $rows = $this->sortRows($rows, $filters['sort'] ?? null, $filters['dir'] ?? 'asc');

        return [
            'meta' => [
                'generated_at' => now()->toIso8601String(),
                'funder' => $funder,
                'project_count' => $rows->count(),
                'archived' => $archived,
            ],
            // How many projects are archived (the Archived filter's count).
            'archived_count' => Project::query()->onlyArchived()->count(),
            'totals' => [
                'budget' => round((float) $rows->sum('budget'), 2),
                'spent' => round((float) $rows->sum('spent'), 2),
            ],
            'summary' => $this->listSummary($rows, $funder),
            'at_risk_count' => $atRiskCount,
            'projects' => $rows->all(),
            'funders' => $this->funderOptions(),
            'leaders' => $this->leaderOptions(),
            'years' => $this->yearOptions(),
            // Project Leaders leading more than one active project (older data, never fixed automatically).
            'leader_conflicts' => ProjectLeaderRule::conflicts(),
        ];
    }

    /**
     * @param array<string, mixed> $row
     * @param array<string, mixed> $filters
     */
    protected function matchesFilters(array $row, array $filters): bool
    {
        $query = mb_strtolower(trim((string) ($filters['q'] ?? '')));
        if ($query !== ''
            && ! str_contains(mb_strtolower((string) $row['title']), $query)
            && ! str_contains(mb_strtolower((string) $row['code']), $query)) {
            return false;
        }

        // The label ("For closeout") or the key ("for_closeout").
        if (! empty($filters['status'])
            && strcasecmp($row['status'], (string) $filters['status']) !== 0
            && strcasecmp($row['status_key'], (string) $filters['status']) !== 0) {
            return false;
        }

        if (! empty($filters['leader']) && (int) $row['leader_id'] !== (int) $filters['leader']) {
            return false;
        }

        if (! empty($filters['year'])) {
            // A project matches a year when its period includes any day of it.
            $year = (int) $filters['year'];
            $start = $row['start_date'];
            $end = $row['end_date'];

            if ($start && $start > sprintf('%04d-12-31', $year)) {
                return false;
            }
            if ($end && $end < sprintf('%04d-01-01', $year)) {
                return false;
            }
            if (! $start && ! $end) {
                return false;
            }
        }

        return true;
    }

    protected function sortRows(Collection $rows, ?string $sort, string $dir): Collection
    {
        $key = [
            'title' => fn (array $row) => mb_strtolower((string) $row['title']),
            'spent' => fn (array $row) => (float) $row['spent_pct'],
            'period' => fn (array $row) => (string) ($row['start_date'] ?? ''),
        ][$sort] ?? null;

        if (! $key) {
            return $rows->values();
        }

        return ($dir === 'desc' ? $rows->sortByDesc($key) : $rows->sortBy($key))->values();
    }

    /**
     * Totals for exactly the rows on screen. Sums of projectRow() values, the
     * same arithmetic the overview KPIs use.
     *
     * @return array<string, mixed>
     */
    protected function listSummary(Collection $rows, ?string $funder): array
    {
        $allocated = round((float) $rows->sum('budget'), 2);
        $spent = round((float) $rows->sum('spent'), 2);
        $remaining = round($allocated - $spent, 2);

        $funderName = null;
        if ($funder) {
            $agency = ctype_digit((string) $funder)
                ? FundingAgency::find((int) $funder)
                : FundingAgency::where('acronym', $funder)->orWhere('name', $funder)->first();
            $funderName = $agency?->name;
        }

        return [
            'projects' => $rows->count(),
            'ongoing' => $rows->whereIn('status_key', [Project::STATUS_ONGOING, Project::STATUS_EXTENDED])->count(),
            'for_closeout' => $rows->where('status_key', Project::STATUS_FOR_CLOSEOUT)->count(),
            'terminated' => $rows->where('status_key', Project::STATUS_TERMINATED)->count(),
            'completed' => $rows->where('status', 'Completed')->count(),
            'allocated' => $allocated,
            'spent' => $spent,
            'remaining' => $remaining,
            'spent_pct' => $this->pct($spent, $allocated),
            'remaining_pct' => $this->pct($remaining, $allocated),
            'funder_name' => $funderName,
        ];
    }

    /**
     * Users who lead at least one project.
     *
     * @return array<int, array{id: int, name: string}>
     */
    protected function leaderOptions(): array
    {
        return User::query()
            ->whereHas('projectUsers', fn ($assignment) => $assignment
                ->whereHas('role', fn ($role) => $role->where('slug', 'project-leader')))
            ->orderBy('name')
            ->get(['id', 'name'])
            ->map(fn (User $user) => ['id' => $user->id, 'name' => $user->name])
            ->values()
            ->all();
    }

    /**
     * Every year covered by at least one project period, newest first.
     *
     * @return array<int, int>
     */
    protected function yearOptions(): array
    {
        $years = collect();

        Project::query()->get(['start_date', 'end_date'])->each(function (Project $project) use ($years) {
            $start = $project->start_date?->year ?? $project->end_date?->year;
            $end = $project->end_date?->year ?? $start;
            if ($start === null) {
                return;
            }
            foreach (range(min($start, $end), max($start, $end)) as $year) {
                $years->push($year);
            }
        });

        return $years->unique()->sortDesc()->values()->all();
    }

    /**
     * Read-only project detail. The header numbers reuse projectRow(); line
     * items reuse ProjectFinancialService::categoryRows().
     *
     * @return array<string, mixed>
     */
    public function projectDetail(Project $project): array
    {
        $today = ManilaClock::today();
        $project = $this->projectQuery()->whereKey($project->getKey())->firstOrFail();
        $row = $this->projectRow($project, $today);

        return [
            'project' => $row + [
                'description' => $project->description,
                'funder_name' => $project->fundingAgency?->name,
                'agreement' => $project->agreement(),
                // Why "Export Form B" is disabled (no funder / no line items), else null.
                'form_b_blocker' => app(FormBReportService::class)->blocker($project),
            ],
            // The "Project status" card: timeline, closeout checklist, actions.
            'lifecycle' => app(ProjectLifecycleService::class)->summary($project),
            'line_items' => $this->lineItemGroups($project),
            // The same line items laid out like R&D Form B (PS/MOOE, Direct/
            // Indirect, groups) with counterpart and funder columns.
            'form_b' => $this->financials->formB($project),
            'tranches' => $this->trancheRows($project),
            'expenses' => $this->recentExpenses($project),
            'team' => $project->projectUsers
                ->sortBy(fn ($assignment) => [$assignment->role?->name, $assignment->user?->name])
                ->map(fn ($assignment) => [
                    'user_id' => $assignment->user_id,
                    'name' => $assignment->user?->name ?? 'Unknown user',
                    'role' => $assignment->role?->name ?? 'Member',
                    'role_slug' => $assignment->role?->slug,
                ])
                ->values()
                ->all(),
            'activity' => $this->projectActivity($project),
        ];
    }

    /**
     * Approval workspace: filtered rows, tab counts, recently decided rows,
     * and the options needed by the filter bar.
     *
     * @param array<string, mixed> $filters
     * @return array<string, mixed>
     */
    public function approvalList(array $filters = []): array
    {
        $today = ManilaClock::today();

        $query = ApprovalRequest::query()
            ->with(['project.fundingAgency', 'requestedBy.primaryRole', 'requestedBy.projectUsers.role', 'reviewedBy', 'tranche', 'liquidation'])
            ->withCount('documents')
            // Same project scope as the Overview (soft-deleted projects are
            // excluded there), so the Pending count matches its KPI.
            ->whereHas('project')
            // The Type filter values come from ApprovalRequest::FILTER_TYPES
            // (raw type slugs are accepted too).
            ->when($filters['type'] ?? null, function ($query, $type) {
                $query->where('type', ApprovalRequest::storedTypeForFilter($type));
            })
            ->when($filters['project'] ?? null, fn ($query, $project) => $query->where('project_id', $project))
            ->when($filters['funder'] ?? null, function ($query, $funder) {
                if (ctype_digit((string) $funder)) {
                    $query->whereHas('project', fn ($project) => $project->where('funding_agency_id', (int) $funder));
                } else {
                    $query->whereHas('project.fundingAgency', function ($agency) use ($funder) {
                        $agency->where('acronym', $funder)->orWhere('name', $funder);
                    });
                }
            });

        $all = $query->orderBy('created_at')->get();

        // One count per tab, from the same display status the rows use
        // (a stored "rejected" is Returned; see ApprovalRequest::displayStatus()).
        $counts = array_fill_keys(array_keys(ApprovalRequest::STATUS_LABELS), 0);
        foreach ($all as $approval) {
            $counts[$approval->displayStatus()] = ($counts[$approval->displayStatus()] ?? 0) + 1;
        }

        $status = $filters['status'] ?? 'pending';
        $status = $status === 'rejected' ? 'returned' : $status;
        $rows = $all->filter(fn (ApprovalRequest $approval) => $approval->displayStatus() === $status);

        // Pending: oldest first (by when it was last sent). Decided: newest decision first.
        $rows = $status === 'pending'
            ? $rows->sortBy(fn (ApprovalRequest $approval) => [$approval->sentAt()?->timestamp ?? 0, $approval->id])
            : $rows->sortByDesc(fn (ApprovalRequest $approval) => [$approval->reviewed_at?->timestamp ?? 0, $approval->id]);

        $rows = $rows
            ->map(fn (ApprovalRequest $approval) => $this->approvalListRow($approval, $today))
            ->values();

        return [
            'counts' => $counts,
            'approvals' => $rows->all(),
            'projects' => Project::query()
                ->orderBy('title')
                ->get(['id', 'code', 'title'])
                ->map(fn (Project $project) => [
                    'id' => $project->id,
                    'code' => $project->code,
                    'title' => $project->title,
                ])
                ->values()
                ->all(),
            'funders' => $this->funderOptions(),
            // Type filter options (the same list the endpoint validates against).
            'types' => ApprovalRequest::filterTypeOptions(),
        ];
    }

    /**
     * @return array<string, mixed>
     */
    /** The requester's role name on the request's project (loaded rows), else their account role's. */
    protected function requesterRole(ApprovalRequest $approval): ?string
    {
        $user = $approval->requestedBy;
        if (! $user) {
            return null;
        }
        $roles = $user->projectUsers
            ->where('project_id', $approval->project_id)
            ->map(fn ($row) => $row->role)
            ->filter()
            ->keyBy('slug');
        $slug = User::displayRole($roles->keys()->all(), $user->primaryRole?->slug);

        return $slug ? $roles->get($slug)?->name : $user->primaryRole?->name;
    }

    protected function approvalListRow(ApprovalRequest $approval, Carbon $today): array
    {
        $kind = 'other';

        if (in_array($approval->type, ['disbursement', 'payroll'], true)) {
            $kind = 'tranche';
        } elseif ($approval->type === 'budget_realignment') {
            $kind = 'realignment';
        } elseif ($approval->type === 'liquidation') {
            $kind = 'liquidation';
        }

        $created = $approval->sentAt()
            ? $approval->sentAt()->copy()->startOfDay()
            : $today->copy();

        return [
            'id' => $approval->id,
            'kind' => $kind,
            'type' => $approval->type,
            'type_label' => $approval->typeLabel(),
            'title' => $approval->displayTitle(),
            'description' => $approval->description,
            'project_id' => $approval->project_id,
            'project' => $approval->project?->title,
            'project_code' => $approval->project?->code,
            'funder' => $approval->project?->fundingAgency?->acronym
                ?? $approval->project?->fundingAgency?->name,
            'amount' => $approval->amount !== null ? (float) $approval->amount : null,
            'requested_by' => $approval->requestedBy?->name,
            'requested_by_id' => $approval->requested_by,
            // Their role on this project (one account can hold other roles elsewhere).
            'requested_by_role' => $this->requesterRole($approval),
            'days_waiting' => max(0, (int) $created->diffInDays($today)),
            // pending | approved | returned | withdrawn
            'status' => $approval->displayStatus(),
            'status_label' => $approval->statusLabel(),
            'review_notes' => $approval->review_notes,
            'resubmitted_at' => $approval->resubmitted_at?->toIso8601String(),
            'last_return_reason' => $approval->last_return_reason,
            'withdrawn_at' => $approval->withdrawn_at?->toIso8601String(),
            // Legacy rows may have no justification; the UI then shows none.
            'justification' => $approval->justification,
            // Attachments shown in the review panel (an escalated payroll step shows the batch files).
            'documents_count' => $this->documentsCount($approval),
            'created_at' => $approval->created_at?->toIso8601String(),
            'reviewed_at' => $approval->reviewed_at?->toIso8601String(),
            // Fall back to the stored reviewer-name snapshot when the user
            // record is gone.
            'reviewed_by' => $approval->reviewedBy?->name ?? $approval->reviewed_by_name,
        ];
    }

    protected function documentsCount(ApprovalRequest $approval): int
    {
        $count = (int) ($approval->documents_count ?? $approval->documents()->count());
        if (PayrollService::isEscalation($approval)) {
            $count += Document::query()
                ->where('documentable_type', PayrollBatch::class)
                ->where('documentable_id', ($approval->payload ?? [])['payroll_batch_id'] ?? 0)
                ->count();
        }
        if (ExpenseWorkflowService::isEscalation($approval)) {
            $count += Document::query()
                ->where('documentable_type', (new Expense())->getMorphClass())
                ->where('documentable_id', ($approval->payload ?? [])['expense_id'] ?? 0)
                ->count();
        }

        return $count;
    }

    /**
     * Apply one approval decision atomically and write an audit trail row.
     * $decision is "approved" or "returned" ("rejected" is read as
     * "returned"). A return is stored as ApprovalRequest::STORED_RETURNED.
     */
    public function decide(
        ApprovalRequest $approval,
        string $decision,
        ?string $remarks,
        User $actor
    ): ApprovalRequest {
        $decision = $decision === 'approved' ? 'approved' : ApprovalRequest::STORED_RETURNED;
        if ($decision !== 'approved' && trim((string) $remarks) === '') {
            throw ValidationException::withMessages(['remarks' => ['A reason is required to return a request.']]);
        }

        if ((int) $approval->requested_by === (int) $actor->id) {
            abort(403, 'You cannot approve or reject a request you created.');
        }

        if (! $approval->isPending()) {
            abort(409, 'This approval request has already been reviewed.');
        }

        // An older payroll escalation: payroll is no longer approved (it is
        // routed and paid by check), so nobody decides it.
        if (PayrollService::isEscalation($approval)) {
            abort(409, self::PAYROLL_CLOSED);
        }
        if (ExpenseWorkflowService::isEscalation($approval)) {
            abort(409, self::EXPENSE_CLOSED);
        }

        // Approving releases or moves money: refused once the project's
        // status no longer allows it. A return is always allowed.
        if ($decision === 'approved' && $approval->project) {
            $lifecycle = app(ProjectLifecycleService::class);
            if (in_array($approval->type, ['disbursement', 'budget_realignment'], true)) {
                $lifecycle->requireOpenForSpending($approval->project);
            } elseif ($approval->type === 'liquidation') {
                $lifecycle->requireOpenForLiquidation($approval->project);
            }
        }

        AuditLogger::transaction(function () use ($approval, $decision, $remarks, $actor) {
            $locked = ApprovalRequest::query()
                ->with(['liquidation'])
                ->lockForUpdate()
                ->findOrFail($approval->id);

            if ((int) $locked->requested_by === (int) $actor->id) {
                abort(403, 'You cannot approve or reject a request you created.');
            }

            if (! $locked->isPending()) {
                abort(409, 'This approval request has already been reviewed.');
            }

            $oldValues = $locked->toArray();

            $locked->update([
                'status' => $decision,
                'reviewed_by' => $actor->id,
                'reviewed_at' => now(),
                'review_notes' => $remarks,
            ]);

            // The Project Leader's LIB: Approved (locked) or Returned (editable again).
            if (LibApprovalService::isLibApproval($locked)) {
                app(LibApprovalService::class)->decide($locked, $decision, $remarks);
            }

            $this->applyDecision($locked, $decision, $remarks, $actor);

            // Only an approved realignment moves money between line items.
            if (($locked->type ?? '') === 'budget_realignment' && $decision === 'approved') {
                AuditTrail::create([
                    'user_id' => $actor->id,
                    'action' => 'budget_changed',
                    'model_type' => 'ApprovalRequest',
                    'model_id' => $locked->id,
                    'old_values' => $oldValues,
                    'new_values' => $locked->fresh()->toArray(),
                    'reason' => $remarks,
                    'ip_address' => request()->ip(),
                    'created_at' => now(),
                ]);
            }

            AuditTrail::create([
                'user_id' => $actor->id,
                'action' => $decision === 'approved' ? 'approved' : 'returned',
                'model_type' => 'ApprovalRequest',
                'model_id' => $locked->id,
                'old_values' => $oldValues,
                'new_values' => $locked->fresh()->toArray(),
                'reason' => $decision === 'approved' ? null : $remarks,
                'ip_address' => request()->ip(),
                'created_at' => now(),
            ]);
        });

        // The approval no longer waits for any Program Leader: their
        // notifications about it become read (before the decision notices below).
        WaitingNotifications::approvalDecided($approval->fresh());

        // Tell the people concerned once the decision is committed (a failed
        // notification never undoes it).
        if (LibApprovalService::isLibApproval($approval)) {
            app(LibApprovalService::class)->notifyDecision($approval->fresh(), $actor);
        } else {
            app(BudgetRequestService::class)->notifyDecision($approval->fresh(), $actor);
        }

        return $approval->fresh()->load(['requestedBy', 'tranche', 'liquidation']);
    }

    /**
     * @param bool $archived false: the active projects (Overview, Projects);
     *                       true: only the archived ones (Projects > Archived)
     */
    protected function projects(?string $funder, bool $archived = false): Collection
    {
        return $this->projectQuery()
            ->when($archived, fn ($query) => $query->onlyArchived(), fn ($query) => $query->notArchived())
            ->when($funder, function ($query) use ($funder) {
                if (ctype_digit((string) $funder)) {
                    $query->where('funding_agency_id', (int) $funder);
                } else {
                    $query->whereHas('fundingAgency', function ($agency) use ($funder) {
                        $agency->where('acronym', $funder)->orWhere('name', $funder);
                    });
                }
            })
            ->orderBy('start_date')
            ->orderBy('id')
            ->get();
    }

    protected function projectQuery()
    {
        return Project::query()
            ->with([
                'fundingAgency',
                'tranches',
                'reports',
                'liquidations',
                'libCategories',
                'projectUsers.role',
                'projectUsers.user',
                'approvalRequests' => function ($query) {
                    $query->where('status', 'pending')
                        ->with(['requestedBy', 'tranche', 'liquidation']);
                },
            ]);
    }

    /**
     * @return array<string, mixed>
     */
    protected function projectRow(Project $project, Carbon $today): array
    {
        $metrics = $this->financials->financials($project);
        $budget = $metrics['budget'];
        $spent = $metrics['spent'];
        $spentPct = $metrics['utilization_pct'];
        $time = $this->timeMetrics($project, $today);
        $gap = round($spentPct - $time['time_pct'], 1);

        $expenseCount = $metrics['expenses_count'];
        $withReceipt = $metrics['receipts_count'];
        $receiptPct = $metrics['receipt_compliance_pct'];

        $status = $this->financials->derivedStatus($project);
        // Completed / Terminated: "Closed". For closeout: "Closeout" with what
        // is still missing before it can be marked completed.
        $closed = in_array($status, Project::CLOSED_STATUSES, true);
        $closeout = $status === Project::STATUS_FOR_CLOSEOUT;
        $tranche = $this->trancheMetric($project, $today, $spentPct, $closed || $closeout);
        $report = $this->reportMetric($project, $today);
        $terminalFiled = $project->reports->contains(
            fn (ProjectReport $row) => $row->type === 'terminal' && $row->submitted_at !== null
        );
        $released = self::releasedAmount($project);
        if ($closeout) {
            [$health, $reason] = [self::CLOSEOUT, app(ProjectLifecycleService::class)->missingItems($project)];
        } else {
            [$health, $reason] = $this->health($tranche['overdue'], $spentPct, $gap, $receiptPct, $closed, $terminalFiled, $released, $status);
        }
        $buckets = $this->financials->bucketTotals($project);
        $leader = $project->projectUsers
            ->first(fn ($assignment) => $assignment->role?->slug === 'project-leader');

        return $project->statusFields() + [
            'id' => $project->id,
            'code' => $project->code,
            'title' => $project->title,
            'funder' => $this->funderLabel($project),
            'funder_id' => $project->funding_agency_id,
            'funder_reference' => $project->funder_reference,
            // LIB (Form B) approval: draft | submitted | approved | returned.
            'lib_status' => $project->libStatus(),
            'budget' => round($budget, 2),
            'spent' => round($spent, 2),
            'remaining' => round($budget - $spent, 2),
            'spent_pct' => $spentPct,
            'released' => $released,
            'time_pct' => $time['time_pct'],
            'gap' => $gap,
            'elapsed_days' => $time['elapsed_days'],
            'total_days' => $time['total_days'],
            'receipt_compliance_pct' => $receiptPct,
            'expenses_count' => $expenseCount,
            'verified_count' => $metrics['verified_count'],
            'receipts_count' => $withReceipt,
            'tranche_status' => $tranche['status'],
            'tranche_overdue' => $tranche['overdue'],
            'report_status' => $report['status'],
            'next_report' => $report['next'],
            'health' => $health,
            'health_reason' => $reason,
            'health_note' => $closeout ? $reason : $this->healthNote($health, $reason, $gap, $closed),
            'project_leader' => $leader?->user?->name,
            'leader_id' => $leader?->user_id,
            'start_date' => $project->start_date?->toDateString(),
            'end_date' => $project->end_date?->toDateString(),
            'ps' => $buckets['PS'],
            'mooe' => $buckets['MOOE'],
            'last_entry_date' => $this->lastEntryDate($project, $today),
            // projectQuery() eager-loads pending requests only.
            'pending_approvals' => $project->approvalRequests->where('status', 'pending')->count(),
        ];
    }

    /**
     * Projects-page wording for the health reason. The overview keeps
     * health_reason as is; this only rephrases the schedule gap.
     */
    protected function healthNote(string $health, string $reason, float $gap, bool $closed): string
    {
        if ($closed) {
            return 'Not tracked after completion';
        }

        // One wording for the under-spending gap everywhere (health_reason,
        // this note, the Project Leader's budget alerts).
        if (str_starts_with($reason, 'Under-spending')) {
            return $reason;
        }

        if ($health === 'Healthy' && $gap < 0) {
            return self::underSpendingText($gap);
        }

        if ($health === 'Healthy' && $gap > 0) {
            return 'Spending ' . self::points($gap) . ' pts ahead of schedule';
        }

        return $reason;
    }

    /**
     * Most recent recorded expense (any status) or payroll period. A payroll
     * batch counts from the last day of its period's last month, capped at today.
     */
    protected function lastEntryDate(Project $project, Carbon $today): ?string
    {
        $expense = $project->expenses()->max('expense_date');
        $payrollEnd = \App\Models\PayrollBatch::query()->where('project_id', $project->id)->get()
            ->map(fn (\App\Models\PayrollBatch $batch) => $batch->periodEnd())
            ->sortByDesc(fn (Carbon $date) => $date->timestamp)
            ->first();

        $dates = collect();

        if ($expense) {
            $dates->push(Carbon::parse($expense)->startOfDay());
        }

        if ($payrollEnd) {
            $end = $payrollEnd->copy()->endOfMonth()->startOfDay();
            $dates->push($end->greaterThan($today) ? $today->copy() : $end);
        }

        $latest = $dates->sortByDesc(fn (Carbon $date) => $date->timestamp)->first();

        return $latest?->toDateString();
    }

    /**
     * @return array{time_pct: float, elapsed_days: int, total_days: int}
     */
    protected function timeMetrics(Project $project, Carbon $today): array
    {
        $start = $project->start_date
            ? $project->start_date->copy()->startOfDay()
            : $today->copy();
        $end = $project->end_date
            ? $project->end_date->copy()->startOfDay()
            : $start->copy()->addYear();

        $totalDays = max(1, (int) $start->diffInDays($end));
        $elapsedDays = 0;

        if ($today->greaterThan($start)) {
            $elapsedDays = min($totalDays, (int) $start->diffInDays($today));
        }

        return [
            'time_pct' => round(min(100, ($elapsedDays / $totalDays) * 100), 1),
            'elapsed_days' => $elapsedDays,
            'total_days' => $totalDays,
        ];
    }

    /**
     * @return array{status: string, overdue: bool}
     */
    protected function trancheMetric(Project $project, Carbon $today, float $spentPct, bool $closed = false): array
    {
        if ($closed) {
            return ['status' => 'Closed', 'overdue' => false];
        }

        // The final release is the last by planned date (the order releases go out in).
        $tranches = ProjectTranche::sortByPlannedDate($project->tranches);
        $last = $tranches->last();
        $earlierReleased = $last
            ? $tranches->reject(fn (ProjectTranche $tranche) => $tranche->id === $last->id)
                ->every(fn (ProjectTranche $tranche) => $tranche->status === 'released')
            : false;

        // A closeout tranche is expected to stay pending while the project is
        // nearly fully spent. Treat it as "Final pending" rather than overdue
        // so the health reason matches the real risk (budget depletion).
        if ($last && $last->status !== 'released' && $earlierReleased && $spentPct >= 95) {
            return ['status' => 'Final pending', 'overdue' => false];
        }

        if (self::hasOverdueRelease($project)) {
            return ['status' => 'Overdue', 'overdue' => true];
        }

        return ['status' => 'On track', 'overdue' => false];
    }

    /**
     * @return array{status: string, next: array<string, mixed>|null}
     */
    protected function reportMetric(Project $project, Carbon $today): array
    {
        $open = $project->reports
            ->filter(fn (ProjectReport $report) => $report->submitted_at === null)
            ->sortBy(fn (ProjectReport $report) => $report->due_date?->timestamp ?? PHP_INT_MAX)
            ->values();

        $late = $open->first(fn (ProjectReport $report) => $report->due_date && $report->due_date->lt($today));
        $dueSoon = $open->first(function (ProjectReport $report) use ($today) {
            return $report->due_date
                && $report->due_date->greaterThanOrEqualTo($today)
                && $report->due_date->lessThanOrEqualTo($today->copy()->addDays(14));
        });

        $status = $late ? 'Late' : ($dueSoon ? 'Due soon' : 'On time');
        $next = $open->first();

        return [
            'status' => $status,
            'next' => $next ? [
                'id' => $next->id,
                'title' => $next->title,
                'type' => $next->type,
                'due_date' => $next->due_date?->toDateString(),
            ] : null,
        ];
    }

    /** Health of a project past its end date, not yet marked completed (reason: what is missing). */
    public const CLOSEOUT = 'Closeout';

    /** Health of a project with no funds released yet (and no release overdue): neutral, not a risk. */
    public const AWAITING_RELEASE = 'Awaiting release';

    /** The reason shown with AWAITING_RELEASE. */
    public const AWAITING_RELEASE_REASON = 'No funds released yet';

    /** Funds released so far: ProjectFinancialService::releasedTotal() (tranches loaded once for lists). */
    public static function releasedAmount(Project $project): float
    {
        $project->loadMissing('tranches');

        return ProjectFinancialService::releasedTotal($project);
    }

    /** Planned release dates are Philippine calendar dates. */
    public const TIMEZONE = ManilaClock::TIMEZONE;

    /** Today's date in the Philippines (Y-m-d): ManilaClock::todayString(). */
    public static function philippineToday(): string
    {
        return ManilaClock::todayString();
    }

    /**
     * The next release not yet released, by planned date
     * (ProjectTranche::nextToRelease, from the loaded releases), or null when
     * all are released. The same release can be requested next.
     */
    public static function nextUnreleasedRelease(Project $project): ?ProjectTranche
    {
        $project->loadMissing('tranches');

        return ProjectTranche::nextToReleaseIn($project->tranches);
    }

    /**
     * The one overdue release, or null. Only the next unreleased release
     * (by planned date) can be overdue: it is overdue when its planned date is
     * before today (Philippine time). Later unreleased releases stay
     * "Scheduled" even if their planned date has passed.
     *
     * @param  string|null  $today  Y-m-d; defaults to today in the Philippines.
     */
    public static function overdueRelease(Project $project, ?string $today = null): ?ProjectTranche
    {
        $next = self::nextUnreleasedRelease($project);
        $today ??= self::philippineToday();

        return $next
            && $next->planned_release_date
            && $next->planned_release_date->toDateString() < $today
            ? $next
            : null;
    }

    /** True when the project's next unreleased release is past its planned date (see overdueRelease). */
    public static function hasOverdueRelease(Project $project, ?string $today = null): bool
    {
        return self::overdueRelease($project, $today) !== null;
    }

    /**
     * Nothing released yet and no release overdue: the project cannot spend,
     * so it is not scored for under-spending. Used by the Program Leader's
     * project health and the Project Leader's "Spending against time" alert.
     */
    public static function awaitingRelease(float $released, bool $overdue): bool
    {
        return ! $overdue && $released <= 0;
    }

    /** "Under-spending vs timeline by 12.5 pts": the one wording for the schedule gap. */
    public static function underSpendingText(float $gap): string
    {
        return 'Under-spending vs timeline by ' . self::points($gap) . ' pts';
    }

    /** abs(gap) with at most one decimal and no trailing zeros ("12.5", "40"). */
    protected static function points(float $gap): string
    {
        return rtrim(rtrim(number_format(abs($gap), 1, '.', ''), '0'), '.');
    }

    /**
     * $released: funds released so far (released tranches). Until something
     * is released the project cannot spend, so it is not scored for
     * under-spending.
     *
     * @return array{0: string, 1: string}
     */
    protected function health(
        bool $overdue,
        float $spentPct,
        float $gap,
        ?float $receiptPct,
        bool $closed,
        bool $terminalFiled = false,
        float $released = 0.0,
        string $status = Project::STATUS_COMPLETED
    ): array {
        // Closed projects (completed or terminated) are never scored for
        // under-spending. They keep a neutral status instead of a health risk.
        if ($closed) {
            if ($status === Project::STATUS_TERMINATED) {
                return ['Closed', 'Project terminated'];
            }

            return ['Closed', $terminalFiled ? 'Terminal report filed' : 'Project completed'];
        }

        if ($overdue) {
            return ['At risk', 'Release overdue'];
        }

        if (self::awaitingRelease($released, $overdue)) {
            return [self::AWAITING_RELEASE, self::AWAITING_RELEASE_REASON];
        }

        if ($spentPct >= 95) {
            return ['At risk', 'Budget nearly depleted'];
        }

        if ($gap <= -40) {
            return ['At risk', self::underSpendingText($gap)];
        }

        if ($gap <= -20) {
            return ['Watch', self::underSpendingText($gap)];
        }

        if ($receiptPct !== null && $receiptPct < 80) {
            return ['Watch', 'Receipt compliance at ' . $receiptPct . '%'];
        }

        return ['Healthy', 'On track'];
    }

    protected function approvalRows(Collection $projects, Carbon $today): Collection
    {
        $projectMap = $projects->keyBy('id');

        return $projects
            ->flatMap->approvalRequests
            ->sortBy(fn (ApprovalRequest $approval) => $approval->created_at?->timestamp ?? 0)
            ->map(function (ApprovalRequest $approval) use ($projectMap, $today) {
                $project = $projectMap->get($approval->project_id);
                $kind = 'other';

                if (in_array($approval->type, ['disbursement', 'payroll'], true)) {
                    $kind = 'tranche';
                } elseif ($approval->type === 'budget_realignment') {
                    $kind = 'realignment';
                } elseif ($approval->type === 'liquidation') {
                    $kind = 'liquidation';
                }

                $created = $approval->sentAt()
                    ? $approval->sentAt()->copy()->startOfDay()
                    : $today->copy();
                $daysWaiting = max(0, (int) $created->diffInDays($today));

                return [
                    'id' => $approval->id,
                    'kind' => $kind,
                    'type' => $approval->type,
                    'type_label' => $approval->typeLabel(),
                    'title' => $approval->displayTitle(),
                    'description' => $approval->description,
                    'project_id' => $approval->project_id,
                    'project' => $project['title'] ?? 'Unknown project',
                    'project_code' => $project['code'] ?? null,
                    'funder' => $project['funder'] ?? null,
                    'amount' => $approval->amount !== null ? (float) $approval->amount : null,
                    'requested_by' => $approval->requestedBy?->name,
                    'days_waiting' => $daysWaiting,
                    'created_at' => $approval->created_at?->toIso8601String(),
                ];
            })
            ->values();
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    protected function funderOptions(): array
    {
        return FundingAgency::query()
            ->withCount('projects')
            ->orderBy('name')
            ->get()
            ->map(fn (FundingAgency $agency) => [
                'id' => $agency->id,
                'name' => $agency->name,
                'acronym' => $agency->acronym,
                'label' => $agency->acronym ?: $agency->name,
                'project_count' => (int) $agency->projects_count,
            ])
            ->values()
            ->all();
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    protected function fundingSources(Collection $rows): array
    {
        return $rows
            ->groupBy('funder')
            ->map(function (Collection $group, string $label) {
                $allocated = (float) $group->sum('budget');
                $spent = (float) $group->sum('spent');
                $released = (float) $group->sum('released');

                return [
                    'funder' => $label,
                    'released' => round($released, 2),
                    'released_pct' => $this->pct($released, $allocated),
                    'funder_id' => $group->first()['funder_id'] ?? null,
                    'projects' => $group->count(),
                    'allocated' => round($allocated, 2),
                    'spent' => round($spent, 2),
                    'utilization_pct' => $this->pct($spent, $allocated),
                ];
            })
            ->sortByDesc('allocated')
            ->values()
            ->all();
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    protected function deadlines(Collection $projects, Carbon $today): array
    {
        $items = collect();

        foreach ($projects as $project) {
            foreach ($project->reports as $report) {
                if (! $report->due_date) {
                    continue;
                }
                $items->push($this->deadline(
                    'report',
                    $report->title,
                    $project->title,
                    $report->due_date,
                    $today
                ));
            }

            foreach ($project->liquidations as $liquidation) {
                if (! $liquidation->due_date) {
                    continue;
                }
                $items->push($this->deadline(
                    'liquidation',
                    ReleaseWording::apply($liquidation->title, $project->tranches->firstWhere('id', $liquidation->project_tranche_id)),
                    $project->title,
                    $liquidation->due_date,
                    $today
                ));
            }

            foreach ($project->tranches as $tranche) {
                if ($tranche->status === 'released' || ! $tranche->planned_release_date) {
                    continue;
                }
                $items->push($this->deadline(
                    'tranche',
                    $tranche->releaseLabel(),
                    $project->title,
                    $tranche->planned_release_date,
                    $today
                ));
            }

            if ($project->end_date) {
                $items->push($this->deadline(
                    'project_end',
                    'Project end / terminal report',
                    $project->title,
                    $project->end_date,
                    $today
                ));
            }
        }

        return $items
            ->sortBy(fn (array $item) => $item['_date'])
            ->take(12)
            ->map(function (array $item) {
                unset($item['_date']);
                return $item;
            })
            ->values()
            ->all();
    }

    /**
     * @return array<string, mixed>
     */
    protected function deadline(string $type, string $title, string $project, Carbon $date, Carbon $today): array
    {
        $days = (int) $today->diffInDays($date, false);

        if ($days < 0) {
            $status = abs($days) . ' days late';
            $tone = 'over';
        } elseif ($days === 0) {
            $status = 'Due today';
            $tone = 'warn';
        } else {
            $status = $days . ' days left';
            $tone = $days <= 14 ? 'warn' : 'ok';
        }

        return [
            'id' => $type . '-' . $date->format('Ymd') . '-' . md5($project . $title),
            'type' => $type,
            'title' => $title,
            'project' => $project,
            'date' => $date->toDateString(),
            'days' => $days,
            'status' => $status,
            'tone' => $tone,
            '_date' => $date->timestamp,
        ];
    }

    protected function applyDecision(
        ApprovalRequest $approval,
        string $decision,
        ?string $remarks,
        User $actor
    ): void {
        if ($approval->liquidation) {
            $approval->liquidation->update([
                'status' => $decision,
                'reviewed_by' => $actor->id,
                'reviewed_at' => now(),
                'remarks' => $remarks,
            ]);
        }

        if ($decision !== 'approved') {
            return;
        }

        if ($approval->type === 'budget_realignment') {
            $payload = $approval->payload ?? [];
            $fromId = (int) ($payload['from_lib_category_id'] ?? 0);
            $toId = (int) ($payload['to_lib_category_id'] ?? 0);
            $amount = (float) ($payload['amount'] ?? $approval->amount ?? 0);

            if (! $fromId || ! $toId || $amount <= 0) {
                throw ValidationException::withMessages([
                    'payload' => ['This realignment request is missing its source, destination, or amount.'],
                ]);
            }

            if ($fromId === $toId) {
                throw ValidationException::withMessages([
                    'payload' => ['The source and destination line items must be different.'],
                ]);
            }

            $from = LibCategory::query()
                ->where('project_id', $approval->project_id)
                ->lockForUpdate()
                ->find($fromId);
            $to = LibCategory::query()
                ->where('project_id', $approval->project_id)
                ->lockForUpdate()
                ->find($toId);

            if (! $from || ! $to) {
                throw ValidationException::withMessages([
                    'payload' => ['One of the selected line items no longer exists.'],
                ]);
            }

            // Within one source; older requests without one moved funder money.
            $source = ProjectFinancialService::source($payload['funding_source'] ?? null);
            $column = LibCategory::SOURCE_COLUMN[$source];

            // What is still free on the source line in that source: allocated
            // minus spent minus pending (not just the allocated column), so a
            // realignment never takes money already spent or committed.
            $balance = $this->financials->sourceBalance($approval->project, $from->id, $source);
            $available = round((float) ($balance['available'] ?? 0), 2);
            if ($available + 0.001 < $amount) {
                throw ValidationException::withMessages([
                    'payload' => [
                        'This realignment cannot be approved: ' . $from->line_item_name . ' has only ₱'
                        . number_format(max($available, 0), 2) . ' available (allocated minus spent and pending), less than the ₱'
                        . number_format($amount, 2) . ' requested. Return it so the Project Leader can lower the amount.',
                    ],
                ]);
            }

            // Saved through the model so allocated_amount stays the sum of both sources.
            $from->update([$column => round((float) $from->{$column} - $amount, 2)]);
            $to->update([$column => round((float) $to->{$column} + $amount, 2)]);
        }

        if ($approval->type === 'disbursement' && $approval->tranche) {
            // Releases go out in order: an earlier unreleased release blocks
            // this approval (the transaction rolls back). A return is allowed.
            if (! $approval->tranche->isReleased()) {
                ProjectTranche::requireNextToRelease($approval->tranche);
            }
            $approval->tranche->update([
                'status' => 'released',
                'released_at' => $approval->tranche->released_at ?? ManilaClock::todayString(),
            ]);
        }
    }

    /**
     * Line items grouped into PS and MOOE with subtotals and a grand total.
     *
     * @return array<string, mixed>
     */
    protected function lineItemGroups(Project $project): array
    {
        $rows = collect($this->financials->categoryRows($project));
        $total = fn (Collection $items) => [
            'allocated' => round((float) $items->sum('allocated'), 2),
            'spent' => round((float) $items->sum('spent'), 2),
            'remaining' => round((float) $items->sum('remaining'), 2),
            'utilization_pct' => $this->pct((float) $items->sum('spent'), (float) $items->sum('allocated')),
        ];

        $groups = collect(['PS', 'MOOE'])
            ->map(function (string $type) use ($rows, $total) {
                $items = $rows->where('type', $type)->values();

                return [
                    'type' => $type,
                    'label' => $type === 'PS' ? 'Personal Services (PS)' : 'Maintenance and Other Operating Expenses (MOOE)',
                    'items' => $items->map(fn (array $item) => $item + [
                        'over_budget' => $item['spent'] > $item['allocated'],
                    ])->all(),
                    'subtotal' => $total($items),
                ];
            })
            ->filter(fn (array $group) => count($group['items']) > 0)
            ->values()
            ->all();

        return [
            'groups' => $groups,
            'total' => $total($rows),
        ];
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    protected function trancheRows(Project $project): array
    {
        // Only the next unreleased release can be overdue (one rule, see overdueRelease).
        $overdueId = self::overdueRelease($project)?->id;

        return ProjectTranche::sortByPlannedDate($project->tranches)
            ->map(function (ProjectTranche $tranche) use ($project, $overdueId) {
                $released = $tranche->status === 'released';
                $overdue = ! $released && $overdueId !== null && $tranche->id === $overdueId;
                $liquidation = $project->liquidations
                    ->where('project_tranche_id', $tranche->id)
                    ->sortByDesc('id')
                    ->first();

                return [
                    'id' => $tranche->id,
                    'sequence' => $tranche->sequence,
                    // "Release 2" (its stored number); the stored name only adds a milestone.
                    'name' => $tranche->releaseLabel(),
                    'milestone' => $tranche->releaseMilestone(),
                    'planned_release_date' => $tranche->planned_release_date?->toDateString(),
                    'released_at' => $tranche->released_at?->toDateString(),
                    'amount' => round((float) $tranche->amount, 2),
                    'status' => $released ? 'Released' : ($overdue ? 'Overdue' : 'Scheduled'),
                    'liquidation_status' => $liquidation
                        ? ucfirst($liquidation->status)
                        : ($released ? 'Not submitted' : null),
                ];
            })
            ->values()
            ->all();
    }

    /**
     * Latest verified expenses; verified records are what "spent" counts.
     *
     * @return array<int, array<string, mixed>>
     */
    protected function recentExpenses(Project $project): array
    {
        return $project->expenses()
            ->with('libCategory')
            ->tap(fn ($query) => ProjectFinancialService::onlySpent($query))
            ->orderByDesc('expense_date')
            ->orderByDesc('id')
            ->limit(self::DETAIL_LIST_LIMIT)
            ->get()
            ->map(fn ($expense) => [
                'id' => $expense->id,
                'date' => $expense->expense_date?->toDateString(),
                'line_item' => $expense->libCategory?->line_item_name,
                'description' => $expense->description,
                'payee' => $expense->payee,
                'amount' => round((float) $expense->amount, 2),
                'reference_no' => $expense->reference_no,
            ])
            ->all();
    }

    /**
     * Latest audit entries about this project: the project record itself and
     * any record whose logged values carry its project_id.
     *
     * @return array<int, array<string, mixed>>
     */
    protected function projectActivity(Project $project): array
    {
        $entries = AuditTrail::query()
            ->where(function ($query) use ($project) {
                $query->where(function ($own) use ($project) {
                    $own->where('model_type', 'Project')->where('model_id', $project->id);
                })
                    ->orWhere('new_values->project_id', $project->id)
                    ->orWhere('old_values->project_id', $project->id);
            })
            ->orderByDesc('created_at')
            ->orderByDesc('id')
            ->limit(self::DETAIL_LIST_LIMIT)
            ->get();

        // Same wording as the Audit log page ("Release added", "Line item
        // edited"), never the stored class names.
        return collect((new AuditEntryPresenter())->present($entries))
            ->map(fn (array $row) => [
                'id' => $row['id'],
                'action' => $row['action']['code'],
                'action_label' => $row['action']['label'],
                'record_label' => $row['record']['label'] ?? null,
                'record_type' => $row['record']['type'] ?? null,
                'user' => $row['actor']['name'] ?? 'System',
                'reason' => $row['reason'],
                'created_at' => $row['created_at'],
            ])
            ->all();
    }

    protected function funderLabel(Project $project): string
    {
        if ($project->fundingAgency) {
            return $project->fundingAgency->acronym ?: $project->fundingAgency->name;
        }

        return 'Unassigned funder';
    }

    protected function pct(float $part, float $whole): float
    {
        return Percent::of($part, $whole);
    }
}
