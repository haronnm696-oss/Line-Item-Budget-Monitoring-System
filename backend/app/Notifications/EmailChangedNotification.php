<?php

namespace App\Notifications;

use App\Services\ProgramUserService;
use Illuminate\Bus\Queueable;
use Illuminate\Notifications\Messages\MailMessage;
use Illuminate\Notifications\Notification;

/**
 * Short email notice sent to BOTH the old and the new address when the
 * Program Leader changes a user's sign-in email (Edit details). Mail only:
 * it is routed to an address, not to a stored user.
 */
class EmailChangedNotification extends Notification
{
    use Queueable;

    public function __construct(public string $name, public string $newEmail)
    {
    }

    public function via($notifiable): array
    {
        return ['mail'];
    }

    public function toMail($notifiable): MailMessage
    {
        return (new MailMessage)
            ->subject('LIB Monitoring System: sign-in email changed')
            ->greeting('Hello ' . $this->name . ',')
            ->line(ProgramUserService::EMAIL_CHANGED_NOTICE)
            ->line('Sign in with: ' . $this->newEmail)
            ->line('If you did not expect this change, contact the Program Leader.');
    }
}
