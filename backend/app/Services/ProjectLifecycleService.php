<?php

namespace App\Services;

use App\Http\Controllers\DocumentController;
use App\Models\ApprovalRequest;
use App\Models\Expense;
use App\Models\Liquidation;
use App\Models\PayrollBatch;
use App\Models\Project;
use App\Models\ProjectTranche;
use App\Models\PurchaseRequest;
use App\Models\User;
use Carbon\Carbon;
use Illuminate\Http\UploadedFile;
use Illuminate\Validation\ValidationException;

/**
 * Project status lifecycle.
 *
 *   Planning      today is before the start date
 *   Ongoing       within the period
 *   Extended      within the period, with a recorded no-cost extension
 *   For closeout  past the (extended) end date, not yet marked Completed
 *   Completed     the Program Leader marked it complete (stored)
 *   Terminated    the Program Leader terminated it (stored)
 *
 * The status itself is Project::lifecycleStatus() (also returned by
 * ProjectFinancialService::derivedStatus). This service holds the Program
 * Leader's actions (record extension, mark completed, terminate, reopen),
 * the closeout checklist and the spending guard. Every action writes one
 * audit entry. Maker-checker does not apply: these are Program Leader-only.
 */
class ProjectLifecycleService
{
    /** Statuses in which an extension can be recorded or the project terminated. */
    public const RUNNING = [Project::STATUS_ONGOING, Project::STATUS_EXTENDED, Project::STATUS_FOR_CLOSEOUT];

    // ---------------------------------------------------------------- guards

    /**
     * 422 when the project is For closeout, Completed or Terminated: no new
     * expense, payroll, purchase request, fund release or realignment.
     */
    public function requireOpenForSpending(Project $project): void
    {
        $status = $this->freshStatus($project);
        if (in_array($status, Project::NO_SPENDING_STATUSES, true)) {
            throw ValidationException::withMessages(['project' => [self::noSpendingMessage($status)]]);
        }
    }

    /** Liquidation stays allowed while For closeout or Terminated; refused once Completed. */
    public function requireOpenForLiquidation(Project $project): void
    {
        if ($this->freshStatus($project) === Project::STATUS_COMPLETED) {
            throw ValidationException::withMessages(['project' => ['This project is completed; no new liquidation can be submitted.']]);
        }
    }

    public static function noSpendingMessage(string $status): string
    {
        return 'This project is ' . strtolower(Project::statusLabel($status)) . '; no new spending can be recorded.';
    }

    /**
     * 422 when the project is Terminated and $date is after the termination
     * date: spending submitted before the termination may still be approved,
     * verified or decided by the Program Leader, but only when it is dated
     * up to the termination. Returning or rejecting is never checked here.
     * For a payroll batch, pass the first day of its last month (every
     * month of the batch must be up to the termination month).
     */
    public function requireBeforeTermination(Project $project, $date, string $field): void
    {
        $fresh = Project::query()->whereKey($project->id)->first() ?? $project;
        if ($fresh->lifecycleStatus() !== Project::STATUS_TERMINATED || ! $fresh->terminated_at || ! $date) {
            return;
        }
        if (Carbon::parse($date)->startOfDay()->gt($fresh->terminated_at->copy()->startOfDay())) {
            throw ValidationException::withMessages([$field => [self::afterTerminationMessage($fresh)]]);
        }
    }

    public static function afterTerminationMessage(Project $project): string
    {
        return 'This project was terminated on ' . $project->terminated_at->format('M j, Y') . '; spending dated after that cannot be approved or verified.';
    }

    /**
     * 422 unless $date lies within the project period: start to the current
     * end date, or to the termination date once the project is Terminated.
     */
    public function requireWithinPeriod(Project $project, $date, string $field = 'expense_date'): void
    {
        if (! $date) {
            return;
        }
        $day = Carbon::parse($date)->startOfDay();
        $start = $project->start_date;
        $end = $project->lifecycleStatus() === Project::STATUS_TERMINATED && $project->terminated_at
            ? $project->terminated_at
            : $project->currentEndDate();
        if (($start && $day->lt($start)) || ($end && $day->gt($end))) {
            throw ValidationException::withMessages([$field => [
                'The date must be within the project period (' . ($start?->format('M j, Y') ?? '—') . ' to ' . ($end?->format('M j, Y') ?? '—') . ').',
            ]]);
        }
    }

    private function freshStatus(Project $project): string
    {
        $fresh = Project::query()->whereKey($project->id)->first() ?? $project;

        return $fresh->lifecycleStatus();
    }

    // ---------------------------------------------------------------- closeout checklist

    /**
     * The three conditions of Mark completed, each with ok and a detail line.
     *
     * @return array<int, array{key: string, label: string, ok: bool, detail: string}>
     */
    public function closeoutChecks(Project $project): array
    {
        $terminal = $project->reports()
            ->where('type', 'terminal')->whereNotNull('submitted_at')
            ->orderByDesc('submitted_at')->first();

        $pending = $this->pendingCounts($project);
        $pendingTotal = array_sum($pending);
        $unliquidated = $this->unliquidatedReleases($project);
        $released = ProjectTranche::query()->where('project_id', $project->id)->where('status', 'released')->count();

        return [
            [
                'key' => 'terminal_report',
                'label' => 'Terminal report filed',
                'ok' => $terminal !== null,
                'detail' => $terminal
                    ? 'Submitted ' . $terminal->submitted_at->format('M j, Y')
                    : 'No terminal report has been submitted yet.',
            ],
            [
                'key' => 'nothing_pending',
                'label' => 'Nothing pending',
                'ok' => $pendingTotal === 0,
                'detail' => $pendingTotal === 0
                    ? 'No pending expense, payroll, purchase request or budget request.'
                    : self::pendingText($pending) . ' still pending.',
            ],
            [
                'key' => 'liquidations',
                'label' => 'Every released tranche liquidated',
                'ok' => $unliquidated === [],
                'detail' => $unliquidated === []
                    ? ($released === 0 ? 'No funds were released.' : 'Every release has an approved liquidation.')
                    : implode(', ', $unliquidated) . ($this->plural(count($unliquidated), ' has', ' have') . ' no approved liquidation.'),
            ],
        ];
    }

    public function closeoutReady(Project $project): bool
    {
        return collect($this->closeoutChecks($project))->every(fn (array $check) => $check['ok']);
    }

    /** Short "what is missing" text for the health column ("Terminal report, 2 pending, Release 1 liquidation"). */
    public function missingItems(Project $project): string
    {
        $missing = [];
        $terminalFiled = $project->reports()->where('type', 'terminal')->whereNotNull('submitted_at')->exists();
        if (! $terminalFiled) {
            $missing[] = 'terminal report not filed';
        }
        $pending = array_sum($this->pendingCounts($project));
        if ($pending > 0) {
            $missing[] = $pending . ' pending';
        }
        $unliquidated = count($this->unliquidatedReleases($project));
        if ($unliquidated > 0) {
            $missing[] = $unliquidated . ' release' . $this->plural($unliquidated, '', 's') . ' not liquidated';
        }

        return $missing === [] ? 'Ready to mark completed' : ucfirst(implode(', ', $missing));
    }

    /** @return array{expenses: int, payroll: int, purchase_requests: int, budget_requests: int} */
    public function pendingCounts(Project $project): array
    {
        return [
            'expenses' => Expense::query()->where('project_id', $project->id)
                ->whereIn('workflow_status', ProjectFinancialService::PENDING_STAGES)->count(),
            // In routing (waiting for its check), or older ones still waiting.
            'payroll' => PayrollBatch::query()->where('project_id', $project->id)
                ->whereIn('workflow_status', array_merge(ProjectFinancialService::PENDING_STAGES, [PayrollBatch::ROUTING]))->count(),
            'purchase_requests' => PurchaseRequest::query()->where('project_id', $project->id)
                ->whereIn('workflow_status', ['submitted', PurchaseRequest::OPEN_APPROVED, PurchaseRequest::ROUTING])->count(),
            'budget_requests' => ApprovalRequest::query()->where('project_id', $project->id)
                ->where('status', 'pending')->count(),
        ];
    }

    private static function pendingText(array $pending): string
    {
        $nouns = [
            'expenses' => ['expense', 'expenses'],
            'payroll' => ['payroll', 'payrolls'],
            'purchase_requests' => ['purchase request', 'purchase requests'],
            'budget_requests' => ['budget request', 'budget requests'],
        ];
        $parts = [];
        foreach ($pending as $key => $count) {
            if ($count > 0) {
                $parts[] = $count . ' ' . $nouns[$key][$count === 1 ? 0 : 1];
            }
        }

        return implode(', ', $parts);
    }

    /**
     * Labels of the released tranches with no approved liquidation (an
     * approved liquidation request, or an older approved liquidation record).
     *
     * @return array<int, string>
     */
    public function unliquidatedReleases(Project $project): array
    {
        $released = ProjectTranche::query()->where('project_id', $project->id)->where('status', 'released')->get();
        if ($released->isEmpty()) {
            return [];
        }
        $approvedIds = ApprovalRequest::query()->where('project_id', $project->id)
            ->where('type', 'liquidation')->where('status', 'approved')
            ->whereNotNull('project_tranche_id')->pluck('project_tranche_id')
            ->merge(Liquidation::query()->where('project_id', $project->id)->where('status', 'approved')
                ->whereNotNull('project_tranche_id')->pluck('project_tranche_id'))
            ->map(fn ($id) => (int) $id)->unique()->all();

        return ProjectTranche::sortByPlannedDate($released)
            ->reject(fn (ProjectTranche $tranche) => in_array((int) $tranche->id, $approvedIds, true))
            ->map(fn (ProjectTranche $tranche) => $tranche->releaseLabel())
            ->values()->all();
    }

    private function plural(int $count, string $one, string $many): string
    {
        return $count === 1 ? $one : $many;
    }

    // ---------------------------------------------------------------- payload

    /** The project page's "Project status" card. */
    public function summary(Project $project): array
    {
        $project->loadMissing(['completedBy:id,name', 'terminatedBy:id,name']);
        $status = $project->lifecycleStatus();
        $closeout = $status === Project::STATUS_FOR_CLOSEOUT;
        $checks = $closeout ? $this->closeoutChecks($project) : [];
        $ready = $closeout && collect($checks)->every(fn (array $check) => $check['ok']);
        // An archived project is read-only: no lifecycle action until it is restored.
        $open = ! $project->isArchived();
        $archive = app(ProjectArchiveService::class)->state($project);

        return $project->statusFields() + [
            'start_date' => $project->start_date?->toDateString(),
            'end_date' => $project->end_date?->toDateString(),
            'extension_reference' => $project->extension_reference,
            'completed_at' => $project->completed_at?->toDateString(),
            'completed_by' => $project->completedBy?->name,
            'terminated_at' => $project->terminated_at?->toDateString(),
            'terminated_by' => $project->terminatedBy?->name,
            'termination_reason' => $project->termination_reason,
            'termination_reference' => $project->termination_reference,
            'checks' => $checks,
            'closeout_ready' => $ready,
            'spending_blocked' => in_array($status, Project::NO_SPENDING_STATUSES, true),
            'archived_by' => $archive['archived_by'],
            'archive_blocker' => $archive['archive_blocker'],
            // Records by kind and total (the Archive / Restore confirmation summary).
            'records' => $archive['records'],
            'actions' => [
                'extend' => $open && in_array($status, self::RUNNING, true),
                'complete' => $open && $closeout,
                'terminate' => $open && in_array($status, self::RUNNING, true),
                'reopen' => $open && in_array($status, Project::CLOSED_STATUSES, true),
                // ProjectArchiveService: Completed / Terminated with nothing pending; Restore once archived.
                'archive' => $archive['can_archive'],
                'restore' => $archive['can_restore'],
            ],
        ];
    }

    // ---------------------------------------------------------------- actions

    /** $data: end_date (after the current end date), reference. */
    public function recordExtension(Project $project, array $data, ?UploadedFile $file, User $actor): Project
    {
        return AuditLogger::transaction(function () use ($project, $data, $file, $actor) {
            $locked = $this->lock($project);
            $this->requireStatus($locked, self::RUNNING, 'An extension can be recorded only while the project is ongoing, extended or for closeout.');

            $current = $locked->currentEndDate();
            $newEnd = Carbon::parse($data['end_date'])->startOfDay();
            if ($current && ! $newEnd->gt($current)) {
                throw ValidationException::withMessages(['end_date' => [
                    'The new end date must be after the current end date (' . $current->format('M j, Y') . ').',
                ]]);
            }

            $old = $this->snapshot($locked);
            $locked->extended_end_date = $newEnd->toDateString();
            $locked->extension_reference = trim((string) $data['reference']);
            $locked->save();
            $locked->refresh();

            $this->audit('extension_recorded', $locked, $old, $actor, $locked->extension_reference);
            if ($file) {
                DocumentController::attach($locked, $file, 'extension', $actor);
            }

            return $locked;
        });
    }

    /** From For closeout only, once the three closeout checks pass. */
    public function markCompleted(Project $project, User $actor): Project
    {
        return AuditLogger::transaction(function () use ($project, $actor) {
            $locked = $this->lock($project);
            $this->requireStatus($locked, [Project::STATUS_FOR_CLOSEOUT], 'A project can be marked completed only when it is for closeout (past its end date).');

            $failed = collect($this->closeoutChecks($locked))->reject(fn (array $check) => $check['ok']);
            if ($failed->isNotEmpty()) {
                throw ValidationException::withMessages(['project' => [
                    'The project cannot be marked completed yet: ' . $failed->map(fn (array $check) => rtrim($check['detail'], '.'))->implode('; ') . '.',
                ]]);
            }

            $old = $this->snapshot($locked);
            $locked->status = Project::STATUS_COMPLETED;
            $locked->completed_at = now();
            $locked->completed_by = $actor->id;
            $locked->save();
            $locked->refresh();

            $this->audit('project_completed', $locked, $old, $actor);

            return $locked;
        });
    }

    /** $data: terminated_at (not in the future), reason, reference (optional). */
    public function terminate(Project $project, array $data, ?UploadedFile $file, User $actor): Project
    {
        return AuditLogger::transaction(function () use ($project, $data, $file, $actor) {
            $locked = $this->lock($project);
            $this->requireStatus($locked, self::RUNNING, 'A project can be terminated only while it is ongoing, extended or for closeout.');

            $date = Carbon::parse($data['terminated_at'])->startOfDay();
            if ($locked->start_date && $date->lt($locked->start_date)) {
                throw ValidationException::withMessages(['terminated_at' => [
                    'The termination date cannot be before the start date (' . $locked->start_date->format('M j, Y') . ').',
                ]]);
            }

            $old = $this->snapshot($locked);
            $reason = trim((string) $data['reason']);
            $reference = trim((string) ($data['reference'] ?? ''));
            $locked->status = Project::STATUS_TERMINATED;
            $locked->terminated_at = $date->toDateString();
            $locked->terminated_by = $actor->id;
            $locked->termination_reason = $reason;
            $locked->termination_reference = $reference === '' ? null : $reference;
            $locked->save();
            $locked->refresh();

            $this->audit('project_terminated', $locked, $old, $actor, $reason);
            if ($file) {
                DocumentController::attach($locked, $file, 'termination', $actor);
            }

            return $locked;
        });
    }

    /**
     * Undo Completed or Terminated recorded by mistake. The status goes back
     * to the one the dates give. Refused when a Project Leader of the project
     * now leads another active project (one active project each).
     */
    public function reopen(Project $project, string $reason, User $actor): Project
    {
        return AuditLogger::transaction(function () use ($project, $reason, $actor) {
            $locked = $this->lock($project);
            $this->requireStatus($locked, Project::CLOSED_STATUSES, 'Only a completed or terminated project can be reopened.');

            $old = $this->snapshot($locked);
            $locked->status = Project::STATUS_ONGOING;
            foreach (ProjectLeaderRule::leadersOf($locked) as $leader) {
                ProjectLeaderRule::ensureCanLead($leader, $locked, 'reason');
            }
            $locked->completed_at = null;
            $locked->completed_by = null;
            $locked->terminated_at = null;
            $locked->terminated_by = null;
            $locked->termination_reason = null;
            $locked->termination_reference = null;
            $locked->save();
            $locked->refresh();

            $this->audit('project_reopened', $locked, $old, $actor, trim($reason));

            return $locked;
        });
    }

    // ---------------------------------------------------------------- helpers

    private function lock(Project $project): Project
    {
        return Project::query()->whereKey($project->id)->lockForUpdate()->firstOrFail();
    }

    private function requireStatus(Project $project, array $allowed, string $message): void
    {
        if (! in_array($project->lifecycleStatus(), $allowed, true)) {
            throw ValidationException::withMessages(['project' => [
                $message . ' It is ' . strtolower(Project::statusLabel($project->lifecycleStatus())) . '.',
            ]]);
        }
    }

    /** One audit entry with only the fields that changed (AuditTrail via AuditLogger). */
    private function audit(string $action, Project $project, array $old, User $actor, ?string $reason = null): void
    {
        [$before, $after] = AuditLogger::onlyChanged($old, $this->snapshot($project));
        AuditLogger::write($action, $project, $before, $after, $actor, $reason);
    }

    private function snapshot(Project $project): array
    {
        return [
            'status' => Project::statusLabel($project->lifecycleStatus()),
            'end_date' => $project->end_date?->toDateString(),
            'extended_end_date' => $project->extended_end_date?->toDateString(),
            'extension_reference' => $project->extension_reference,
            'completed_at' => $project->completed_at?->toDateTimeString(),
            'terminated_at' => $project->terminated_at?->toDateString(),
            'termination_reason' => $project->termination_reason,
            'termination_reference' => $project->termination_reference,
        ];
    }
}
