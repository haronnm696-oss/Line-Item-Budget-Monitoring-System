<?php

namespace App\Services;

use App\Models\AuditTrail;
use App\Models\User;
use App\Notifications\NewRegistrationPendingNotification;
use App\Notifications\RegistrationAttemptNotification;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Notification;

/**
 * Create account, after the generic "Request received" response has gone
 * out (AuthController::register). The applicant sees the same answer in
 * every case; what happens depends on who already uses the address:
 *
 *  - nobody: a new pending account; every active Program Leader is notified.
 *  - a REJECTED registration: it is reopened with the new details and
 *    password, back to pending; Program Leaders are notified like a new
 *    request; one "registration_resubmitted" audit entry.
 *  - an account or a pending request: nothing is saved; that address gets
 *    one RegistrationAttemptNotification.
 *
 * The per-email rate limit is applied before this runs, so the notice
 * cannot be used to flood an inbox.
 */
class RegistrationService
{
    public const CREATED = 'created';
    public const RESUBMITTED = 'resubmitted';
    public const NOTIFIED = 'notified';

    /** Logged on a resubmission (old and new). Never the password. */
    public const RESUBMIT_FIELDS = [
        'name', 'first_name', 'middle_name', 'last_name', 'position', 'requested_role_id', 'college', 'department', 'contact_number',
        'registration_rejected_at', 'registration_rejection_reason', 'registration_reviewed_by',
    ];

    /**
     * @param string $email lowercased, validated
     * @param array{name: string, first_name: string, middle_name: ?string, last_name: string, password: string, contact_number: ?string, college: ?string, department: ?string, position: null, requested_role_id: int} $fields
     *        password is already hashed
     */
    public function submit(string $email, array $fields): string
    {
        try {
            [$outcome, $user] = DB::transaction(function () use ($email, $fields) {
                $existing = User::query()
                    ->whereRaw('LOWER(email) = ?', [$email])
                    ->lockForUpdate()
                    ->first();

                if (! $existing) {
                    return [self::CREATED, User::create($fields + [
                        'email' => $email,
                        'role_id' => null,
                        'email_verified_at' => now(),
                        'is_active' => false,
                    ])];
                }

                if ($existing->role_id === null && $existing->registration_rejected_at !== null) {
                    return [self::RESUBMITTED, $this->reopen($existing, $fields)];
                }

                return [self::NOTIFIED, $existing];
            });
        } catch (QueryException $e) {
            // Two requests for one new address at the same moment: the unique
            // index refuses the second, which is then a taken address.
            $duplicate = (string) $e->getCode() === '23000' || str_contains($e->getMessage(), 'UNIQUE');
            $user = $duplicate ? User::query()->whereRaw('LOWER(email) = ?', [$email])->first() : null;
            if (! $user) {
                throw $e;
            }
            $outcome = self::NOTIFIED;
        }

        if ($outcome === self::NOTIFIED) {
            $this->send($user, new RegistrationAttemptNotification(), 'Registration attempt notice could not be sent.');
        } else {
            $this->notifyProgramLeaders($user);
        }

        return $outcome;
    }

    /** Back to pending with the new details; one explicit audit entry (observers muted). */
    protected function reopen(User $rejected, array $fields): User
    {
        return AuditLogger::muted(function () use ($rejected, $fields) {
            $old = $rejected->only(self::RESUBMIT_FIELDS);

            $rejected->update($fields + [
                'role_id' => null,
                'is_active' => false,
                'registration_rejected_at' => null,
                'registration_rejection_reason' => null,
                'registration_reviewed_by' => null,
                'email_verified_at' => now(),
            ]);

            AuditTrail::record($rejected, 'registration_resubmitted', $rejected, $old, $rejected->fresh()->only(self::RESUBMIT_FIELDS));

            return $rejected->fresh();
        });
    }

    /** One bell entry and email per active Program Leader; a mailer failure never stops the others. */
    protected function notifyProgramLeaders(User $applicant): void
    {
        $programLeaders = User::query()
            ->where('is_active', true)
            ->whereHas('primaryRole', fn ($query) => $query->where('slug', 'program-leader'))
            ->get();

        foreach ($programLeaders as $programLeader) {
            $this->send($programLeader, new NewRegistrationPendingNotification($applicant), 'New registration notification could not be sent.', [
                'applicant_id' => $applicant->id,
            ]);
        }
    }

    protected function send(User $to, \Illuminate\Notifications\Notification $notification, string $message, array $context = []): void
    {
        try {
            Notification::send($to, $notification);
        } catch (\Throwable $e) {
            Log::warning($message, $context + ['user_id' => $to->id, 'error' => $e->getMessage()]);
        }
    }
}
