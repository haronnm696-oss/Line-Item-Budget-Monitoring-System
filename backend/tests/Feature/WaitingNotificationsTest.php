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
 * the Project Leader's for an expense they approved or returned. Other
 * notifications stay unread.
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

    public function test_approving_or_returning_an_expense_marks_the_project_leaders_notification_read(): void
    {
        $approved = $this->expenseIn('draft');
        $returned = $this->expenseIn('draft');
        $this->actingAs($this->assistant)->postJson("/api/expenses/{$approved->id}/submit")->assertOk();
        $this->actingAs($this->assistant)->postJson("/api/expenses/{$returned->id}/submit")->assertOk();
        $this->assertSame(1, $this->unread($this->projectLeader, 'expense_id', $approved->id));
        $this->assertSame(1, $this->unread($this->projectLeader, 'expense_id', $returned->id));

        $this->actingAs($this->projectLeader)->postJson("/api/expenses/{$approved->id}/endorse")->assertOk();
        $this->assertSame(0, $this->unread($this->projectLeader, 'expense_id', $approved->id));
        $this->assertSame(1, $this->unread($this->projectLeader, 'expense_id', $returned->id), 'the other one still waits');

        $this->actingAs($this->projectLeader)->postJson("/api/expenses/{$returned->id}/return", ['reason' => 'Wrong line item.'])->assertOk();
        $this->assertSame(0, $this->unread($this->projectLeader, 'expense_id', $returned->id));
        // The encoder's "returned" notice is unread.
        $this->assertSame(1, $this->unread($this->assistant, 'expense_id', $returned->id));
    }

    // Purchase requests and payroll are no longer approved by anyone (document
    // routing); RoutingConversionTest marks their old waiting notices read.
}
