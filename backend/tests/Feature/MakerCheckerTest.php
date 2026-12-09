<?php

namespace Tests\Feature;

use App\Models\ApprovalRequest;
use App\Models\Project;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

class MakerCheckerTest extends TestCase
{
    use RefreshDatabase;

    public function test_a_program_leader_cannot_approve_a_request_they_created(): void
    {
        $leader = $this->userWithRole('program-leader');

        $project = Project::create([
            'code' => 'MOST-RD-2026-099',
            'title' => 'Maker checker project',
            'total_approved_budget' => 1000000,
            'start_date' => '2026-01-01',
            'end_date' => '2026-12-31',
            'status' => 'ongoing',
        ]);

        $approval = ApprovalRequest::create([
            'project_id' => $project->id,
            'type' => 'budget_realignment',
            'title' => 'Self-created realignment',
            'justification' => 'Supplies savings are needed to cover additional travel for data collection.',
            'amount' => 10000,
            'requested_by' => $leader->id,
            'status' => 'pending',
        ]);

        $this->actingAs($leader)
            ->postJson("/api/program/approvals/{$approval->id}/decision", [
                'decision' => 'approved',
                'remarks' => 'Trying to self-approve.',
            ])
            ->assertForbidden()
            ->assertJsonPath('message', 'You cannot approve or reject a request you created.');

        $this->assertSame('pending', $approval->fresh()->status);

        // The legacy decision route was removed; decisions go through the
        // Program Leader endpoint above only.
        $this->actingAs($leader)
            ->patchJson("/api/approvals/{$approval->id}/approve")
            ->assertNotFound();

        $this->assertSame('pending', $approval->fresh()->status);
    }

    public function test_a_finance_admin_cannot_verify_an_expense_they_created(): void
    {
        $finance = $this->userWithRole('finance-admin');
        $project = Project::create([
            'code' => 'MOST-RD-2026-098',
            'title' => 'Finance maker checker project',
            'total_approved_budget' => 500000,
            'start_date' => '2026-01-01',
            'end_date' => '2026-12-31',
            'status' => 'ongoing',
        ]);

        $category = \App\Models\LibCategory::create([
            'project_id' => $project->id,
            'category_type' => 'MOOE',
            'line_item_name' => 'Field travel',
            'allocated_amount' => 100000,
        ]);

        // Assigned to the project, so the maker-checker rule (not project
        // scoping) is what refuses the verification.
        \App\Models\ProjectUser::create([
            'project_id' => $project->id,
            'user_id' => $finance->id,
            'role_id' => Role::where('slug', 'finance-admin')->value('id'),
            'assigned_at' => now(),
        ]);

        $expense = \App\Models\Expense::create([
            'project_id' => $project->id,
            'lib_category_id' => $category->id,
            'recorded_by' => $finance->id,
            'description' => 'Self-created expense',
            'amount' => 5000,
            'expense_date' => '2026-10-01',
            'status' => 'pending',
            'workflow_status' => 'submitted',
        ]);

        // Expenses are no longer verified: an older one is paid when a
        // Research Assistant enters its check, never by the one who recorded it.
        $this->assertContains($this->actingAs($finance)->patchJson("/api/expenses/{$expense->id}/verify")->status(), [404, 405]);
        $this->postJson("/api/expenses/{$expense->id}/enter-check", ['check_no' => '1', 'date_issued' => '2026-10-02'])
            ->assertForbidden()
            ->assertJsonPath('message', 'Only a Research Assistant of this project can enter the check.');

        $this->assertSame('pending', $expense->fresh()->status);
    }

    private function userWithRole(string $slug): User
    {
        $role = Role::where('slug', $slug)->firstOrFail();

        return User::create([
            'name' => ucfirst($slug) . ' User',
            'email' => $slug . '.' . uniqid() . '@msumain.edu.ph',
            'password' => Hash::make('password123'),
            'role_id' => $role->id,
            'is_active' => true,
        ]);
    }
}
