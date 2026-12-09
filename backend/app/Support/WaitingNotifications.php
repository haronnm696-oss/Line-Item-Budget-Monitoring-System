<?php

namespace App\Support;

use App\Models\ApprovalRequest;
use App\Models\ProjectUser;
use App\Models\User;
use Illuminate\Notifications\DatabaseNotification;
use Illuminate\Support\Collection;
use Throwable;

/**
 * "Waiting for you" notifications become read once the record has been
 * decided, so nobody is left with a notification for something that no
 * longer waits for them:
 *  - the Program Leader decides an approval (any type, LIB included): every
 *    Program Leader's unread notification pointing to that approval;
 *  - the Research Assistant enters the check of an older expense: the
 *    project's Project Leaders' and Finance/Admin's "waiting" notifications
 *    for that expense.
 * Matching happens in PHP (no JSON SQL), like ProjectLeaderService. A
 * failure is reported and never undoes the decision.
 */
class WaitingNotifications
{
    /** Decision events tell someone the outcome; they are never "waiting". */
    private const DECISION_EVENTS = ['approved', 'returned', 'rejected', 'verified', 'withdrawn'];

    /** Events of the old expense workflow that waited for the Project Leader or Finance/Admin. */
    private const WAITING_EVENTS = ['submitted', 'endorsed', 'leader_submitted', 'escalated', 'verification_blocked'];

    /** The record id key in the notification data, per record kind. */
    private const RECORD_KEYS = [
        'expense' => 'expense_id',
        'payroll' => 'payroll_batch_id',
        'purchase_request' => 'purchase_request_id',
    ];

    /** The Program Leader decided $approval: clear every Program Leader's notifications about it. */
    public static function approvalDecided(ApprovalRequest $approval): void
    {
        $payload = $approval->payload ?? [];
        // An escalated payroll or expense step: its "waiting" notifications
        // name the batch or expense (older ones carry no approval_id).
        $record = match (true) {
            $approval->type === 'payroll' && ! empty($payload['payroll_batch_id']) => ['payroll', (int) $payload['payroll_batch_id']],
            $approval->type === 'expense' && ! empty($payload['expense_id']) => ['expense', (int) $payload['expense_id']],
            default => null,
        };

        $leaderIds = User::query()
            ->whereHas('primaryRole', fn ($q) => $q->where('slug', 'program-leader'))
            ->pluck('id');

        self::markRead($leaderIds, function (array $data) use ($approval, $record) {
            if (in_array($data['event'] ?? null, self::DECISION_EVENTS, true)) {
                return false;
            }
            if ((int) ($data['approval_id'] ?? 0) === (int) $approval->id) {
                return true;
            }

            return $record !== null && self::pointsTo($data, ...$record);
        });
    }

    /**
     * An older record no longer waits for anyone (the Research Assistant
     * entered the check of an older expense): the project's Project Leaders'
     * and Finance/Admin's "waiting" notifications for it become read.
     */
    public static function recordSettled(string $kind, int $recordId, int $projectId): void
    {
        $userIds = ProjectUser::query()
            ->where('project_id', $projectId)
            ->whereHas('role', fn ($q) => $q->whereIn('slug', ['project-leader', 'finance-admin']))
            ->pluck('user_id')
            ->unique();

        self::markRead($userIds, fn (array $data) => in_array($data['event'] ?? null, self::WAITING_EVENTS, true)
            && self::pointsTo($data, $kind, $recordId));
    }

    private static function pointsTo(array $data, string $kind, int $recordId): bool
    {
        $key = self::RECORD_KEYS[$kind] ?? null;

        return $key !== null
            && ($data['kind'] ?? null) === $kind
            && (int) ($data[$key] ?? 0) === $recordId;
    }

    /** Mark as read the unread notifications of these users that $matches accepts. */
    private static function markRead(Collection $userIds, callable $matches): void
    {
        if ($userIds->isEmpty()) {
            return;
        }

        try {
            $ids = DatabaseNotification::query()
                ->whereNull('read_at')
                ->where('notifiable_type', (new User())->getMorphClass())
                ->whereIn('notifiable_id', $userIds->all())
                ->get(['id', 'data'])
                ->filter(fn (DatabaseNotification $n) => $matches(is_array($n->data) ? $n->data : []))
                ->pluck('id');

            if ($ids->isNotEmpty()) {
                DatabaseNotification::query()->whereIn('id', $ids->all())->update(['read_at' => now()]);
            }
        } catch (Throwable $exception) {
            report($exception);
        }
    }
}
