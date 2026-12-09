<?php

namespace Tests\Feature;

use App\Models\AuditTrail;
use App\Models\LibCategory;
use App\Models\PayrollBatch;
use App\Models\ProjectUser;
use App\Models\PurchaseRequest;
use App\Models\User;
use App\Services\AuditLogger;
use App\Services\PurchaseRequestService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Storage;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * One Project Leader per project: nothing waits for "another Project
 * Leader". Each item reaches its reviewer, and the maker never approves.
 */
class LeaderStepRoutingTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    private LibCategory $ps;

    protected function setUp(): void
    {
        parent::setUp();
        $this->buildWorkflowFixtures();
        $this->releaseFunds(); // funder spending starts after a release
        config(['documents.disk' => 'local']);
        Storage::fake('local');
        $this->ps = AuditLogger::muted(fn () => LibCategory::create([
            'project_id' => $this->project->id, 'category_type' => 'PS',
            'line_item_name' => 'Salaries of project staff', 'allocated_amount' => 900000,
        ]));
    }

    // ------------------------------------------------------------ expenses

    public function test_an_expense_recorded_by_the_project_leader_goes_straight_to_finance(): void
    {
        $expense = $this->expenseIn('draft', $this->projectLeader);

        $this->actingAs($this->projectLeader)->postJson("/api/expenses/{$expense->id}/submit")
            ->assertOk()->assertJsonPath('expense.workflow_status', 'endorsed');
        $this->assertNull($expense->fresh()->pl_reviewed_by);
        $this->assertSame(1, $this->finance->notifications()->count());

        // The maker never approves or verifies it.
        $this->postJson("/api/expenses/{$expense->id}/endorse")->assertForbidden();
        $this->postJson("/api/expenses/{$expense->id}/verify")->assertForbidden();

        $this->actingAs($this->finance)->postJson("/api/expenses/{$expense->id}/verify")
            ->assertOk()->assertJsonPath('expense.workflow_status', 'verified');
    }

    public function test_an_expense_by_a_leader_who_also_holds_an_encoder_role_skips_the_leader_step(): void
    {
        // Older data: the Project Leader also has a Research Assistant row.
        AuditLogger::muted(fn () => $this->assignTo($this->projectLeader, $this->project, 'research-assistant'));
        $expense = $this->expenseIn('draft', $this->projectLeader);

        $this->actingAs($this->projectLeader)->postJson("/api/expenses/{$expense->id}/submit")
            ->assertOk()->assertJsonPath('expense.workflow_status', 'endorsed')
            ->assertJsonPath('expense.workflow_label', 'Waiting for Finance/Admin verification');

        // Not in their own "waiting for you" queue.
        $this->getJson("/api/projects/{$this->project->id}/review-queue?tab=waiting&type=expense")
            ->assertOk()->assertJsonCount(0, 'items');

        $this->actingAs($this->finance)->postJson("/api/expenses/{$expense->id}/verify")->assertOk();
    }

    public function test_a_submitted_expense_whose_recorder_becomes_the_project_leader_moves_on_to_finance(): void
    {
        $expense = $this->expenseIn('submitted', $this->assistant);
        // The old Project Leader leaves; the assistant becomes the Project Leader.
        AuditLogger::muted(fn () => ProjectUser::where('user_id', $this->projectLeader->id)->delete());

        $this->actingAs($this->programLeader)
            ->patchJson("/api/program/users/{$this->assistant->id}/role", ['role' => 'project-leader'])
            ->assertOk();

        $expense->refresh();
        $this->assertSame('endorsed', $expense->workflow_status);
        $this->assertNull($expense->pl_reviewed_by);
        $this->assertDatabaseHas('audit_trails', ['action' => 'rerouted', 'model_type' => 'Expense', 'model_id' => $expense->id]);

        // The maker (now the Project Leader) cannot approve it; Finance/Admin verifies it.
        $this->actingAs($this->assistant->fresh())->postJson("/api/expenses/{$expense->id}/endorse")->assertForbidden();
        $this->actingAs($this->finance)->postJson("/api/expenses/{$expense->id}/verify")->assertOk();
    }

    // ------------------------------------------------------------ command

    public function test_the_reroute_command_moves_existing_stuck_expenses(): void
    {
        $expense = $this->expenseIn('submitted', $this->projectLeader);
        $other = $this->expenseIn('submitted', $this->assistant); // a normal one: stays with the Project Leader

        $this->artisan('workflow:reroute-leader-steps')
            ->expectsOutput('Dry run. Expenses: 1, expenses to the Program Leader to verify: 0.')
            ->assertSuccessful();
        $this->assertSame('submitted', $expense->fresh()->workflow_status);

        $this->artisan('workflow:reroute-leader-steps', ['--apply' => true, '--as' => $this->programLeader->email])
            ->assertSuccessful();

        $this->assertSame('endorsed', $expense->fresh()->workflow_status);
        $this->assertSame('submitted', $other->fresh()->workflow_status);
        $this->assertSame(1, AuditTrail::where('action', 'rerouted')->count());
    }

    // Purchase requests and payroll have no leader step any more (document
    // routing): DisbursementRoutingTest, PurchaseRequestTest, PayrollTest.
}
