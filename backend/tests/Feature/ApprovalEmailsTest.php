<?php

namespace Tests\Feature;

use App\Models\ApprovalRequest;
use App\Models\LibCategory;
use App\Models\PayrollBatch;
use App\Models\Project;
use App\Models\ProjectTranche;
use App\Models\User;
use App\Notifications\ExpenseWorkflowNotification;
use App\Notifications\WorkflowNotification;
use App\Services\AuditLogger;
use App\Services\LibApprovalService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Log\Events\MessageLogged;
use Illuminate\Notifications\ChannelManager;
use Illuminate\Notifications\Messages\MailMessage;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Notification;
use Illuminate\Support\Facades\Storage;
use RuntimeException;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * Approval emails: the Program Leader is emailed when something new waits on
 * their Approvals page (Form B, fund release, realignment, liquidation,
 * escalated payroll), and the requester when the Program Leader approves or
 * returns it. Every other hand-off stays in-app only. A mail failure never
 * loses the in-app notice, never stops another recipient, never undoes the
 * approval.
 */
class ApprovalEmailsTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    private ProjectTranche $tranche;
    private LibCategory $ps;

    protected function setUp(): void
    {
        parent::setUp();
        config(['documents.disk' => 'local', 'app.frontend_url' => 'https://lib.example.test']);
        Storage::fake('local');
        $this->buildWorkflowFixtures();
        $this->releaseFunds();
        [$this->tranche, $this->ps] = AuditLogger::muted(fn () => [
            ProjectTranche::create([
                'project_id' => $this->project->id, 'sequence' => 1, 'name' => 'First tranche',
                'amount' => 250000, 'status' => 'due', 'planned_release_date' => '2026-12-01',
            ]),
            LibCategory::create([
                'project_id' => $this->project->id, 'category_type' => 'PS',
                'line_item_name' => 'Salaries of project staff', 'allocated_amount' => 900000,
            ]),
        ]);
    }

    // ------------------------------------------------------------ A. to the Program Leader

    public function test_a_new_fund_release_emails_the_program_leader(): void
    {
        Notification::fake();
        $id = $this->fundRelease();

        $mail = $this->mailTo($this->programLeader, 'budget_request', 'requested');
        $this->assertSame('[LIB] New budget request', $mail->subject);
        $text = $this->text($mail);
        $this->assertStringContainsString('WF-001 – Workflow project', $text);
        $this->assertStringContainsString('Amount: ₱250,000.00', $text);
        $this->assertSame('Open in the LIB Monitoring System', $mail->actionText);
        $this->assertSame("https://lib.example.test/program-approvals?project={$this->project->id}", $mail->actionUrl);
        // Not to the maker.
        $this->assertNoMail($this->projectLeader);
        $this->assertNotNull(ApprovalRequest::find($id));
    }

    public function test_a_new_realignment_and_liquidation_email_the_program_leader(): void
    {
        Notification::fake();
        $this->actingAs($this->projectLeader)->postJson("/api/projects/{$this->project->id}/budget-requests", [
            'type' => 'realignment', 'from_lib_category_id' => $this->lineItem->id, 'to_lib_category_id' => $this->ps->id,
            'amount' => 1000, 'justification' => 'Move a little.',
        ])->assertCreated();
        $this->assertSame('[LIB] New budget request', $this->mailTo($this->programLeader, 'budget_request', 'requested')->subject);

        Notification::fake();
        $released = ProjectTranche::where('project_id', $this->project->id)->where('status', 'released')->value('id');
        $this->post("/api/projects/{$this->project->id}/budget-requests", [
            'type' => 'liquidation', 'amount' => 1000, 'project_tranche_id' => $released,
            'justification' => 'Liquidation of the first release.',
            'files' => [$this->uniqueUpload('liquidation.pdf', 50)],
        ], ['Accept' => 'application/json'])->assertCreated();
        $this->assertSame('[LIB] New budget request', $this->mailTo($this->programLeader, 'budget_request', 'requested')->subject);
    }

    public function test_a_resubmitted_budget_request_emails_the_program_leader(): void
    {
        $id = $this->fundRelease();
        $this->decide($id, 'rejected', $this->programLeader);

        Notification::fake();
        $this->actingAs($this->projectLeader)->postJson("/api/budget-requests/{$id}/resubmit", [
            'project_tranche_id' => $this->tranche->id, 'justification' => 'Fixed.',
        ])->assertOk();

        $this->assertSame('[LIB] Budget request resubmitted', $this->mailTo($this->programLeader, 'budget_request', 'resubmitted')->subject);
    }

    public function test_a_submitted_form_b_emails_the_program_leader(): void
    {
        $this->draftLib();
        Notification::fake();

        $this->actingAs($this->projectLeader)->postJson("/api/projects/{$this->project->id}/lib/submit")->assertOk();

        $mail = $this->mailTo($this->programLeader, 'lib_approval', 'requested');
        $this->assertSame('[LIB] LIB submitted for approval', $mail->subject);
        $this->assertStringContainsString('Amount: ₱1,400,000.00', $this->text($mail));
    }

    public function test_a_payroll_with_the_project_leaders_pay_emails_the_program_leader_only(): void
    {
        $this->setHonorarium($this->researcher, 30000);
        $this->setHonorarium($this->projectLeader, 45000);
        Notification::fake();

        $this->submittedBatch();

        $mail = $this->mailTo($this->programLeader, 'payroll', 'submitted');
        $this->assertSame('[LIB] Payroll waiting for your approval', $mail->subject);
        $this->assertStringContainsString('Amount: ₱75,000.00', $this->text($mail));
        // The paid Project Leader is told in-app only.
        $this->assertInAppOnly($this->projectLeader, 'payroll', 'escalated');
    }

    public function test_a_payroll_verify_escalation_emails_the_program_leader(): void
    {
        $this->setHonorarium($this->finance, 28000);
        $this->setHonorarium($this->finance2, 27000);
        $batch = $this->submittedBatch();
        Notification::fake();

        $this->actingAs($this->projectLeader)->postJson("/api/payroll-batches/{$batch->id}/endorse")->assertOk();

        $this->assertSame('[LIB] Payroll waiting for your verification', $this->mailTo($this->programLeader, 'payroll', 'endorsed')->subject);
    }

    // ------------------------------------------------------------ B. to the requester

    public function test_the_requester_is_emailed_when_a_budget_request_is_approved_or_returned(): void
    {
        $id = $this->fundRelease();
        Notification::fake();
        $this->decide($id, 'approved', $this->programLeader);
        $this->assertSame('[LIB] Budget request approved', $this->mailTo($this->projectLeader, 'budget_request', 'approved')->subject);
        $this->assertNoMail($this->programLeader);

        $this->actingAs($this->projectLeader)->postJson("/api/projects/{$this->project->id}/budget-requests", [
            'type' => 'realignment', 'from_lib_category_id' => $this->lineItem->id, 'to_lib_category_id' => $this->ps->id,
            'amount' => 1000, 'justification' => 'Move a little.',
        ])->assertCreated();
        $second = ApprovalRequest::where('type', 'budget_realignment')->latest('id')->value('id');
        Notification::fake();
        $this->actingAs($this->programLeader)
            ->postJson("/api/program/approvals/{$second}/decision", ['decision' => 'rejected', 'remarks' => 'Attach the quotation.'])
            ->assertOk();

        $mail = $this->mailTo($this->projectLeader, 'budget_request', 'returned');
        $this->assertSame('[LIB] Budget request returned', $mail->subject);
        $this->assertStringContainsString('Reason: Attach the quotation.', $this->text($mail));
        $this->assertSame("https://lib.example.test/my-requests?project={$this->project->id}&request={$second}", $mail->actionUrl);
    }

    public function test_the_project_leader_is_emailed_when_the_form_b_is_approved_or_returned(): void
    {
        $this->draftLib();
        $this->actingAs($this->projectLeader)->postJson("/api/projects/{$this->project->id}/lib/submit")->assertOk();
        $approval = $this->libApproval();

        Notification::fake();
        $this->decide($approval->id, 'rejected', $this->programLeader);
        $this->assertSame('[LIB] LIB returned', $this->mailTo($this->projectLeader, 'lib_approval', 'returned')->subject);

        $this->actingAs($this->projectLeader)->postJson("/api/projects/{$this->project->id}/lib/submit")->assertOk();
        Notification::fake();
        $this->decide($this->libApproval()->id, 'approved', $this->programLeader);
        $this->assertSame('[LIB] LIB approved', $this->mailTo($this->projectLeader, 'lib_approval', 'approved')->subject);
    }

    public function test_the_submitter_is_emailed_when_the_program_leader_returns_an_escalated_payroll(): void
    {
        $this->setHonorarium($this->researcher, 30000);
        $this->setHonorarium($this->projectLeader, 45000);
        $batch = $this->submittedBatch();
        Notification::fake();

        $this->actingAs($this->programLeader)
            ->postJson("/api/program/approvals/{$batch->approval_request_id}/decision", ['decision' => 'rejected', 'remarks' => 'Rate is above the LIB.'])
            ->assertOk();

        $this->assertSame('[LIB] Payroll returned to you', $this->mailTo($this->assistant, 'payroll', 'returned')->subject);
    }

    public function test_the_submitter_is_emailed_when_the_program_leader_verifies_a_payroll(): void
    {
        $this->setHonorarium($this->finance, 28000);
        $this->setHonorarium($this->finance2, 27000);
        $batch = $this->submittedBatch();
        $this->actingAs($this->projectLeader)->postJson("/api/payroll-batches/{$batch->id}/endorse")->assertOk();
        Notification::fake();

        $this->decide((int) $batch->fresh()->approval_request_id, 'approved', $this->programLeader);

        $this->assertSame('[LIB] Payroll verified', $this->mailTo($this->assistant, 'payroll', 'verified')->subject);
    }

    // ------------------------------------------------------------ in-app only

    public function test_other_hand_offs_send_no_email(): void
    {
        Notification::fake();

        // RA -> Project Leader: an expense.
        $expense = $this->expenseIn('draft');
        $this->actingAs($this->assistant)->postJson("/api/expenses/{$expense->id}/submit")->assertOk();
        Notification::assertSentTo($this->projectLeader, ExpenseWorkflowNotification::class, fn ($n, array $channels) => $channels === ['database']);

        // RA -> Project Leader -> Finance: a payroll (nobody escalated).
        $this->setHonorarium($this->researcher, 30000);
        $batch = $this->submittedBatch();
        $this->assertInAppOnly($this->projectLeader, 'payroll', 'submitted');
        $this->actingAs($this->projectLeader)->postJson("/api/payroll-batches/{$batch->id}/endorse")->assertOk();
        $this->assertInAppOnly($this->finance, 'payroll', 'endorsed');
        // Project Leader returns it: the RA is told in-app only.
        $this->actingAs($this->finance)->postJson("/api/payroll-batches/{$batch->id}/reject", ['reason' => 'Wrong month.'])->assertOk();
        $this->assertInAppOnly($this->assistant, 'payroll', 'rejected');

        foreach (User::all() as $user) {
            $this->assertNoMail($user);
        }
    }

    public function test_an_inactive_or_emailless_user_gets_no_email(): void
    {
        $notification = new WorkflowNotification(['title' => 'x', 'message' => 'y', 'link' => '/', 'email' => true]);

        $this->assertSame(['database', 'mail'], $notification->via($this->programLeader));
        $this->assertSame(['database'], $notification->via(new User(['email' => '', 'is_active' => true])));
        $inactive = new User(['email' => 'a@msumain.edu.ph']);
        $inactive->is_active = false;
        $this->assertSame(['database'], $notification->via($inactive));
        // The flag is not stored in the in-app notice.
        $this->assertArrayNotHasKey('email', $notification->toArray($this->programLeader));
        $this->assertSame(['database'], (new WorkflowNotification(['title' => 'x']))->via($this->programLeader));
    }

    // ------------------------------------------------------------ failures

    public function test_a_failing_mail_keeps_the_in_app_notice_reaches_the_other_leader_and_the_request_stands(): void
    {
        $second = AuditLogger::muted(fn () => $this->makePerson('program-leader'));
        $mailed = $this->failMailFor($this->programLeader->email);
        $logged = $this->captureErrors();

        $id = $this->fundRelease();

        $this->assertSame('pending', ApprovalRequest::find($id)->status);
        // Both in-app notices are stored, the failing one included.
        $this->assertCount(1, $this->programLeader->fresh()->notifications()->get());
        $this->assertCount(1, $second->fresh()->notifications()->get());
        // The other Program Leader's email still went out.
        $this->assertSame([$second->email], $mailed->sent);
        $this->assertTrue(collect($logged())->contains(fn ($m) => str_contains($m, 'Mail is down')), 'the failure is reported');
    }

    public function test_a_failing_mail_never_undoes_the_decision(): void
    {
        $this->failMailFor($this->projectLeader->email);
        $logged = $this->captureErrors();
        $id = $this->fundRelease();

        $this->decide($id, 'approved', $this->programLeader);

        $this->assertSame('approved', ApprovalRequest::find($id)->status);
        $notes = $this->projectLeader->fresh()->notifications()->get()->filter(fn ($n) => $n->data['event'] === 'approved');
        $this->assertCount(1, $notes);
        $this->assertTrue(collect($logged())->contains(fn ($m) => str_contains($m, 'Mail is down')));
    }

    // ------------------------------------------------------------ helpers

    private function fundRelease(): int
    {
        return $this->actingAs($this->projectLeader)
            ->postJson("/api/projects/{$this->project->id}/budget-requests", [
                'type' => 'fund_release', 'project_tranche_id' => $this->tranche->id,
                'justification' => 'Fieldwork starts in December.',
            ])->assertCreated()->json('budget_request.id');
    }

    private function decide(int $approvalId, string $decision, User $by): void
    {
        $this->actingAs($by)
            ->postJson("/api/program/approvals/{$approvalId}/decision", ['decision' => $decision, 'remarks' => 'Noted.'])
            ->assertOk();
    }

    /** Supplies 500,000 + salaries 900,000: grant and budget both 1,400,000. */
    private function draftLib(): void
    {
        AuditLogger::muted(fn () => $this->project->update([
            'lib_status' => Project::LIB_DRAFT, 'funding_agency_amount' => 1400000, 'total_approved_budget' => 1400000,
        ]));
    }

    private function libApproval(): ApprovalRequest
    {
        return ApprovalRequest::where('project_id', $this->project->id)->where('type', LibApprovalService::TYPE)->latest('id')->firstOrFail();
    }

    private function submittedBatch(string $month = '2026-11'): PayrollBatch
    {
        $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/payroll", ['month' => $month, 'lib_category_id' => $this->ps->id])
            ->assertCreated();
        [$year, $number] = array_map('intval', explode('-', $month));
        $batch = PayrollBatch::where('project_id', $this->project->id)->where('pay_year', $year)->where('pay_month', $number)->firstOrFail();
        $this->payrollFileFor($batch, $this->assistant);
        $this->postJson("/api/payroll-batches/{$batch->id}/submit")->assertOk();

        return $batch->fresh();
    }

    /** The one WorkflowNotification of this kind/event sent to $user by mail too; its mail. */
    private function mailTo(User $user, string $kind, string $event): MailMessage
    {
        $found = null;
        Notification::assertSentTo($user, WorkflowNotification::class, function (WorkflowNotification $n, array $channels) use ($user, $kind, $event, &$found) {
            $data = $n->toArray($user);
            if (($data['kind'] ?? null) !== $kind || ($data['event'] ?? null) !== $event) {
                return false;
            }
            $this->assertSame(['database', 'mail'], $channels, "{$kind} {$event}: in-app and email");
            $found = $n;

            return true;
        });

        return $found->toMail($user);
    }

    private function assertInAppOnly(User $user, string $kind, string $event): void
    {
        Notification::assertSentTo($user, WorkflowNotification::class, function (WorkflowNotification $n, array $channels) use ($user, $kind, $event) {
            $data = $n->toArray($user);

            return ($data['kind'] ?? null) === $kind && ($data['event'] ?? null) === $event && $channels === ['database'];
        });
    }

    private function assertNoMail(User $user): void
    {
        Notification::assertNotSentTo($user, WorkflowNotification::class, fn ($n, array $channels) => in_array('mail', $channels, true));
    }

    private function text(MailMessage $mail): string
    {
        return implode("\n", $mail->introLines);
    }

    /** A mail channel that throws for $email and records the others. */
    private function failMailFor(string $email): object
    {
        $channel = new class($email) {
            public array $sent = [];

            public function __construct(private string $failing)
            {
            }

            public function send($notifiable, $notification): void
            {
                if ($notifiable->email === $this->failing) {
                    throw new RuntimeException('Mail is down');
                }
                $notification->toMail($notifiable);
                $this->sent[] = $notifiable->email;
            }
        };
        $this->app->make(ChannelManager::class)->extend('mail', fn () => $channel);

        return $channel;
    }

    /** @return callable(): array<int, string> the error messages logged so far */
    private function captureErrors(): callable
    {
        $messages = [];
        Event::listen(MessageLogged::class, function (MessageLogged $event) use (&$messages) {
            if ($event->level === 'error') {
                $messages[] = $event->message;
            }
        });

        return function () use (&$messages) {
            return $messages;
        };
    }
}
