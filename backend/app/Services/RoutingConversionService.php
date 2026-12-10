<?php

namespace App\Services;

use App\Models\ApprovalRequest;
use App\Models\Expense;
use App\Models\Payroll;
use App\Models\PayrollBatch;
use App\Models\PurchaseRequest;
use App\Models\PurchaseRequestItem;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Notifications\DatabaseNotification;
use Illuminate\Support\Facades\DB;

/**
 * Moves purchase requests and payroll batches made under the old approvals
 * to document routing (DisbursementRoutingService):
 *
 *   purchase request  returned / submitted          -> draft
 *                     endorsed (approved)            -> routing, round 1, no office yet
 *   payroll batch     returned                       -> draft
 *                     submitted / endorsed           -> routing, round 1, no office yet
 *   pending payroll escalation (Program Leader)      -> closed ("rejected"), note
 *
 * Expenses are no longer recorded by hand (manual expenses ended):
 *
 *   expense           draft / returned               -> archived (not counted, still listed);
 *                                                        items of a purchase request it was
 *                                                        linked to are open again (a fulfilled
 *                                                        request goes to routing, round 1, so
 *                                                        its check pays them)
 *                     submitted / endorsed           -> unchanged: waits for the Research
 *                                                        Assistant's "Enter check" (listed
 *                                                        under `info`, not a change)
 *   pending expense escalation (Program Leader)      -> closed ("rejected"), note
 *   unread "waiting" notifications about PR / payroll / expenses -> read
 *
 * A request or batch moved to routing waits for the Research Assistant to
 * record its first office (routed_at: when it was approved or submitted).
 * An approved request whose items are partly paid by older expenses routes
 * only its open items (the check pays what has no expense).
 *
 * Draft, fulfilled, cancelled, verified and paid records are not touched
 * (except a fulfilled request whose expense is archived, above). One audit
 * entry ("converted") per record, no actor. Idempotent: a second run finds
 * nothing to do. With $dryRun nothing is written; the counts and lines are
 * what a real run would change.
 */
class RoutingConversionService
{
    public const CLOSED_NOTE = 'Closed: workflow changed. Payroll is now routed through the offices and paid by check.';
    public const EXPENSE_CLOSED_NOTE = 'Closed: workflow changed. Expenses are no longer verified; the Research Assistant enters the check, which counts it as spent.';
    public const ARCHIVED_NOTE = 'Workflow changed: expenses are no longer recorded by hand. Archived (not counted).';

    /** Notification events that wait for someone to act on a PR, payroll or expense. */
    private const WAITING_EVENTS = ['submitted', 'endorsed', 'leader_submitted', 'escalated', 'verification_blocked'];

    /**
     * @return array{counts: array<string, int>, lines: array<int, string>, info: array<int, string>}
     */
    public function convert(bool $dryRun = false): array
    {
        $counts = [
            'purchase_requests_to_draft' => 0,
            'purchase_requests_to_routing' => 0,
            'payroll_to_draft' => 0,
            'payroll_to_routing' => 0,
            'escalations_closed' => 0,
            'expenses_archived' => 0,
            'purchase_request_items_released' => 0,
            'fulfilled_requests_to_routing' => 0,
            'expense_escalations_closed' => 0,
            'notifications_read' => 0,
        ];
        $lines = [];
        $info = [];

        $run = function (callable $work) use ($dryRun) {
            return $dryRun ? null : AuditLogger::transaction($work);
        };

        foreach (PurchaseRequest::query()->whereIn('workflow_status', ['returned', 'submitted', 'endorsed'])->orderBy('id')->get() as $request) {
            $toRouting = $request->workflow_status === 'endorsed';
            $counts[$toRouting ? 'purchase_requests_to_routing' : 'purchase_requests_to_draft']++;
            $lines[] = sprintf('%s (project %d): %s -> %s', $request->reference(), $request->project_id, $request->workflow_status, $toRouting ? 'routing' : 'draft');
            $run(fn () => $this->move($request, $toRouting, $request->pl_reviewed_at));
        }

        foreach (PayrollBatch::query()->whereIn('workflow_status', ['returned', 'submitted', 'endorsed'])->orderBy('id')->get() as $batch) {
            $toRouting = $batch->workflow_status !== 'returned';
            $counts[$toRouting ? 'payroll_to_routing' : 'payroll_to_draft']++;
            $lines[] = sprintf('%s (project %d): %s -> %s', $batch->reference(), $batch->project_id, $batch->workflow_status, $toRouting ? 'routing' : 'draft');
            $run(fn () => $this->move($batch, $toRouting, $batch->pl_reviewed_at ?? $batch->submitted_at));
        }

        $escalations = ApprovalRequest::query()->where('type', 'payroll')->where('status', 'pending')->orderBy('id')->get()
            ->filter(fn (ApprovalRequest $approval) => PayrollService::isEscalation($approval));
        foreach ($escalations as $approval) {
            $counts['escalations_closed']++;
            $lines[] = sprintf('Approval #%d (payroll escalation, project %d): pending -> closed', $approval->id, $approval->project_id);
            $run(function () use ($approval) {
                $old = $approval->only(['status', 'review_notes']);
                $approval->update(['status' => ApprovalRequest::STORED_RETURNED, 'reviewed_at' => now(), 'review_notes' => self::CLOSED_NOTE]);
                AuditLogger::write('converted', $approval, $old, $approval->fresh()->only(array_keys($old)), null, self::CLOSED_NOTE);
            });
        }

        // Older draft / returned expenses: archived, linked items open again.
        $archived = Expense::query()->whereIn('workflow_status', ['draft', 'returned'])->orderBy('id')->get();
        $requestsToRouting = [];
        foreach ($archived as $expense) {
            $counts['expenses_archived']++;
            $items = PurchaseRequestItem::query()->where('expense_id', $expense->id)->count();
            $counts['purchase_request_items_released'] += $items;
            $request = $expense->purchase_request_id ? PurchaseRequest::query()->find($expense->purchase_request_id) : null;
            $lines[] = sprintf('EXP-%d (project %d): %s -> archived%s', $expense->id, $expense->project_id, $expense->workflow_status,
                $items > 0 ? sprintf(' (%d item%s of %s open again)', $items, $items === 1 ? '' : 's', $request ? $request->reference() : 'PR-' . $expense->purchase_request_id) : '');
            if ($items > 0 && $request && $request->workflow_status === 'fulfilled' && ! isset($requestsToRouting[$request->id])) {
                $requestsToRouting[$request->id] = true;
                $counts['fulfilled_requests_to_routing']++;
                $lines[] = sprintf('%s (project %d): fulfilled -> routing (its open items are paid by its check)', $request->reference(), $request->project_id);
            }
            $run(fn () => $this->archive($expense));
        }

        // Older submitted / approved expenses: no change, they wait for their check.
        foreach (Expense::query()->whereIn('workflow_status', ExpenseWorkflowService::AWAITING_CHECK)->orderBy('id')->get() as $expense) {
            $info[] = sprintf('EXP-%d (project %d): %s, waits for its check (Research Assistant: Enter check)', $expense->id, $expense->project_id, $expense->workflow_status);
        }

        $expenseEscalations = ApprovalRequest::query()->where('type', 'expense')->where('status', 'pending')->orderBy('id')->get()
            ->filter(fn (ApprovalRequest $approval) => ExpenseWorkflowService::isEscalation($approval));
        foreach ($expenseEscalations as $approval) {
            $counts['expense_escalations_closed']++;
            $lines[] = sprintf('Approval #%d (expense escalation, project %d): pending -> closed', $approval->id, $approval->project_id);
            $run(function () use ($approval) {
                $old = $approval->only(['status', 'review_notes']);
                $approval->update(['status' => ApprovalRequest::STORED_RETURNED, 'reviewed_at' => now(), 'review_notes' => self::EXPENSE_CLOSED_NOTE]);
                AuditLogger::write('converted', $approval, $old, $approval->fresh()->only(array_keys($old)), null, self::EXPENSE_CLOSED_NOTE);
            });
        }

        $notifications = $this->waitingNotifications();
        $counts['notifications_read'] = count($notifications);
        if ($notifications !== [] && ! $dryRun) {
            DatabaseNotification::query()->whereIn('id', $notifications)->update(['read_at' => now()]);
        }

        return ['counts' => $counts, 'lines' => $lines, 'info' => $info];
    }

    /**
     * One older draft / returned expense to archived (status rejected: never
     * counted). Items of its purchase request are open again; a fulfilled
     * request goes to routing (round 1, no office) so its check pays them.
     */
    private function archive(Expense $expense): void
    {
        $locked = Expense::query()->lockForUpdate()->find($expense->id);
        if (! $locked || ! in_array($locked->workflow_status, ['draft', 'returned'], true)) {
            return;
        }

        $old = $locked->only(['workflow_status', 'status']);
        $locked->update(['workflow_status' => Expense::ARCHIVED, 'status' => Expense::STATUS_FOR_WORKFLOW[Expense::ARCHIVED]]);
        AuditLogger::write('converted', $locked, $old, $locked->fresh()->only(array_keys($old)), null, self::ARCHIVED_NOTE);

        $freed = PurchaseRequestItem::query()->where('expense_id', $locked->id)->update(['expense_id' => null]);
        $request = $freed > 0 && $locked->purchase_request_id
            ? PurchaseRequest::query()->lockForUpdate()->find($locked->purchase_request_id)
            : null;
        if (! $request) {
            return;
        }

        if ($request->workflow_status !== 'fulfilled') {
            AuditLogger::write('unlinked', $request, ['expense_id' => $locked->id], ['expense_id' => null], null, 'The linked expense was archived; its items are open again.');

            return;
        }

        $oldRequest = $request->only(['workflow_status', 'routing_round', 'routed_at', 'fulfilled_at']);
        $request->update([
            'workflow_status' => PurchaseRequest::ROUTING,
            'routing_round' => max(1, (int) $request->routing_round),
            'current_office' => null,
            'routed_at' => $request->fulfilled_at ?? $request->pl_reviewed_at ?? now(),
            'fulfilled_at' => null,
            'fulfilled_by' => null,
        ]);
        AuditLogger::write('converted', $request, $oldRequest + ['expense_id' => $locked->id], $request->fresh()->only(array_keys($oldRequest)) + ['expense_id' => null],
            null, 'Workflow changed: its linked expense was archived, so its open items are now in routing (record the first office).');
    }

    /** One record to draft or to routing (round 1, no office), its payroll rows following. */
    private function move(Model $record, bool $toRouting, $approvedAt): void
    {
        $locked = $record->newQuery()->lockForUpdate()->find($record->getKey());
        if (! $locked || ! in_array($locked->workflow_status, ['returned', 'submitted', 'endorsed'], true)) {
            return;
        }

        $old = $locked->only(['workflow_status', 'routing_round', 'routed_at']);
        $changes = $toRouting
            ? ['workflow_status' => 'routing', 'routing_round' => 1, 'current_office' => null, 'routed_at' => $approvedAt ?? now()]
            : ['workflow_status' => 'draft'];
        $locked->update($changes);

        if ($locked instanceof PayrollBatch) {
            Payroll::query()->where('payroll_batch_id', $locked->id)->update([
                'workflow_status' => $locked->workflow_status,
                'status' => Payroll::STATUS_FOR_WORKFLOW[$locked->workflow_status] ?? 'draft',
                'updated_at' => now(),
            ]);
        }

        AuditLogger::write('converted', $locked, $old, $locked->fresh()->only(array_keys($old)), null, $toRouting
            ? 'Workflow changed: approved before document routing, now in routing (record the first office).'
            : 'Workflow changed: back to draft, to be routed through the offices.');
    }

    /**
     * Unread notifications that wait for someone to approve, verify or act
     * on a purchase request or payroll (matched in PHP: no JSON SQL).
     *
     * @return array<int, string>
     */
    private function waitingNotifications(): array
    {
        $ids = [];
        DB::table('notifications')->whereNull('read_at')->orderBy('created_at')->select(['id', 'data'])
            ->chunk(500, function ($rows) use (&$ids) {
                foreach ($rows as $row) {
                    $data = json_decode((string) $row->data, true) ?: [];
                    $kind = $data['kind'] ?? null;
                    $escalation = ($data['event'] ?? null) === 'submitted' && (! empty($data['payroll_batch_id']) || ! empty($data['expense_id']));
                    if ((in_array($kind, ['purchase_request', 'payroll', 'expense'], true) || $escalation)
                        && in_array($data['event'] ?? null, self::WAITING_EVENTS, true)) {
                        $ids[] = $row->id;
                    }
                }
            });

        return $ids;
    }
}
