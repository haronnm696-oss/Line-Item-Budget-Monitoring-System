<?php

namespace App\Services;

use App\Models\ApprovalRequest;
use App\Models\LibCategory;
use App\Models\Payroll;
use App\Models\PayrollBatch;
use App\Models\Project;
use App\Models\ProjectPersonnel;
use App\Models\User;
use App\Notifications\WorkflowNotification;
use App\Services\Concerns\RunsWorkflow;
use App\Support\WaitingNotifications;
use Carbon\Carbon;
use Illuminate\Support\Collection;
use Illuminate\Validation\ValidationException;

/**
 * Payroll computation and approval (FR: automatic payroll computation). One
 * PayrollBatch per project and pay period (one or more consecutive months,
 * e.g. October to December 2025; periods of a project never overlap) groups
 * the rows, one per person:
 *
 *   draft --submit--> submitted --endorse--> endorsed --verify--> verified
 *   draft/returned <------ return (Project Leader) / reject (Finance/Admin)
 *
 * The hand-offs act on the whole batch: one audit entry and one
 * notification per recipient per hand-off.
 *
 * Self-pay: nobody approves or verifies a batch that includes their own
 * pay. A project has one Project Leader, so the approve step goes to the
 * Program Leader when the batch pays the Project Leader, or when no
 * Project Leader may approve it (they prepared it); never to "another
 * Project Leader". If no Finance/Admin
 * without pay in it (and not its maker or approver) may verify, the verify
 * step goes to the Program Leader. Both are pending "payroll" approval
 * requests on the Program Leader Approvals page (decideEscalation()).
 *
 * Rows are computed with PayrollCalculator from the project's personnel
 * (Special Orders): monthly honorarium x months the appointment is
 * effective within the period. Project honoraria have NO deductions and NO
 * allowances: net = gross. Rows can be edited only while the batch is draft
 * or returned; each row change has its own audit entry. A draft / returned
 * row still carrying an allowance or deductions from before must be
 * recomputed before the batch is submitted; verified batches stay as
 * recorded.
 * The rows' workflow columns follow the batch. A verified batch is spent
 * (ProjectFinancialService), charged to each row's PS line item from the
 * funder's share; submitted / approved batches are pending. A batch may not
 * charge a line item more than its available amount (checked on submit and
 * again when it is verified).
 */
class PayrollService
{
    use RunsWorkflow;

    public const LABELS = [
        'draft' => 'Draft',
        'submitted' => 'Submitted',
        'endorsed' => 'Approved by Project Leader',
        'returned' => 'Returned',
        'verified' => 'Verified',
        // Document routing (DisbursementRoutingService).
        'routing' => 'In routing',
        'paid' => 'Paid (check issued)',
        'cancelled' => 'Cancelled',
    ];

    private const ENCODERS = ['research-assistant', 'finance-admin'];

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

    private function requireWithinBalance(PayrollBatch $batch, bool $isPending): void
    {
        if ($messages = $this->overBalance($batch, $isPending)) {
            throw ValidationException::withMessages(['amount' => $messages]);
        }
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
        $this->requireRole($project, $actor, self::ENCODERS, 'Only a Research Assistant or Finance/Admin staff of this project can prepare payroll.');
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

        return AuditLogger::transaction(function () use ($toCreate, $project, $from, $to, $lineItem, $actor) {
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
        $this->requireRole($project, $actor, self::ENCODERS, 'Only a Research Assistant or Finance/Admin staff of this project can compute payroll.');
        app(LibApprovalService::class)->requireApproved($project, 'Payroll');
        app(ProjectLifecycleService::class)->requireOpenForSpending($project);

        $batch = $this->batchFor($project, $year, $month);
        if (! $batch || ! $batch->rows()->exists()) {
            throw ValidationException::withMessages([
                'month' => ['There is no payroll for ' . self::monthLabel($year, $month) . ' to compute.'],
            ]);
        }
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
        $this->requireRole($payroll->project, $actor, self::ENCODERS, 'Only a Research Assistant or Finance/Admin staff of this project can edit payroll.');
        $this->requireState($payroll->batch, PayrollBatch::EDITABLE, 'edited');

        return AuditLogger::transaction(function () use ($payroll, $data, $actor) {
            $this->requireState($this->lockRecord($payroll->batch), PayrollBatch::EDITABLE, 'edited');
            $locked = $this->lockRecord($payroll);

            return $this->recompute($locked, $locked->segments(), array_intersect_key($data, array_flip(['lib_category_id'])), 'updated', $actor);
        });
    }

    // ---------------------------------------------------------------- batch hand-offs

    /**
     * Submit the month. When the batch pays the Project Leader, or no
     * Project Leader may approve it (see leaderStepEscalation()), the
     * approve step goes to the Program Leader as a pending "payroll"
     * approval request.
     */
    public function submit(PayrollBatch $batch, User $actor): PayrollBatch
    {
        $this->requireRole($batch->project, $actor, self::ENCODERS, 'Only a Research Assistant or Finance/Admin staff of this project can submit payroll.');
        $this->requireState($batch, PayrollBatch::EDITABLE, 'submitted');
        app(ProjectLifecycleService::class)->requireOpenForSpending($batch->project);
        if (! $batch->rows()->exists()) {
            throw ValidationException::withMessages(['rows' => ['There is no payroll in this batch to submit.']]);
        }
        if ($why = $this->recomputeReason($batch)) {
            throw ValidationException::withMessages(['rows' => [$why]]);
        }
        // Release, then the release cap, then each line item's balance.
        $this->requireReleasedFunds($batch, false);
        $this->requireWithinBalance($batch, false);
        // Same rule as the Payroll page: the signed payroll file goes with the batch.
        if (! $batch->documents()->where('document_type', 'payroll_file')->exists()) {
            throw ValidationException::withMessages(['documents' => ['Upload the payroll file before submitting.']]);
        }

        $paidLeaders = $this->paidLeaders($batch);
        $why = $this->leaderStepEscalation($batch);
        $escalate = $why !== null;

        $batch = AuditLogger::transaction(function () use ($batch, $actor, $why) {
            $approval = $why !== null ? $this->escalate($batch, 'approve', $actor, $why) : null;

            return $this->move($batch, 'submitted', $actor, 'submitted', PayrollBatch::EDITABLE, [
                'submitted_at' => now(),
                'submitted_by' => $actor->id,
                'return_reason' => null,
                'pl_reviewed_by' => null,
                'pl_reviewed_at' => null,
                'approval_request_id' => $approval?->id,
            ]);
        });

        if ($escalate) {
            $this->notifyEscalatedApproval($batch, $actor, $paidLeaders);
        } else {
            $this->notify($this->projectMembers($batch->project_id, 'project-leader'), $batch, 'submitted', $actor);
        }

        return $batch;
    }

    /**
     * Why the Project Leader step goes to the Program Leader, or null when
     * the project's Project Leader approves. Escalates when the batch pays
     * a Project Leader of the project (also in older data with a second
     * one), or when no Project Leader may approve it (they prepared it, or
     * the project has none). Never "another Project Leader".
     */
    private function leaderStepEscalation(PayrollBatch $batch): ?string
    {
        $paidLeaders = $this->paidLeaders($batch);
        if ($paidLeaders->isNotEmpty()) {
            return sprintf(
                'The %s payroll includes pay for the Project Leader (%s), so the Program Leader approves it.',
                $batch->monthLabel(),
                $paidLeaders->pluck('name')->join(', ')
            );
        }

        if ($this->eligibleLeaders($batch)->isNotEmpty()) {
            return null;
        }

        $makers = $this->projectMembers($batch->project_id, 'project-leader')
            ->filter(fn (User $user) => in_array((int) $user->id, $batch->makerIds(), true));

        return $makers->isNotEmpty()
            ? sprintf('The %s payroll was prepared by the Project Leader (%s), so the Program Leader approves it.', $batch->monthLabel(), $makers->pluck('name')->join(', '))
            : sprintf('No Project Leader of this project can approve the %s payroll, so the Program Leader approves it.', $batch->monthLabel());
    }

    private function notifyEscalatedApproval(PayrollBatch $batch, User $actor, Collection $paidLeaders): void
    {
        $why = $paidLeaders->isNotEmpty() ? 'It includes pay for the Project Leader' : 'No Project Leader can approve it (they prepared it, or the project has none)';
        $this->notify($this->programLeaders(), $batch, 'submitted', $actor, null, [
            'message' => "{$actor->name} submitted the {$batch->monthLabel()} payroll. {$why}, so it comes to you for approval.",
            'link' => '/program-approvals?project=' . $batch->project_id,
            'email' => true,
        ]);
        $this->notify($paidLeaders, $batch, 'escalated', $actor, null, [
            'title' => 'Payroll sent to the Program Leader',
            'message' => "The {$batch->monthLabel()} payroll includes your pay. Waiting for Program Leader (includes your pay).",
        ]);
    }

    /**
     * A submitted batch still waiting for the Project Leader although the
     * leader step belongs to the Program Leader (older data, or the roles
     * changed after it was submitted): escalate it now. One audit entry
     * ("rerouted"). Returns false when it does not apply.
     */
    public function rerouteLeaderStep(PayrollBatch $batch, User $actor): bool
    {
        if ($batch->workflow_status !== 'submitted' || $batch->pendingEscalation() !== null) {
            return false;
        }
        $why = $this->leaderStepEscalation($batch);
        if ($why === null) {
            return false;
        }

        AuditLogger::transaction(function () use ($batch, $actor, $why) {
            // The request is the submitter's, so the Program Leader who
            // triggered the reroute can still decide it (maker-checker).
            $approval = $this->escalate($batch, 'approve', User::find($batch->submitted_by) ?? $actor, $why);
            $old = $batch->only(['approval_request_id']);
            $batch->update(['approval_request_id' => $approval->id]);
            AuditLogger::write('rerouted', $batch, $old, ['approval_request_id' => $approval->id], $actor, $why);
        });
        $this->notifyEscalatedApproval($batch->fresh(), $actor, $this->paidLeaders($batch));

        return true;
    }

    public function endorse(PayrollBatch $batch, User $actor): PayrollBatch
    {
        $this->checkLeader($batch, $actor, 'approve');
        $this->requireState($batch, ['submitted'], 'approved');
        $this->requireBeforeTermination($batch);

        $batch = AuditLogger::transaction(function () use ($batch, $actor) {
            // Checked again under the project lock: a race may not pass the released total.
            $this->requireReleasedFunds($batch, true);
            $moved = $this->move($batch, 'endorsed', $actor, 'endorsed', ['submitted'], [
                'pl_reviewed_by' => $actor->id,
                'pl_reviewed_at' => now(),
            ]);

            return $this->escalateVerifyIfNeeded($moved, $actor);
        });

        WaitingNotifications::leaderStepDone('payroll', (int) $batch->id, (int) $batch->project_id, $actor);
        $this->notifyVerifiers($batch, $actor);

        return $batch;
    }

    public function returnToPreparer(PayrollBatch $batch, string $reason, User $actor): PayrollBatch
    {
        $this->checkLeader($batch, $actor, 'return');
        $this->requireState($batch, ['submitted'], 'returned');
        $reason = $this->requireReason($reason, 'A reason is required to return a payroll.');

        $batch = $this->move($batch, 'returned', $actor, 'returned', ['submitted'], [
            'return_reason' => $reason,
            'pl_reviewed_by' => $actor->id,
            'pl_reviewed_at' => now(),
        ], $reason);

        WaitingNotifications::leaderStepDone('payroll', (int) $batch->id, (int) $batch->project_id, $actor);
        $this->notify($this->activeUser($batch->submitted_by), $batch, 'returned', $actor, $reason);

        return $batch;
    }

    public function verify(PayrollBatch $batch, User $actor): PayrollBatch
    {
        $this->checkVerifier($batch, $actor, 'verify');
        $this->requireState($batch, ['endorsed'], 'verified');
        $this->requireBeforeTermination($batch);
        $batch = AuditLogger::transaction(function () use ($batch, $actor) {
            // Verifying makes it spent: it must still fit what has been
            // released (under the project lock) and its line items.
            $this->requireReleasedFunds($batch, true);
            $this->requireWithinBalance($batch, true);

            return $this->move($batch, 'verified', $actor, 'verified', ['endorsed'], [
                'verified_by' => $actor->id,
                'verified_at' => now(),
            ]);
        });

        $this->notify($this->activeUser($batch->submitted_by), $batch, 'verified', $actor);

        return $batch;
    }

    public function reject(PayrollBatch $batch, string $reason, User $actor): PayrollBatch
    {
        $this->checkVerifier($batch, $actor, 'reject');
        $this->requireState($batch, ['endorsed'], 'rejected');
        $reason = $this->requireReason($reason, 'A reason is required to reject a payroll.');

        // Rejected by Finance/Admin = sent back as returned.
        $batch = $this->move($batch, 'returned', $actor, 'rejected', ['endorsed'], [
            'return_reason' => $reason,
        ], $reason);

        $this->notify($this->activeUser($batch->submitted_by), $batch, 'rejected', $actor, $reason);

        return $batch;
    }

    // ---------------------------------------------------------------- Program Leader escalation

    /** True when an approval request is a payroll batch step escalated to the Program Leader. */
    public static function isEscalation(ApprovalRequest $approval): bool
    {
        return $approval->type === 'payroll' && ! empty(($approval->payload ?? [])['payroll_batch_id']);
    }

    /**
     * The Program Leader's decision on an escalated step (called inside
     * ProgramDashboardService::decide()'s transaction). One audit entry, on
     * the batch:
     *   approve step: approved -> endorsed, rejected -> returned
     *   verify step:  approved -> verified, rejected -> returned
     */
    public function decideEscalation(ApprovalRequest $approval, string $decision, ?string $remarks, User $actor): PayrollBatch
    {
        $payload = $approval->payload ?? [];
        $batch = PayrollBatch::query()->whereKey($payload['payroll_batch_id'] ?? 0)->lockForUpdate()->first();
        $step = $payload['step'] ?? 'approve';
        $expected = $step === 'verify' ? 'endorsed' : 'submitted';

        if (! $batch || (int) $batch->approval_request_id !== (int) $approval->id || $batch->workflow_status !== $expected) {
            abort(409, 'This payroll is no longer waiting for this decision.');
        }
        $this->requireNotMaker($batch, $actor, 'You cannot approve or verify a payroll you prepared.');
        if (in_array((int) $actor->id, $batch->paidUserIds(), true)) {
            abort(403, 'You cannot decide on a payroll that includes your pay.');
        }

        if ($decision === 'approved') {
            $this->requireBeforeTermination($batch);
        }

        if ($step === 'approve') {
            if ($decision === 'approved') {
                $this->requireReleasedFunds($batch, true);
                $moved = $this->move($batch, 'endorsed', $actor, 'approved', ['submitted'], [
                    'pl_reviewed_by' => $actor->id,
                    'pl_reviewed_at' => now(),
                ], $remarks);

                return $this->escalateVerifyIfNeeded($moved, $actor);
            }

            return $this->move($batch, 'returned', $actor, 'returned', ['submitted'], [
                'return_reason' => $remarks,
                'pl_reviewed_by' => $actor->id,
                'pl_reviewed_at' => now(),
            ], $remarks);
        }

        $this->requireNotSame($batch->pl_reviewed_by, $actor, 'You approved this payroll; another person must verify it.');
        if ($decision === 'approved') {
            $this->requireReleasedFunds($batch, true);
            $this->requireWithinBalance($batch, true);
        }

        return $decision === 'approved'
            ? $this->move($batch, 'verified', $actor, 'verified', ['endorsed'], ['verified_by' => $actor->id, 'verified_at' => now()], $remarks)
            : $this->move($batch, 'returned', $actor, 'rejected', ['endorsed'], ['return_reason' => $remarks], $remarks);
    }

    /** Notifications for an escalated decision, after it is committed. */
    public function notifyEscalationDecision(ApprovalRequest $approval, PayrollBatch $batch, User $actor): void
    {
        $step = ($approval->payload ?? [])['step'] ?? 'approve';
        $batch = $batch->fresh();

        if ($approval->status === 'approved' && $step === 'approve') {
            $this->notifyVerifiers($batch, $actor);
        } elseif ($approval->status === 'approved') {
            // The Program Leader's decision: also emailed to the submitter.
            $this->notify($this->activeUser($batch->submitted_by), $batch, 'verified', $actor, null, ['email' => true]);
        } else {
            $this->notify($this->activeUser($batch->submitted_by), $batch, $step === 'verify' ? 'rejected' : 'returned', $actor, $approval->review_notes, ['email' => true]);
        }
    }

    /**
     * What the batch is waiting for, worded for the viewer (null when it is
     * not waiting for anyone).
     */
    public function waitingText(PayrollBatch $batch, ?User $viewer = null): ?string
    {
        $paid = $viewer && in_array((int) $viewer->id, $batch->paidUserIds(), true);
        $escalated = $batch->pendingEscalation() !== null;

        if ($batch->workflow_status === 'submitted') {
            if ($escalated) {
                return $paid ? 'Waiting for Program Leader (includes your pay)' : "Waiting for Program Leader (includes the Project Leader's pay)";
            }

            return 'Waiting for the Project Leader';
        }

        if ($batch->workflow_status === 'endorsed') {
            if ($escalated) {
                return 'Waiting for the Program Leader to verify (no other Finance/Admin can)';
            }
            if ($this->isVerificationBlocked($batch)) {
                return 'Waiting for verification. ' . self::NO_VERIFIER;
            }
            if ($paid && $viewer && $batch->project && $viewer->hasRoleOn($batch->project, 'finance-admin')) {
                return 'Waiting for another Finance/Admin (includes your pay)';
            }

            return 'Waiting for Finance/Admin';
        }

        return null;
    }

    /** Whether this user may verify / reject the batch now (Finance/Admin path). */
    public function canVerify(PayrollBatch $batch, User $user): bool
    {
        if ($batch->workflow_status !== 'endorsed') {
            return false;
        }
        try {
            $this->checkVerifier($batch, $user, 'verify');

            return true;
        } catch (\Symfony\Component\HttpKernel\Exception\HttpException $e) {
            return false;
        }
    }

    /** Whether this user may approve / return the batch now (Project Leader path). */
    public function canApprove(PayrollBatch $batch, User $user): bool
    {
        if ($batch->workflow_status !== 'submitted') {
            return false;
        }
        try {
            $this->checkLeader($batch, $user, 'approve');

            return true;
        } catch (\Symfony\Component\HttpKernel\Exception\HttpException $e) {
            return false;
        }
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
     * Terminated project: every month of the batch must be up to the month
     * of the termination (checked with the batch's last month).
     */
    private function requireBeforeTermination(PayrollBatch $batch): void
    {
        app(ProjectLifecycleService::class)->requireBeforeTermination($batch->project, $batch->periodEnd(), 'period');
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

    private function checkLeader(PayrollBatch $batch, User $actor, string $verb): void
    {
        $this->requireRole($batch->project, $actor, ['project-leader'], "Only the Project Leader of this project can {$verb} payroll.");
        $this->requireNotMaker($batch, $actor, 'You cannot approve or return a payroll you prepared.');

        $paid = in_array((int) $actor->id, $batch->paidUserIds(), true);
        if ($batch->pendingEscalation()) {
            abort(403, $paid ? 'Waiting for Program Leader (includes your pay).' : 'This payroll is waiting for the Program Leader.');
        }
        if ($paid) {
            abort(403, 'You cannot approve or return a payroll that includes your pay.');
        }
    }

    /**
     * Finance/Admin of the project who did not prepare, approve or get paid
     * in the batch. (When there is none, the verify step is escalated to the
     * Program Leader and decided on the Approvals page.)
     */
    private function checkVerifier(PayrollBatch $batch, User $actor, string $verb): void
    {
        $this->requireRole($batch->project, $actor, ['finance-admin'], "Only Finance/Admin staff of this project can {$verb} payroll.");
        $this->requireNotMaker($batch, $actor, 'You cannot verify or reject a payroll you prepared.');
        $this->requireNotSame($batch->pl_reviewed_by, $actor, 'You approved this payroll as Project Leader; another person must verify it.');
        if (in_array((int) $actor->id, $batch->paidUserIds(), true)) {
            abort(403, 'You cannot verify or reject a payroll that includes your pay.');
        }
    }

    /** Project Leaders of the project who are paid in the batch. */
    private function paidLeaders(PayrollBatch $batch): Collection
    {
        $paid = $batch->paidUserIds();

        return $this->projectMembers($batch->project_id, 'project-leader')
            ->filter(fn (User $user) => in_array((int) $user->id, $paid, true))
            ->values();
    }

    /** Project Leaders who may approve: not a maker, not paid in the batch. */
    private function eligibleLeaders(PayrollBatch $batch): Collection
    {
        $excluded = array_merge($batch->makerIds(), $batch->paidUserIds());

        return $this->projectMembers($batch->project_id, 'project-leader')
            ->reject(fn (User $user) => in_array((int) $user->id, $excluded, true))
            ->values();
    }

    /** Finance/Admin who may verify: not a maker, not the approver, not paid. */
    private function eligibleVerifiers(PayrollBatch $batch): Collection
    {
        $excluded = array_merge($batch->makerIds(), $batch->paidUserIds(), array_filter([(int) $batch->pl_reviewed_by]));

        return $this->projectMembers($batch->project_id, 'finance-admin')
            ->reject(fn (User $user) => in_array((int) $user->id, $excluded, true))
            ->values();
    }

    private function programLeaders(): Collection
    {
        return User::query()
            ->where('is_active', true)
            ->whereHas('primaryRole', fn ($q) => $q->where('slug', 'program-leader'))
            ->get();
    }

    /**
     * After approval: if no Finance/Admin may verify, escalate the verify
     * step to the Program Leader (the approver is recorded as the requester,
     * so they cannot decide it themselves).
     */
    private function escalateVerifyIfNeeded(PayrollBatch $batch, User $approver): PayrollBatch
    {
        // A Finance/Admin can verify; or nobody can (blocked, see
        // isVerificationBlocked()): no escalation either way.
        if ($this->eligibleVerifiers($batch)->isNotEmpty() || $this->eligibleProgramVerifiers($batch)->isEmpty()) {
            return $batch;
        }

        $approval = $this->escalate($batch, 'verify', $approver, sprintf(
            'No other Finance/Admin staff of this project can verify the %s payroll (they prepared or approved it, or it includes their pay), so the Program Leader verifies it.',
            $batch->monthLabel()
        ));
        $batch->update(['approval_request_id' => $approval->id]);

        return $batch->fresh();
    }

    /** A pending "payroll" approval request for one step of the batch. */
    private function escalate(PayrollBatch $batch, string $step, User $requestedBy, string $why): ApprovalRequest
    {
        return ApprovalRequest::create([
            'project_id' => $batch->project_id,
            'type' => 'payroll',
            'title' => 'Payroll ' . $batch->monthLabel() . ($step === 'verify' ? ': verify' : ': approve'),
            'description' => $why,
            'justification' => $why,
            'amount' => round((float) $batch->rows()->sum('gross_pay'), 2),
            'payload' => ['payroll_batch_id' => $batch->id, 'step' => $step, 'month' => $batch->monthKey()],
            'requested_by' => $requestedBy->id,
            'status' => 'pending',
        ]);
    }

    /** After approval: the eligible Finance/Admin, or the Program Leader when escalated. */
    public const NO_VERIFIER = 'No eligible verifier. Assign a Finance/Admin who is not paid in this batch to the project.';

    /**
     * Approved, but nobody may verify it: no Finance/Admin of the project who
     * did not prepare, approve or get paid in it, and no Program Leader who
     * did not approve, prepare or get paid in it (the approver never
     * verifies, even as Program Leader). It waits until an eligible
     * Finance/Admin is assigned to the project.
     */
    public function isVerificationBlocked(PayrollBatch $batch): bool
    {
        return $batch->workflow_status === 'endorsed'
            && $batch->pendingEscalation() === null
            && $this->eligibleVerifiers($batch)->isEmpty();
    }

    /** Program Leaders who could verify: not the approver, not a maker, not paid. */
    private function eligibleProgramVerifiers(PayrollBatch $batch): Collection
    {
        $excluded = array_merge($batch->makerIds(), $batch->paidUserIds(), array_filter([(int) $batch->pl_reviewed_by]));

        return $this->programLeaders()
            ->reject(fn (User $user) => in_array((int) $user->id, $excluded, true))
            ->values();
    }

    private function notifyVerifiers(PayrollBatch $batch, User $actor): void
    {
        if ($this->isVerificationBlocked($batch)) {
            // Once, to every Program Leader, the approver included (the usual
            // "never the actor" rule would hide this from the person who must act).
            $this->notifyBlocked($this->programLeaders(), $batch, $actor);

            return;
        }

        if ($batch->pendingEscalation()) {
            $this->notify($this->programLeaders()->reject(fn (User $u) => (int) $u->id === (int) $batch->pl_reviewed_by), $batch, 'endorsed', $actor, null, [
                'title' => 'Payroll waiting for your verification',
                'message' => "The {$batch->monthLabel()} payroll was approved; no other Finance/Admin of the project can verify it, so it comes to you.",
                'link' => '/program-approvals?project=' . $batch->project_id,
                'email' => true,
            ]);

            return;
        }

        $this->notify($this->eligibleVerifiers($batch), $batch, 'endorsed', $actor);
    }

    private function notifyBlocked(Collection $recipients, PayrollBatch $batch, User $actor): void
    {
        if ($recipients->isEmpty()) {
            return;
        }
        $batch->loadMissing('project');

        try {
            \Illuminate\Support\Facades\Notification::send($recipients, new WorkflowNotification([
                'kind' => 'payroll',
                'event' => 'verification_blocked',
                'title' => 'Payroll cannot be verified yet',
                'message' => "The {$batch->monthLabel()} payroll of {$batch->project?->title} is waiting for verification. " . self::NO_VERIFIER,
                'payroll_batch_id' => $batch->id,
                'project_id' => $batch->project_id,
                'project' => $batch->project?->title,
                'actor' => $actor->name,
                'reason' => null,
                'link' => '/program-users',
            ]));
        } catch (\Throwable $exception) {
            report($exception);
        }
    }

    /** Maker = anyone who prepared, computed or submitted the batch. */
    private function requireNotMaker(PayrollBatch $batch, User $actor, string $message): void
    {
        if (in_array((int) $actor->id, $batch->makerIds(), true)) {
            abort(403, $message);
        }
    }

    /**
     * Move the batch with one audit entry and bring its rows to the same
     * stage (no per-row audit entries), in one transaction.
     */
    private function move(PayrollBatch $batch, string $to, User $actor, string $auditAction, array $from, array $extra, ?string $reason = null): PayrollBatch
    {
        $verb = $auditAction === 'endorsed' ? 'approved' : $auditAction;

        return AuditLogger::transaction(function () use ($batch, $to, $actor, $auditAction, $from, $verb, $extra, $reason) {
            $moved = $this->moveRecord($batch, $to, $actor, $auditAction, $from, $verb, $extra, $reason);

            // The rows mirror the batch (query update: no per-row audit).
            Payroll::query()->where('payroll_batch_id', $moved->id)->update([
                'workflow_status' => $to,
                'status' => Payroll::STATUS_FOR_WORKFLOW[$to],
                'submitted_at' => $moved->submitted_at,
                'pl_reviewed_by' => $moved->pl_reviewed_by,
                'pl_reviewed_at' => $moved->pl_reviewed_at,
                'verified_by' => $moved->verified_by,
                'verified_at' => $moved->verified_at,
                'return_reason' => $moved->return_reason,
                'updated_at' => now(),
            ]);

            return $moved;
        });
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

    /** One notification per recipient for the whole batch. */
    private function notify(Collection $recipients, PayrollBatch $batch, string $event, User $actor, ?string $reason = null, array $override = []): void
    {
        $batch->loadMissing('project');
        $period = $batch->monthLabel();
        $count = $batch->rows()->count();
        $people = $count . ' ' . ($count === 1 ? 'person' : 'people');
        $net = '₱' . number_format((float) $batch->rows()->sum('net_pay'), 2);
        $because = $reason ? ' Reason: ' . $reason : '';

        [$title, $message] = match ($event) {
            'submitted' => ['Payroll waiting for your approval', "{$actor->name} submitted the {$period} payroll ({$people}, net {$net})."],
            'endorsed' => ['Payroll ready for verification', "{$actor->name} (Project Leader) approved the {$period} payroll ({$people}, net {$net})."],
            'returned' => ['Payroll returned to you', "{$actor->name} returned the {$period} payroll.{$because}"],
            'rejected' => ['Payroll rejected', "{$actor->name} rejected the {$period} payroll and sent it back.{$because}"],
            'verified' => ['Payroll verified', "{$actor->name} verified the {$period} payroll ({$people}, net {$net})."],
            'escalated' => ['Payroll sent to the Program Leader', "The {$period} payroll is waiting for the Program Leader."],
        };

        $this->notifyUsers($recipients, new WorkflowNotification(array_merge([
            'kind' => 'payroll',
            'event' => $event,
            'title' => $title,
            'message' => $message,
            'payroll_batch_id' => $batch->id,
            'project_id' => $batch->project_id,
            'project' => $batch->project?->title,
            'actor' => $actor->name,
            'reason' => $reason,
            'link' => '/payroll?project=' . $batch->project_id . '&month=' . $batch->monthKey(),
        ], $override)), $actor);
    }
}
