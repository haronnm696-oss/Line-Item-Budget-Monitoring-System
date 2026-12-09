<?php

namespace App\Services;

use App\Models\ApprovalRequest;
use App\Models\Payroll;
use App\Models\PayrollBatch;
use App\Models\PurchaseRequest;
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
 *   unread "waiting" notifications about PR / payroll -> read
 *
 * A request or batch moved to routing waits for the Research Assistant to
 * record its first office (routed_at: when it was approved or submitted).
 * An approved request whose items are partly paid by older expenses routes
 * only its open items (the check pays what has no expense).
 *
 * Draft, fulfilled, cancelled, verified and paid records are not touched.
 * One audit entry ("converted") per record, no actor. Idempotent: a second
 * run finds nothing to do. With $dryRun nothing is written; the counts and
 * lines are what a real run would change.
 */
class RoutingConversionService
{
    public const CLOSED_NOTE = 'Closed: workflow changed. Payroll is now routed through the offices and paid by check.';

    /** Notification events that wait for someone to act on a PR or payroll. */
    private const WAITING_EVENTS = ['submitted', 'endorsed', 'leader_submitted', 'escalated', 'verification_blocked'];

    /**
     * @return array{counts: array<string, int>, lines: array<int, string>}
     */
    public function convert(bool $dryRun = false): array
    {
        $counts = [
            'purchase_requests_to_draft' => 0,
            'purchase_requests_to_routing' => 0,
            'payroll_to_draft' => 0,
            'payroll_to_routing' => 0,
            'escalations_closed' => 0,
            'notifications_read' => 0,
        ];
        $lines = [];

        $run = function (callable $work) use ($dryRun) {
            return $dryRun ? null : AuditLogger::transaction($work);
        };

        foreach (PurchaseRequest::query()->whereIn('workflow_status', ['returned', 'submitted', 'endorsed'])->orderBy('id')->get() as $request) {
            $toRouting = $request->workflow_status === 'endorsed';
            $counts[$toRouting ? 'purchase_requests_to_routing' : 'purchase_requests_to_draft']++;
            $lines[] = sprintf('PR-%d (project %d): %s -> %s', $request->id, $request->project_id, $request->workflow_status, $toRouting ? 'routing' : 'draft');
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

        $notifications = $this->waitingNotifications();
        $counts['notifications_read'] = count($notifications);
        if ($notifications !== [] && ! $dryRun) {
            DatabaseNotification::query()->whereIn('id', $notifications)->update(['read_at' => now()]);
        }

        return ['counts' => $counts, 'lines' => $lines];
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
                    $escalation = ($data['event'] ?? null) === 'submitted' && ! empty($data['payroll_batch_id']);
                    if ((in_array($kind, ['purchase_request', 'payroll'], true) || $escalation)
                        && in_array($data['event'] ?? null, self::WAITING_EVENTS, true)) {
                        $ids[] = $row->id;
                    }
                }
            });

        return $ids;
    }
}
