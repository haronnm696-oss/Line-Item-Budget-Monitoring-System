<?php

namespace App\Notifications;

use App\Models\ApprovalRequest;
use App\Models\PayrollBatch;
use App\Models\Project;
use Illuminate\Notifications\Messages\MailMessage;
use Illuminate\Notifications\Notification;

/**
 * In-app notification for a hand-off on payroll, purchase requests and
 * budget requests (stored in the notifications table). The data carries at
 * least kind, event, title, message and link, like ExpenseWorkflowNotification.
 *
 * Opt-in email: with 'email' => true in the data it is also mailed (only
 * Program Leader approvals and their decisions use this). The database
 * channel always comes first, so the in-app notice is stored even when the
 * mail fails. The 'email' flag itself is not stored.
 */
class WorkflowNotification extends Notification
{
    public function __construct(private array $data)
    {
    }

    public function via($notifiable): array
    {
        return $this->wantsMail($notifiable) ? ['database', 'mail'] : ['database'];
    }

    /** Opted in, and the recipient is active with an email address. */
    public function wantsMail($notifiable): bool
    {
        return ($this->data['email'] ?? false) === true
            && trim((string) ($notifiable->email ?? '')) !== ''
            && ($notifiable->is_active ?? true);
    }

    public function toArray($notifiable): array
    {
        $data = $this->data;
        unset($data['email']);

        // The recipient's role on that project: the bell opens the right
        // workspace (one account can hold different roles on different projects).
        if (! empty($data['project_id']) && ! isset($data['role']) && $notifiable instanceof \App\Models\User) {
            $data['role'] = $notifiable->roleOn((int) $data['project_id']);
        }

        return $data;
    }

    public function toMail($notifiable): MailMessage
    {
        $base = rtrim((string) (config('app.frontend_url') ?: config('app.url')), '/');
        $title = (string) ($this->data['title'] ?? 'Update');

        $mail = (new MailMessage)
            ->subject('[LIB] ' . $title)
            ->line((string) ($this->data['message'] ?? ''));

        if ($project = $this->projectLine()) {
            $mail->line('Project: ' . $project);
        }
        if (($amount = $this->amount()) !== null) {
            $mail->line('Amount: ₱' . number_format($amount, 2));
        }

        return $mail->action('Open in the LIB Monitoring System', $base . '/' . ltrim((string) ($this->data['link'] ?? ''), '/'));
    }

    /** "<code> – <title>", or just the title when the project has no code. */
    private function projectLine(): ?string
    {
        $project = isset($this->data['project_id']) ? Project::find($this->data['project_id']) : null;
        $title = $project?->title ?? ($this->data['project'] ?? null);
        if (! $title) {
            return null;
        }
        $code = trim((string) ($project?->code ?? ''));

        return $code !== '' ? "{$code} – {$title}" : $title;
    }

    /** The approval request's amount, else the payroll batch's gross pay. */
    private function amount(): ?float
    {
        if (! empty($this->data['approval_id'])) {
            $amount = ApprovalRequest::whereKey($this->data['approval_id'])->value('amount');
            if ($amount !== null) {
                return (float) $amount;
            }
        }
        if (! empty($this->data['payroll_batch_id']) && ($batch = PayrollBatch::find($this->data['payroll_batch_id']))) {
            return round((float) $batch->rows()->sum('gross_pay'), 2);
        }

        return null;
    }
}
