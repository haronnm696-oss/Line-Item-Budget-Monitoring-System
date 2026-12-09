<?php

namespace Tests\Feature;

use App\Models\ApprovalRequest;
use App\Models\LibCategory;
use App\Models\Project;
use App\Models\ProjectTranche;
use App\Models\User;
use App\Notifications\WorkflowNotification;
use App\Services\AuditLogger;
use App\Services\LibApprovalService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Storage;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * Once a record is decided, the "waiting for you" notifications about it
 * become read (App\Support\WaitingNotifications): every Program Leader's
 * for an approval the Program Leader decided (any type, LIB included), and
 * the Project Leader's and Finance/Admin's for an older expense whose check
 * the Research Assistant entered. Other notifications stay unread.
 */
class WaitingNotificationsTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    private User $programLeader2;
    private ProjectTranche $tranche;
    private LibCategory $ps;

    protected function setUp(): void
    {
        parent::setUp();
        config(['documents.disk' => 'local']);
        Storage::fake('local');
        $this->buildWorkflowFixtures();
        $this->releaseFunds(); // funder spending starts after a release
        [$this->programLeader2, $this->tranche, $this->ps] = AuditLogger::muted(fn () => [
            $this->makePerson('program-leader'),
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

    /** Unread notifications of a user about one approval / record. */
    private function unread(User $user, string $key, int $id): int
    {
        return $user->fresh()->unreadNotifications()->get()
            ->filter(fn ($n) => (int) ($n->data[$key] ?? 0) === $id)
            ->count();
    }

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

    // ------------------------------------------------------------ Program Leader decisions

    public function test_approving_a_request_marks_every_program_leaders_notification_about_it_read(): void
    {
        $id = $this->fundRelease();
        $this->assertSame(1, $this->unread($this->programLeader, 'approval_id', $id));
        $this->assertSame(1, $this->unread($this->programLeader2, 'approval_id', $id));

        // Another notification of the Program Leader, about something else.
        $this->programLeader->notify(new WorkflowNotification([
            'kind' => 'budget_request', 'event' => 'requested', 'title' => 'Other', 'message' => 'Other',
            'approval_id' => $id + 1000, 'link' => '/program-approvals',
        ]));

        $this->decide($id, 'approved', $this->programLeader);

        $this->assertSame(0, $this->unread($this->programLeader, 'approval_id', $id));
        $this->assertSame(0, $this->unread($this->programLeader2, 'approval_id', $id));
        $this->assertSame(1, $this->unread($this->programLeader, 'approval_id', $id + 1000), 'unrelated stays unread');
        // The Project Leader's decision notice is new and unread.
        $this->assertSame(1, $this->unread($this->projectLeader, 'approval_id', $id));
    }

    public function test_returning_a_request_marks_them_read_too(): void
    {
        $id = $this->fundRelease();

        $this->decide($id, 'rejected', $this->programLeader2);

        $this->assertSame(0, $this->unread($this->programLeader, 'approval_id', $id));
        $this->assertSame(0, $this->unread($this->programLeader2, 'approval_id', $id));
    }

    public function test_deciding_a_lib_marks_the_program_leaders_lib_notifications_read(): void
    {
        // Supplies 500,000 + salaries 900,000: grant and budget both 1,400,000.
        AuditLogger::muted(fn () => $this->project->update([
            'lib_status' => Project::LIB_DRAFT, 'funding_agency_amount' => 1400000, 'total_approved_budget' => 1400000,
        ]));
        $this->actingAs($this->projectLeader)->postJson("/api/projects/{$this->project->id}/lib/submit")->assertOk();
        $approval = ApprovalRequest::where('project_id', $this->project->id)->where('type', LibApprovalService::TYPE)->latest('id')->firstOrFail();
        $this->assertSame(1, $this->unread($this->programLeader, 'approval_id', $approval->id));
        $this->assertSame(1, $this->unread($this->programLeader2, 'approval_id', $approval->id));

        $this->decide($approval->id, 'rejected', $this->programLeader);

        $this->assertSame(0, $this->unread($this->programLeader, 'approval_id', $approval->id));
        $this->assertSame(0, $this->unread($this->programLeader2, 'approval_id', $approval->id));
        $this->assertSame(1, $this->unread($this->projectLeader, 'approval_id', $approval->id), 'LIB returned notice');
    }

    // ------------------------------------------------------------ Project Leader steps

    // ------------------------------------------------------------ Older expenses

    public function test_entering_the_check_marks_the_old_waiting_notices_about_the_expense_read(): void
    {
        $paid = $this->expenseIn('endorsed');
        $other = $this->expenseIn('submitted');
        $waiting = fn (User $user, string $event, $expense) => $user->notify(new WorkflowNotification([
            'kind' => 'expense', 'event' => $event, 'title' => 'Waiting', 'message' => 'Waiting', 'expense_id' => $expense->id, 'link' => '/disbursements',
        ]));
        $waiting($this->projectLeader, 'submitted', $paid);
        $waiting($this->finance, 'endorsed', $paid);
        $waiting($this->projectLeader, 'submitted', $other);
        $waiting($this->assistant, 'returned', $paid); // a decision notice, not "waiting"

        $this->actingAs($this->assistant)->postJson("/api/expenses/{$paid->id}/enter-check", ['check_no' => '0001234', 'date_issued' => '2026-11-20'])->assertOk();

        $old = fn (User $user, $expense) => $user->fresh()->unreadNotifications()->get()
            ->filter(fn ($n) => (int) ($n->data['expense_id'] ?? 0) === $expense->id && ($n->data['event'] ?? null) !== 'check_issued')->count();
        $this->assertSame(0, $old($this->projectLeader, $paid));
        $this->assertSame(0, $old($this->finance, $paid));
        $this->assertSame(1, $old($this->projectLeader, $other), 'the other one still waits');
        $this->assertSame(1, $old($this->assistant, $paid), 'decision notices stay unread');
        // The new "check issued" notice is unread.
        $this->assertSame(1, $this->unread($this->projectLeader, 'expense_id', $paid->id));
    }

    // Purchase requests and payroll are no longer approved by anyone (document
    // routing); RoutingConversionTest marks their old waiting notices read.
}
