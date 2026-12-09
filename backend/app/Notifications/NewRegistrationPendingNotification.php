<?php

namespace App\Notifications;

use App\Models\User;
use App\Services\ProgramUserService;
use Illuminate\Bus\Queueable;
use Illuminate\Notifications\DatabaseNotification;
use Illuminate\Notifications\Messages\MailMessage;
use Illuminate\Notifications\Notification;

/**
 * Sent to every active Program Leader when someone submits Create account:
 * one in-app notification (the bell) plus the email. Once any Program Leader
 * approves or rejects the request, resolveFor() marks it done for all of them.
 */
class NewRegistrationPendingNotification extends Notification
{
    use Queueable;

    public function __construct(public User $user)
    {
    }

    public function via($notifiable): array
    {
        // Database first, so the bell entry is stored even if the mailer fails.
        return ['database', 'mail'];
    }

    public function toArray($notifiable): array
    {
        $unit = $this->user->college ?: 'No college/unit given';

        return [
            'kind' => 'registration',
            'event' => 'submitted',
            'title' => 'New account request',
            // The title already says "New account request": the body is "{name}, {college}".
            'message' => $this->user->name . ', ' . $unit,
            'link' => '/program-users?review=' . $this->user->id,
            'registration_user_id' => (int) $this->user->id,
        ];
    }

    public function toMail($notifiable): MailMessage
    {
        $frontendUrl = rtrim((string) (config('app.frontend_url') ?: config('app.url')), '/');

        // The mail template HTML-escapes each line ({{ }}); the applicant's
        // own text is also kept from turning into Markdown links or styling.
        return (new MailMessage)
            ->subject('New LIB Monitoring System registration pending approval')
            ->line('A new registration has been submitted and is awaiting review.')
            // The email passed email:rfc validation (no brackets), so it is left as is.
            ->line(self::plain($this->user->name) . ' (' . $this->user->email . ')')
            ->line($this->detailLine())
            ->action('Review the request', $frontendUrl . '/program-users?review=' . $this->user->id);
    }

    /**
     * The role the applicant chose on Create account. Older requests (made
     * before that field) have none and still show their position.
     */
    protected function detailLine(): string
    {
        $requested = ProgramUserService::requestedRolePayload($this->user);
        if ($requested !== null) {
            return 'Role on the project: ' . $requested['label'];
        }

        return 'Position: ' . ($this->user->position ? self::plain($this->user->position) : 'Not specified');
    }

    /**
     * Backslash-escape the Markdown characters that could build a link,
     * image, heading, code or emphasis. "<" and ">" are left to the
     * template's HTML escaping.
     */
    public static function plain(?string $text): string
    {
        return preg_replace('/([\\\\`*_\[\]#])/', '\\\\$1', (string) $text);
    }

    /** Mark this applicant's request notification as done for every Program Leader. */
    public static function resolveFor(User $applicant): void
    {
        DatabaseNotification::query()
            ->where('type', self::class)
            ->whereNull('read_at')
            ->where('data->registration_user_id', (int) $applicant->id)
            ->update(['read_at' => now()]);
    }
}
