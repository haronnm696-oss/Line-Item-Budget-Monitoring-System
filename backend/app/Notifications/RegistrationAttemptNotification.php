<?php

namespace App\Notifications;

use Illuminate\Bus\Queueable;
use Illuminate\Notifications\Messages\MailMessage;
use Illuminate\Notifications\Notification;

/**
 * Create account was submitted with the address of an existing account or
 * pending request. Nothing was saved; this one email goes to that address
 * only (RegistrationService). It carries no text from the new submission,
 * so nothing an attacker typed reaches the inbox.
 */
class RegistrationAttemptNotification extends Notification
{
    use Queueable;

    public const LINE = 'Someone tried to request access with this email. If this was you, you already have an account or a pending request — sign in or reset your password.';

    public function via($notifiable): array
    {
        return ['mail'];
    }

    public function toMail($notifiable): MailMessage
    {
        $frontendUrl = rtrim((string) (config('app.frontend_url') ?: config('app.url')), '/');

        return (new MailMessage)
            ->subject('Access request for your LIB Monitoring System email')
            ->line(self::LINE)
            ->action('Sign in', $frontendUrl . '/login')
            ->line('If this was not you, you can ignore this email. Nothing was changed.');
    }
}
