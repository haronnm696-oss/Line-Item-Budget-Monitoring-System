<?php

namespace App\Services;

use App\Models\ApprovalRequest;
use App\Models\LibCategory;
use App\Models\Payroll;
use App\Models\PayrollBatch;
use App\Models\Project;
use App\Models\ProjectPersonnel;
use App\Models\User;
use App\Services\Concerns\RunsWorkflow;
use Carbon\Carbon;
use Illuminate\Support\Collection;
use Illuminate\Validation\ValidationException;

/**
 * Payroll computation (FR: automatic payroll computation). One PayrollBatch
 * per project and pay period (one or more consecutive months, e.g. October
 * to December 2025; periods of a project never overlap) groups the rows,
 * one per person. The Research Assistant prepares and computes the draft
 * here; there is no approval in the system. The batch is then routed
 * (OVCRED -> Budget -> Accounting -> Cashier) and paid by the Cashier's
 * check (DisbursementRoutingService), which records one verified expense
 * per PS line item for the gross pay.
 *
 * Rows are computed with PayrollCalculator from the project's personnel
 * (Special Orders): monthly honorarium x months the appointment is
 * effective within the period. Project honoraria have NO deductions and NO
 * allowances: the gross pay is what is paid. Rows can be edited only while
 * the batch is a draft (or returned, older data); each row change has its
 * own audit entry. A draft row still carrying an allowance or deductions
 * from before must be recomputed before the batch is routed.
 *
 * Older batches keep their stages: a verified batch stays spent as it was
 * recorded (ProjectFinancialService); submitted / approved ones were
 * converted to routing (RoutingConversionService).
 */
class PayrollService
{
    use RunsWorkflow;

    public const LABELS = [
        'draft' => 'Draft',
        'submitted' => 'Submitted',
        'endorsed' => 'Approved by Project Leader',
        'returned' => 'Returned',
        'verified' => 'Recorded',
        // Document routing (DisbursementRoutingService).
        'routing' => 'In routing',
        'paid' => 'Paid (check issued)',
        'cancelled' => 'Cancelled',
    ];

    /** Who prepares payroll (Finance/Admin only reads it). */
    private const ENCODERS = ['research-assistant'];

    /** Longest pay period a batch may cover. */
    public const MAX_MONTHS = 12;

    public const NOT_EFFECTIVE = 'appointment not effective';

    public const NEEDS_RECOMPUTE = 'Recompute this payroll before submitting: it was computed with deductions or allowances, which project honoraria do not have.';

    public const NEEDS_RECOMPUTE_SPECIAL_ORDER = 'Recompute this payroll before submitting: some amounts differ from the Special Order (the honorarium in the personnel record).';

    /** Largest gap between a row's gross pay and the Special Order amount still treated as equal. */
    private const GROSS_TOLERANCE = 0.005;

    public function __construct(private PayrollCalculator $calculator, private PersonnelService $personnel, private ProjectFinancialService $financials)
    {
    }

    /**
     * A batch may not charge any line item more than its available amount
     * (allocated - spent - pending, funder share: ProjectFinancialService).
     * $isPending: the batch is already counted in "pending" (submitted or
     * approved), so its own amount is added back.
     *
     * @return array<int, string> one message per line item over its balance
     */
    public function overBalance(PayrollBatch $batch, bool $isPending): array
    {
        $balances = collect($this->financials->balancing($batch->project)['line_items'])->keyBy('id');
        $labels = ProjectFinancialService::sourceLabels($batch->project);
        $messages = [];

        foreach ($batch->rows()->get()->groupBy('lib_category_id') as $lineItemId => $rows) {
            $line = $balances->get((int) $lineItemId);
            if (! $line) {
                continue;
            }
            $amount = round((float) $rows->sum('gross_pay'), 2);
            // Money in routing is held for its check: not available here either.
            $available = round((float) $line['sources'][ProjectFinancialService::PAYROLL_SOURCE]['available_for_new'] + ($isPending ? $amount : 0), 2);
            if ($amount > $available + 0.004) {
                $messages[] = sprintf(
                    'The %s payroll charges ₱%s to %s, more than the ₱%s available%s. Ask the Project Leader for a realignment, or take people out of this payroll.',
                    $batch->monthLabel(),
                    number_format($amount, 2),
                    $line['name'],
                    number_format(max(0, $available), 2),
                    $line['has_counterpart'] ? ' from the ' . $labels['funder'] . ' share' : ''
                );
            }
        }

        return $messages;
    }

    /**
     * Payroll is funder money: refused before any release and when it would
     * bring funder spending over the released total
     * (ProjectFinancialService::requireWithinReleased). $isPending: the
     * batch is already counted (submitted or approved). $extra: rows about
     * to be added.
     */
    private function requireReleasedFunds(PayrollBatch $batch, bool $isPending, float $extra = 0.0): void
    {
        $amount = round((float) $batch->rows()->sum('gross_pay'), 2);
        $this->financials->requireWithinReleased($batch->project, round($amount + $extra, 2), $isPending ? $amount : 0.0);
    }

    /** The project's batch whose period includes the month, if any. */
    public function batchFor(Project $project, int $year, int $month): ?PayrollBatch
    {
        // A cancelled batch only when no other batch covers the month.
        return $this->batches($project)
            ->sortBy(fn (PayrollBatch $batch) => $batch->workflow_status === PayrollBatch::CANCELLED ? 1 : 0)
            ->first(fn (PayrollBatch $batch) => $batch->coversMonth($year, $month));
    }

    /**
     * Batches of the project sharing a month with [$from, $to] (first days
     * of months), other than $exceptId.
     *
     * @return Collection<int, PayrollBatch>
     */
    public function overlapping(Project $project, Carbon $from, Carbon $to, ?int $exceptId = null): Collection
    {
        // A cancelled batch pays nothing, so it never blocks its months.
        return $this->batches($project)
            ->filter(fn (PayrollBatch $batch) => (int) $batch->id !== (int) $exceptId && $batch->workflow_status !== PayrollBatch::CANCELLED && $batch->overlaps($from, $to))
            ->values();
    }

    /** "October to December 2025 overlaps the November 2025 payroll of this project. …", or null. */
    public function overlapMessage(Project $project, Carbon $from, Carbon $to, ?int $exceptId = null): ?string
    {
        $others = $this->overlapping($project, $from, $to, $exceptId);
        if ($others->isEmpty()) {
            return null;
        }

        return sprintf(
            '%s overlaps the %s payroll of this project. Each month is paid in one payroll only: choose months that no other payroll covers.',
            PayrollBatch::periodLabel($from, $to),
            $others->map(fn (PayrollBatch $batch) => $batch->monthLabel())->join(', ', ' and ')
        );
    }

    // ---------------------------------------------------------------- rows

    /**
     * Create the period's batch (if needed) and one computed row per person
     * of the project's personnel (Special Order) effective in the period
     * with an honorarium above zero, who has no row yet. Refused when the
     * period overlaps another batch of the project. The row is charged to
     * the person's PS line item ($lineItem when none).
     *
     * @return Collection<int, Payroll> the rows created
     */
    public function createPeriod(Project $project, Carbon $from, Carbon $to, LibCategory $lineItem, User $actor): Collection
    {
        $this->requireRole($project, $actor, self::ENCODERS, 'Only a Research Assistant of this project can prepare payroll.');
        app(LibApprovalService::class)->requireApproved($project, 'Payroll');
        app(ProjectLifecycleService::class)->requireOpenForSpending($project);
        // Payroll is funder money: nothing before the first release.
        $this->financials->requireReleased($project);
        [$from, $to] = $this->requirePeriod($from, $to);
        $label = PayrollBatch::periodLabel($from, $to);

        $existingBatch = $this->batches($project)->first(fn (PayrollBatch $batch) => $batch->workflow_status !== PayrollBatch::CANCELLED && $batch->periodStart()->eq($from) && $batch->periodEnd()->eq($to));
        if ($overlap = $this->overlapMessage($project, $from, $to, $existingBatch?->id)) {
            throw ValidationException::withMessages(['period' => [$overlap]]);
        }
        if ($existingBatch) {
            $this->requireMaker($existingBatch, $actor);
            $this->requireState($existingBatch, PayrollBatch::EDITABLE, 'changed');
        }

        $payees = $this->payees($project, $from, $to);
        if ($payees->isEmpty()) {
            throw ValidationException::withMessages([
                'month' => ['No personnel with an appointment effective in ' . $label . ' and a monthly honorarium. The Program Leader adds personnel on the project page.'],
            ]);
        }

        $existing = $existingBatch ? $existingBatch->rows()->pluck('personnel_id')->map(fn ($id) => (int) $id)->all() : [];
        $toCreate = $payees->reject(fn (array $payee) => in_array($payee['user_id'], $existing, true))->values();
        if ($toCreate->isEmpty()) {
            throw ValidationException::withMessages([
                'month' => ['Payroll for ' . $label . ' already exists for all personnel.'],
            ]);
        }

        $created = AuditLogger::transaction(function () use ($toCreate, $project, $from, $to, $lineItem, $actor) {
            $oneMonth = $from->eq($to);
            $batch = PayrollBatch::query()->firstOrCreate(
                ['project_id' => $project->id, 'pay_year' => $from->year, 'pay_month' => $from->month],
                [
                    'period_end_year' => $oneMonth ? null : $to->year,
                    'period_end_month' => $oneMonth ? null : $to->month,
                    'prepared_by' => $actor->id,
                    'workflow_status' => 'draft',
                ]
            );
            $batch = $this->lockRecord($batch);
            if ($batch->workflow_status === PayrollBatch::CANCELLED) {
                $batch = $this->reopenCancelled($batch, $from, $to, $actor);
            }
            $this->requireState($batch, PayrollBatch::EDITABLE, 'changed');
            // The batch (draft, not counted yet) with the new rows must fit what has been released.
            $this->requireReleasedFunds($batch, false, round((float) $toCreate->sum(fn (array $payee) => (float) $payee['result']['gross']), 2));

            return $toCreate->map(function (array $payee) use ($batch, $project, $from, $lineItem, $actor) {
                $result = $payee['result'];
                $payroll = Payroll::create([
                    'project_id' => $project->id,
                    'payroll_batch_id' => $batch->id,
                    'lib_category_id' => $payee['record']->lib_category_id ?: $lineItem->id,
                    'personnel_id' => $payee['user_id'],
                    'computed_by' => $actor->id,
                    'pay_month' => $from->month,
                    'pay_year' => $from->year,
                    'basic_rate' => $result['basic'],
                    'months' => $result['months'],
                    'computation' => $result['segments'],
                    'allowance' => 0,
                    'gross_pay' => $result['gross'],
                    'total_deductions' => 0,
                    'net_pay' => $result['net'],
                    'workflow_status' => $batch->workflow_status,
                    'status' => Payroll::STATUS_FOR_WORKFLOW[$batch->workflow_status],
                ]);
                AuditLogger::write('created', $payroll, [], $this->money($payroll), $actor);

                return $payroll->fresh();
            });
        });

        // A new payroll (not people added to one): the Project Leader is told.
        $batch = $existingBatch ? null : PayrollBatch::find($created->first()?->payroll_batch_id);
        if ($batch) {
            $this->notifyCreated($batch, $actor);
        }

        return $created;
    }

    /** The Project Leader sees what the Research Assistant adds (link to the payroll itself). */
    private function notifyCreated(PayrollBatch $batch, User $actor): void
    {
        $batch->loadMissing('project');
        $gross = round((float) $batch->rows()->sum('gross_pay'), 2);
        $people = $batch->rows()->count();

        $this->notifyUsers($this->projectMembers((int) $batch->project_id, 'project-leader'), new \App\Notifications\WorkflowNotification([
            'kind' => 'payroll',
            'event' => 'created',
            'title' => 'Payroll added',
            'message' => "{$actor->name} prepared payroll {$batch->reference()} for {$batch->monthLabel()}: {$people} " . ($people === 1 ? 'person' : 'people') . ', ₱' . number_format($gross, 2) . '.',
            'payroll_batch_id' => $batch->id,
            'project_id' => $batch->project_id,
            'project' => $batch->project?->title,
            'actor' => $actor->name,
            'reason' => null,
            'link' => \App\Support\RecordLinks::record($batch),
        ]), $actor);
    }

    /** Only the Research Assistant who prepared a batch changes it (every one of them sees it). */
    private function requireMaker(PayrollBatch $batch, User $actor): void
    {
        if (! $batch->madeBy($actor)) {
            abort(403, 'Only the Research Assistant who prepared this payroll can change it.');
        }
    }

    /**
     * A cancelled batch starting in the same month (one batch per project
     * and first month) is used again for the new period: back to draft with
     * the new last month, its old rows taken out (one "deleted" audit entry
     * each; they never paid anything) and one "reopened" entry. Its routing
     * steps stay as history. Runs inside createPeriod()'s transaction.
     */
    private function reopenCancelled(PayrollBatch $batch, Carbon $from, Carbon $to, User $actor): PayrollBatch
    {
        foreach ($batch->rows()->get() as $row) {
            $old = $this->money($row);
            $row->deductions()->delete();
            $row->delete();
            AuditLogger::write('deleted', $row, $old, [], $actor);
        }

        $oneMonth = $from->eq($to);
        $old = $batch->only(['workflow_status', 'period_end_year', 'period_end_month', 'prepared_by']);
        $batch->update([
            'workflow_status' => 'draft',
            'period_end_year' => $oneMonth ? null : $to->year,
            'period_end_month' => $oneMonth ? null : $to->month,
            'prepared_by' => $actor->id,
            'current_office' => null,
            'return_reason' => null,
        ]);
        AuditLogger::write('reopened', $batch, $old, $batch->fresh()->only(array_keys($old)), $actor, 'A new payroll for ' . PayrollBatch::periodLabel($from, $to) . ' uses the cancelled batch of the same first month.');

        return $batch->fresh();
    }

    /**
     * Recompute every row of the batch covering the month from the current
     * personnel records (batch draft or returned only): honorarium x
     * effective months, no allowance, no deductions. A person no longer
     * effective in the period, or with an honorarium of 0.00, is taken out
     * of the batch (one "deleted" audit entry each), never a 0.00 row.
     * Submitted and verified batches are refused, so they never change.
     *
     * @return array{rows: Collection<int, Payroll>, removed: array<int, string>, batch: PayrollBatch}
     */
    public function computeMonth(Project $project, int $year, int $month, User $actor): array
    {
        $this->requireRole($project, $actor, self::ENCODERS, 'Only a Research Assistant of this project can compute payroll.');
        app(LibApprovalService::class)->requireApproved($project, 'Payroll');
        app(ProjectLifecycleService::class)->requireOpenForSpending($project);

        $batch = $this->batchFor($project, $year, $month);
        if (! $batch || ! $batch->rows()->exists()) {
            throw ValidationException::withMessages([
                'month' => ['There is no payroll for ' . self::monthLabel($year, $month) . ' to compute.'],
            ]);
        }
        $this->requireMaker($batch, $actor);
        $this->requireState($batch, PayrollBatch::EDITABLE, 'computed');

        $payees = $this->payees($project, $batch->periodStart(), $batch->periodEnd());

        return AuditLogger::transaction(function () use ($batch, $payees, $actor) {
            $this->requireState($this->lockRecord($batch), PayrollBatch::EDITABLE, 'computed');

            $rows = collect();
            $removed = [];
            foreach ($batch->rows()->with('personnel')->orderBy('id')->get() as $row) {
                $locked = $this->lockRecord($row);
                $payee = $payees->get((int) $locked->personnel_id);

                if (! $payee) {
                    $old = $this->money($locked);
                    $locked->deductions()->delete();
                    $locked->delete();
                    AuditLogger::write('deleted', $locked, $old, [], $actor);
                    $removed[] = $row->personnel?->name ?? ('User #' . $locked->personnel_id);
                    continue;
                }

                $rows->push($this->recompute($locked, $payee['result']['segments'], [], 'computed', $actor));
            }

            return ['rows' => $rows, 'removed' => $removed, 'batch' => $batch];
        });
    }

    /**
     * Edit one row (batch draft or returned): its PS line item only. The
     * honorarium always comes from the Special Order (personnel record);
     * to change it, the Program Leader corrects the record and the batch is
     * recomputed. Any allowance or deduction left from before is cleared.
     */
    public function update(Payroll $payroll, array $data, User $actor): Payroll
    {
        $this->requireRole($payroll->project, $actor, self::ENCODERS, 'Only a Research Assistant of this project can edit payroll.');
        $this->requireMaker($payroll->batch, $actor);
        $this->requireState($payroll->batch, PayrollBatch::EDITABLE, 'edited');

        return AuditLogger::transaction(function () use ($payroll, $data, $actor) {
            $this->requireState($this->lockRecord($payroll->batch), PayrollBatch::EDITABLE, 'edited');
            $locked = $this->lockRecord($payroll);

            return $this->recompute($locked, $locked->segments(), array_intersect_key($data, array_flip(['lib_category_id'])), 'updated', $actor);
        });
    }

    // ---------------------------------------------------------------- older escalations

    /**
     * True when an approval request is a payroll batch step that was
     * escalated to the Program Leader (older approvals). There are no new
     * ones: routing replaced the approvals, and the conversion closed the
     * pending ones (RoutingConversionService). The Program Leader can no
     * longer decide them (ProgramDashboardService::decide answers 409).
     */
    public static function isEscalation(ApprovalRequest $approval): bool
    {
        return $approval->type === 'payroll' && ! empty(($approval->payload ?? [])['payroll_batch_id']);
    }

    /** What the batch is waiting for, or null (routing: the office it is at). */
    public function waitingText(PayrollBatch $batch): ?string
    {
        if ($batch->workflow_status !== PayrollBatch::ROUTING) {
            return null;
        }

        return $batch->current_office
            ? 'In routing: at ' . \App\Models\RoutingStep::officeLabel($batch->current_office)
            : 'In routing: record the office that has it';
    }

    // ---------------------------------------------------------------- helpers

    public static function monthLabel(int $year, int $month): string
    {
        return Carbon::create($year, $month, 1)->format('F Y');
    }

    /**
     * People paid for the period: effective in at least one of its months
     * with an honorarium above zero, active and assigned. Keyed by user id.
     *
     * @return Collection<int, array{user_id: int, name: string, record: ProjectPersonnel, result: array}>
     */
    public function payees(Project $project, Carbon $from, Carbon $to): Collection
    {
        return $this->personnel->recordsByPerson($project)
            ->map(function (Collection $records, int $userId) use ($from, $to) {
                $result = $this->calculator->forPeriod($records, $from, $to);
                $latest = $records->sortByDesc(fn (ProjectPersonnel $r) => [$r->effective_from?->timestamp ?? 0, $r->id])
                    ->first(fn (ProjectPersonnel $r) => $this->effectiveMonths($r, $from, $to) > 0);

                return $result['gross'] > 0 && $latest
                    ? ['user_id' => $userId, 'name' => $latest->user->name, 'record' => $latest, 'result' => $result]
                    : null;
            })
            ->filter()
            ->sortBy('name');
    }

    /**
     * Personnel of the project NOT paid in the period, by name: their
     * appointment is not effective in any month of it ("not_effective"), or
     * their honorarium is 0.00 there ("zero"). They never get a 0.00 row.
     * People without a personnel record are not listed (Job Order and
     * professional services go through expenses).
     *
     * @return array<int, array{user_id: int, name: string, reason: string, reason_text: string}>
     */
    public function notIncluded(Project $project, Carbon $from, Carbon $to): array
    {
        return $this->personnel->recordsByPerson($project)
            ->map(function (Collection $records, int $userId) use ($from, $to) {
                $effective = $records->contains(fn (ProjectPersonnel $r) => $this->effectiveMonths($r, $from, $to) > 0);
                if ($effective && $this->calculator->forPeriod($records, $from, $to)['gross'] > 0) {
                    return null;
                }

                return [
                    'user_id' => $userId,
                    'name' => $records->first()->user->name,
                    'reason' => $effective ? 'zero' : 'not_effective',
                    'reason_text' => $effective ? 'honorarium 0.00' : self::NOT_EFFECTIVE,
                ];
            })
            ->filter()
            ->sortBy('name')
            ->values()
            ->all();
    }

    /**
     * True when a draft / returned batch must be recomputed before it is
     * submitted (see recomputeReason()). Submitted, approved and verified
     * batches are never flagged: they stay as recorded.
     */
    public function needsRecompute(PayrollBatch $batch): bool
    {
        return $this->recomputeReason($batch) !== null;
    }

    /**
     * Why a draft / returned batch must be recomputed, or null: a row still
     * carries an allowance or deductions (NEEDS_RECOMPUTE), or a row's gross
     * pay differs from what the Special Orders give for the period
     * (payees(), same calculator; a person no longer paid counts as 0.00).
     */
    public function recomputeReason(PayrollBatch $batch): ?string
    {
        if (! $batch->isEditable()) {
            return null;
        }
        $rows = $batch->rows()->get();
        if ($rows->contains(fn (Payroll $row) => (float) $row->allowance > 0 || (float) $row->total_deductions > 0)) {
            return self::NEEDS_RECOMPUTE;
        }
        if ($rows->isEmpty()) {
            return null;
        }

        $payees = $this->payees($batch->project, $batch->periodStart(), $batch->periodEnd());
        $differs = $rows->contains(function (Payroll $row) use ($payees) {
            $expected = (float) ($payees->get((int) $row->personnel_id)['result']['gross'] ?? 0);

            return abs(round((float) $row->gross_pay, 2) - $expected) > self::GROSS_TOLERANCE;
        });

        return $differs ? self::NEEDS_RECOMPUTE_SPECIAL_ORDER : null;
    }

    /**
     * $from / $to as first days of months, $to not before $from, at most
     * MAX_MONTHS months.
     *
     * @return array{0: Carbon, 1: Carbon}
     */
    private function requirePeriod(Carbon $from, Carbon $to): array
    {
        $from = $from->copy()->startOfMonth()->startOfDay();
        $to = $to->copy()->startOfMonth()->startOfDay();
        if ($to->lt($from)) {
            throw ValidationException::withMessages(['to' => ['The last month cannot be before the first month.']]);
        }
        if (PayrollBatch::monthsBetween($from, $to) > self::MAX_MONTHS) {
            throw ValidationException::withMessages(['to' => ['A payroll covers at most ' . self::MAX_MONTHS . ' consecutive months.']]);
        }

        return [$from, $to];
    }

    private function effectiveMonths(ProjectPersonnel $record, Carbon $from, Carbon $to): int
    {
        $count = 0;
        for ($month = $from->copy(); $month->lte($to); $month->addMonthNoOverflow()) {
            $count += $record->coversMonth($month->year, $month->month) ? 1 : 0;
        }

        return $count;
    }

    /** @return Collection<int, PayrollBatch> */
    private function batches(Project $project): Collection
    {
        return PayrollBatch::query()->where('project_id', $project->id)->orderBy('pay_year')->orderBy('pay_month')->get();
    }

    protected function stageLabels(): array
    {
        return self::LABELS;
    }

    protected function noun(): string
    {
        return 'payroll';
    }

    /**
     * Recompute one locked row from its segments with one audit entry
     * (old / new money fields): no allowance, no deductions, net = gross.
     */
    private function recompute(Payroll $locked, array $segments, array $extra, string $auditAction, User $actor): Payroll
    {
        $result = $this->calculator->fromSegments($segments);
        $old = $this->money($locked);

        $locked->update(array_merge($extra, [
            // Whoever last computed or edited the row is one of its makers.
            'computed_by' => $actor->id,
            'basic_rate' => $result['basic'],
            'months' => $result['months'],
            'computation' => $result['segments'],
            'allowance' => 0,
            'gross_pay' => $result['gross'],
            'total_deductions' => 0,
            'net_pay' => $result['net'],
        ]));
        $locked->deductions()->delete();

        AuditLogger::write($auditAction, $locked, $old, $this->money($locked->fresh()), $actor);

        return $locked->fresh();
    }

    private function money(Payroll $payroll): array
    {
        return [
            'project_id' => $payroll->project_id,
            'personnel_id' => $payroll->personnel_id,
            'pay_month' => $payroll->pay_month,
            'pay_year' => $payroll->pay_year,
            'lib_category_id' => $payroll->lib_category_id,
            'basic_rate' => (float) $payroll->basic_rate,
            'months' => $payroll->monthsPaid(),
            'allowance' => (float) $payroll->allowance,
            'gross_pay' => (float) $payroll->gross_pay,
            'total_deductions' => (float) $payroll->total_deductions,
            'net_pay' => (float) $payroll->net_pay,
        ];
    }
}
