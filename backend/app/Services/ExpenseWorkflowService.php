<?php

namespace App\Services;

use App\Models\ApprovalRequest;
use App\Models\Expense;
use App\Models\User;
use App\Notifications\ExpenseWorkflowNotification;
use App\Services\Concerns\RunsWorkflow;
use App\Support\ManilaClock;
use App\Support\WaitingNotifications;
use Illuminate\Support\Carbon;
use Illuminate\Support\Collection;
use Illuminate\Validation\ValidationException;

/**
 * What is left of the manual expense workflow. Expenses are no longer
 * recorded by hand: every new expense comes from a check (purchase request
 * or payroll, DisbursementRoutingService). Older expenses stay:
 *
 *   submitted / endorsed  waiting for their check: the Research Assistant
 *                         enters the check number and date issued, and the
 *                         expense becomes verified (spent) — enterCheck()
 *   draft / returned      archived by RoutingConversionService (not counted,
 *                         still listed)
 *   verified              spent; a missing receipt may still be uploaded
 *
 * The `status` column stays in sync (Expense::STATUS_FOR_WORKFLOW); status =
 * verified is still the only thing that counts as spent.
 */
class ExpenseWorkflowService
{
    use RunsWorkflow;

    public const LABELS = [
        'draft' => 'Draft',
        'submitted' => 'Submitted',
        'endorsed' => 'Approved by Project Leader',
        'returned' => 'Returned',
        'verified' => 'Verified',
        'archived' => 'Archived',
    ];

    /** Older expenses waiting for their check (they count as pending until then). */
    public const AWAITING_CHECK = ['submitted', 'endorsed'];

    /** Label of an older expense waiting for its check. */
    public const WAITING_CHECK = 'Waiting for the check';

    /** The stage label of one expense. */
    public static function label(Expense $expense): string
    {
        if (in_array($expense->workflow_status, self::AWAITING_CHECK, true)) {
            return self::WAITING_CHECK;
        }

        return self::LABELS[$expense->workflow_status] ?? (string) $expense->workflow_status;
    }

    /** True when an approval request is an (older) expense verify step escalated to the Program Leader. */
    public static function isEscalation(ApprovalRequest $approval): bool
    {
        return $approval->type === 'expense' && ! empty(($approval->payload ?? [])['expense_id']);
    }

    /**
     * "Enter check" on an older expense that was submitted or approved before
     * routing: a Research Assistant of the project records the check number
     * and date issued, and the expense is verified (spent). One audit entry
     * ("check_issued"). A pending escalation of its verify step is closed.
     * After the commit, their old "waiting" notices about it are read and the
     * Project Leader and Finance/Admin are told.
     */
    public function enterCheck(Expense $expense, string $checkNo, string $dateIssued, User $actor): Expense
    {
        $this->requireRole($expense->project, $actor, ['research-assistant'], 'Only a Research Assistant of this project can enter the check.');
        $this->requireState($expense, self::AWAITING_CHECK, 'paid by check');
        // A terminated project: only spending dated up to the termination, by a check dated up to it.
        $lifecycle = app(ProjectLifecycleService::class);
        $lifecycle->requireBeforeTermination($expense->project, $expense->expense_date, 'expense_date');
        $lifecycle->requireBeforeTermination($expense->project, $dateIssued, 'date_issued');
        $this->requireCheckDate($expense, $dateIssued);

        $expense = AuditLogger::transaction(function () use ($expense, $checkNo, $dateIssued, $actor) {
            $moved = $this->moveRecord($expense, 'verified', $actor, 'check_issued', self::AWAITING_CHECK, 'paid by check', [
                'check_no' => trim($checkNo),
                'date_issued' => $dateIssued,
                'verified_by' => $actor->id,
                'verified_at' => now(),
                'remarks' => 'Check ' . trim($checkNo) . ' entered by ' . $actor->name . '.',
            ], null, Expense::STATUS_FOR_WORKFLOW);

            $approval = $moved->approval_request_id ? ApprovalRequest::query()->lockForUpdate()->find($moved->approval_request_id) : null;
            if ($approval && $approval->isPending()) {
                $approval->update(['status' => ApprovalRequest::STORED_RETURNED, 'reviewed_at' => now(), 'review_notes' => RoutingConversionService::EXPENSE_CLOSED_NOTE]);
            }

            return $moved;
        });

        // Nothing waits on it any more: old "waiting for you" notices about it are read.
        WaitingNotifications::recordSettled('expense', (int) $expense->id, (int) $expense->project_id);
        $this->notify(
            $this->projectMembers((int) $expense->project_id, 'project-leader')
                ->merge($this->projectMembers((int) $expense->project_id, 'finance-admin'))
                ->unique('id')->values(),
            $expense,
            'check_issued',
            $actor
        );

        return $expense;
    }

    /**
     * The date issued: not in the future (today in Asia/Manila), as for the
     * check of a purchase request or payroll, and not before the expense date.
     */
    private function requireCheckDate(Expense $expense, string $dateIssued): void
    {
        $issued = Carbon::parse($dateIssued)->toDateString();
        if ($issued > ManilaClock::todayString()) {
            throw ValidationException::withMessages(['date_issued' => ['The date cannot be in the future.']]);
        }
        if ($expense->expense_date && $issued < $expense->expense_date->toDateString()) {
            throw ValidationException::withMessages(['date_issued' => [sprintf(
                'The date issued cannot be before the expense date (%s).',
                $expense->expense_date->format('M j, Y')
            )]]);
        }
    }

    /**
     * A receipt was added to a verified expense that had none (the upload
     * itself wrote the one audit entry): tell the project's Finance/Admin.
     */
    public function notifyLateReceipt(Expense $expense, User $actor): void
    {
        $this->notify($this->projectMembers($expense->project_id, 'finance-admin'), $expense, 'late_receipt', $actor);
    }

    protected function stageLabels(): array
    {
        return self::LABELS;
    }

    protected function noun(): string
    {
        return 'expense';
    }

    private function notify(Collection $recipients, Expense $expense, string $event, User $actor): void
    {
        $this->notifyUsers($recipients, new ExpenseWorkflowNotification($expense->loadMissing(['project', 'libCategory']), $event, $actor), $actor);
    }
}
