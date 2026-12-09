<?php

namespace Tests\Feature;

use App\Models\Expense;
use App\Models\FundingAgency;
use App\Models\LibCategory;
use App\Models\Project;
use App\Models\ProjectUser;
use App\Models\Role;
use App\Models\User;
use App\Notifications\WorkflowNotification;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Notification;
use Tests\Feature\Concerns\GeneratesEmployeeIds;
use Tests\TestCase;

/**
 * One account, many projects, a role per project: a Project Leader on one
 * project can be a Researcher on another, with one login.
 */
class MultiProjectRolesTest extends TestCase
{
    use GeneratesEmployeeIds;
    use RefreshDatabase;

    private User $program;

    protected function setUp(): void
    {
        parent::setUp();
        Notification::fake();
        $this->program = $this->person('program-leader', 'Program Leader');
    }

    public function test_a_project_leader_account_can_be_assigned_as_researcher_on_another_project(): void
    {
        $person = $this->person('project-leader', 'Dr. Two Hats');
        $a = $this->project('RP-2026-101', 'Project A');
        $b = $this->project('RP-2026-104', 'Project B');
        $this->row($person, $a, 'project-leader');

        $this->actingAs($this->program)
            ->postJson('/api/program/assignments', ['user_id' => $person->id, 'project_id' => $b->id, 'role' => 'researcher'])
            ->assertCreated()
            ->assertJsonPath('message', 'Assigned to RP-2026-104 as Researcher.');

        $this->assertSame('project-leader', $person->fresh()->roleOn($a));
        $this->assertSame('researcher', $person->fresh()->roleOn($b));
        // The account role is untouched.
        $this->assertSame('project-leader', $person->fresh()->primaryRole->slug);

        // The audit entry names the project code and the role.
        $entry = \App\Models\AuditTrail::where('action', 'assignment_created')->latest('id')->first();
        $this->assertSame('Assigned to RP-2026-104 as Researcher', $entry->new_values['summary']);
        $this->assertSame('researcher', $entry->new_values['role']);
    }

    public function test_one_role_per_project_a_second_role_is_refused(): void
    {
        $person = $this->person('project-leader', 'Dr. Two Hats');
        $a = $this->project('RP-2026-101', 'Project A');
        $this->row($person, $a, 'project-leader');

        $this->actingAs($this->program)
            ->postJson('/api/program/assignments', ['user_id' => $person->id, 'project_id' => $a->id, 'role' => 'researcher'])
            ->assertStatus(422)
            ->assertJsonPath('message', 'Dr. Two Hats is already on RP-2026-101 as Project Leader. A person has one role per project.');

        $this->assertSame(1, ProjectUser::where('user_id', $person->id)->where('project_id', $a->id)->count());
    }

    public function test_project_leader_rule_one_active_project_led_at_a_time(): void
    {
        $person = $this->person('researcher', 'Leads Already');
        $a = $this->project('RP-2026-101', 'Project A');
        $b = $this->project('RP-2026-104', 'Project B');
        $this->row($person, $a, 'project-leader');

        $this->actingAs($this->program)
            ->postJson('/api/program/assignments', ['user_id' => $person->id, 'project_id' => $b->id, 'role' => 'project-leader'])
            ->assertStatus(422)
            ->assertJsonPath('message', 'Leads Already already leads RP-2026-101. A Project Leader leads one active project at a time.');

        // And a project keeps one Project Leader.
        $other = $this->person('project-leader', 'Other Leader');
        $this->actingAs($this->program)
            ->postJson('/api/program/assignments', ['user_id' => $other->id, 'project_id' => $a->id, 'role' => 'project-leader'])
            ->assertStatus(422);
        $this->assertNull($other->fresh()->roleOn($a));
    }

    public function test_only_the_program_leader_can_assign(): void
    {
        $person = $this->person('project-leader', 'Dr. Two Hats');
        $a = $this->project('RP-2026-101', 'Project A');
        $b = $this->project('RP-2026-104', 'Project B');
        $this->row($person, $a, 'project-leader');

        // Not on themselves, and not on anyone else.
        $this->actingAs($person)
            ->postJson('/api/program/assignments', ['user_id' => $person->id, 'project_id' => $b->id, 'role' => 'researcher'])
            ->assertForbidden();
        $colleague = $this->person('researcher', 'Colleague');
        $this->actingAs($person)
            ->postJson('/api/program/assignments', ['user_id' => $colleague->id, 'project_id' => $a->id, 'role' => 'researcher'])
            ->assertForbidden();

        $this->assertNull($person->fresh()->roleOn($b));
        $this->assertNull($colleague->fresh()->roleOn($a));
    }

    public function test_without_a_role_the_account_role_is_used(): void
    {
        $person = $this->person('finance-admin', 'Finance Person');
        $a = $this->project('RP-2026-101', 'Project A');

        $this->actingAs($this->program)
            ->postJson('/api/program/assignments', ['user_id' => $person->id, 'project_id' => $a->id])
            ->assertCreated();

        $this->assertSame('finance-admin', $person->fresh()->roleOn($a));
    }

    public function test_program_leader_role_is_not_offered_on_a_project(): void
    {
        $person = $this->person('researcher', 'Researcher');
        $a = $this->project('RP-2026-101', 'Project A');

        $this->actingAs($this->program)
            ->postJson('/api/program/assignments', ['user_id' => $person->id, 'project_id' => $a->id, 'role' => 'program-leader'])
            ->assertStatus(422)
            ->assertJsonValidationErrors('role');
    }

    public function test_me_lists_workspaces_with_the_role_on_each_project_and_past_ones_last(): void
    {
        $person = $this->person('project-leader', 'Dr. Two Hats');
        $done = $this->project('RP-2025-001', 'Finished Project', 'completed');
        $b = $this->project('RP-2026-104', 'Project B');
        $a = $this->project('RP-2026-101', 'Project A');
        $this->row($person, $done, 'project-leader');
        $this->row($person, $b, 'researcher');
        $this->row($person, $a, 'project-leader');

        $workspaces = $this->actingAs($person)->getJson('/api/me')->assertOk()->json('user.workspaces');

        $this->assertSame(
            [['RP-2026-101', 'project-leader', false], ['RP-2026-104', 'researcher', false], ['RP-2025-001', 'project-leader', true]],
            array_map(fn ($row) => [$row['code'], $row['role_slug'], $row['past']], $workspaces)
        );
        $this->assertSame(['project_id', 'code', 'title', 'status', 'role_slug', 'role_label', 'past'], array_keys($workspaces[0]));
        $this->assertSame('Researcher', $workspaces[1]['role_label']);
        $this->assertSame($b->id, $workspaces[1]['project_id']);

        // None for the Program Leader (program-wide).
        $this->assertSame([], $this->actingAs($this->program)->getJson('/api/me')->json('user.workspaces'));
    }

    public function test_a_project_leader_on_a_who_is_researcher_on_b_works_as_researcher_on_b(): void
    {
        $person = $this->person('project-leader', 'Dr. Two Hats');
        $a = $this->project('RP-2026-101', 'Project A');
        $b = $this->project('RP-2026-104', 'Project B');
        $c = $this->project('RP-2026-105', 'Project C');
        $this->row($person, $a, 'project-leader');
        $this->row($person, $b, 'researcher');
        $assistant = $this->person('research-assistant', 'Encoder');
        $this->row($assistant, $b, 'research-assistant');

        // Researcher pages of B open; the Project Leader pages of B do not.
        $this->actingAs($person)->getJson("/api/projects/{$b->id}/budget-summary")->assertOk();
        $this->actingAs($person)->getJson("/api/projects/{$b->id}/leader-overview")->assertForbidden();
        $this->actingAs($person)->getJson("/api/projects/{$a->id}/leader-overview")->assertOk();

        // No acting on B: an older expense waiting for its check.
        $line = LibCategory::create(['project_id' => $b->id, 'category_type' => 'MOOE', 'line_item_name' => 'Supplies', 'allocated_amount' => 50000]);
        $expense = Expense::create([
            'project_id' => $b->id, 'lib_category_id' => $line->id, 'recorded_by' => $assistant->id,
            'reference_no' => 'B-1', 'description' => 'Field survey forms', 'amount' => 1500,
            'expense_date' => '2026-06-01', 'status' => 'pending', 'workflow_status' => 'submitted',
        ]);
        $this->actingAs($person)
            ->postJson("/api/expenses/{$expense->id}/enter-check", ['check_no' => '5', 'date_issued' => '2026-06-02'])
            ->assertForbidden()
            ->assertJsonPath('message', 'Only a Research Assistant of this project can enter the check.');
        $this->assertSame('submitted', $expense->fresh()->workflow_status);

        // Program Leader decisions stay Program Leader-only.
        $this->actingAs($person)->getJson('/api/program/approvals')->assertForbidden();

        // A project they are not on: no data.
        $status = $this->actingAs($person)->getJson("/api/projects/{$c->id}/budget-summary")->status();
        $this->assertContains($status, [403, 404]);
        $status = $this->actingAs($person)->getJson("/api/projects/{$c->id}")->status();
        $this->assertContains($status, [403, 404]);

        // The audit log: A's entries (Project Leader there), never B's (Researcher there).
        $this->actingAs($person)->getJson("/api/audit?project_id={$a->id}")->assertOk();
        $this->actingAs($person)->getJson("/api/audit?project_id={$b->id}")->assertForbidden();
    }

    public function test_a_researcher_only_account_cannot_open_the_audit_log(): void
    {
        $person = $this->person('project-leader', 'Account Says Leader');
        $b = $this->project('RP-2026-104', 'Project B');
        $this->row($person, $b, 'researcher');

        // The account role alone gives no access: the project role decides.
        $this->actingAs($person)->getJson('/api/audit')->assertForbidden();
    }

    public function test_notifications_carry_the_project_code_and_the_role_on_that_project(): void
    {
        Notification::swap(new \Illuminate\Notifications\ChannelManager($this->app));
        $person = $this->person('project-leader', 'Dr. Two Hats');
        $a = $this->project('RP-2026-101', 'Project A');
        $b = $this->project('RP-2026-104', 'Project B');
        $this->row($person, $a, 'project-leader');
        $this->row($person, $b, 'researcher');

        $person->notify(new WorkflowNotification([
            'kind' => 'budget_request', 'event' => 'approved', 'title' => 'Update', 'message' => 'Something on B.',
            'project_id' => $b->id, 'link' => '/budget?project=' . $b->id,
        ]));

        $this->assertSame('researcher', $person->notifications()->first()->data['role']);

        $row = $this->actingAs($person)->getJson('/api/notifications')->assertOk()->json('notifications.0');
        $this->assertSame($b->id, $row['project_id']);
        $this->assertSame('RP-2026-104', $row['project_code']);
        $this->assertSame('researcher', $row['role_slug']);
        $this->assertSame('RES', $row['role']);
    }

    public function test_removing_one_project_keeps_the_others_and_the_account_role(): void
    {
        $person = $this->person('researcher', 'Dual');
        $a = $this->project('RP-2026-101', 'Project A');
        $b = $this->project('RP-2026-104', 'Project B');
        $this->row($person, $a, 'researcher');
        $this->row($person, $b, 'finance-admin');

        $this->actingAs($this->program)
            ->deleteJson("/api/program/assignments/{$person->id}/{$b->id}", ['reason' => 'Moved'])
            ->assertOk();

        $this->assertNull($person->fresh()->roleOn($b));
        $this->assertSame('researcher', $person->fresh()->roleOn($a));
        $this->assertSame('researcher', $person->fresh()->primaryRole->slug);
        $entry = \App\Models\AuditTrail::where('action', 'assignment_removed')->latest('id')->first();
        $this->assertSame('Removed from RP-2026-104 as Finance/Admin Staff', $entry->old_values['summary']);
    }

    public function test_registration_approval_still_uses_the_requested_role_on_project_rows(): void
    {
        $a = $this->project('RP-2026-101', 'Project A');
        $pending = User::create([
            'name' => 'New Applicant', 'first_name' => 'New', 'last_name' => 'Applicant',
            'email' => 'applicant.' . uniqid() . '@msumain.edu.ph', 'password' => Hash::make('password123'),
            'role_id' => null, 'requested_role_id' => Role::where('slug', 'finance-admin')->value('id'),
            'is_active' => false, 'email_verified_at' => now(),
        ]);

        $this->actingAs($this->program)
            ->postJson("/api/program/registrations/{$pending->id}/decision", [
                'decision' => 'approved',
                'assignments' => [['project_id' => $a->id]],
            ])
            ->assertOk();

        $this->assertSame('finance-admin', $pending->fresh()->primaryRole->slug);
        $this->assertSame('finance-admin', $pending->fresh()->roleOn($a));
    }

    private function row(User $user, Project $project, string $slug): void
    {
        ProjectUser::create(['user_id' => $user->id, 'project_id' => $project->id, 'role_id' => Role::where('slug', $slug)->value('id'), 'assigned_at' => now()]);
    }

    private function person(string $slug, string $name): User
    {
        return User::create([
            'name' => $name,
            'first_name' => $name,
            'last_name' => 'Test',
            'email' => $slug . '.' . uniqid() . '@msumain.edu.ph',
            'employee_id' => $this->nextEmployeeId(),
            'password' => Hash::make('password123'),
            'position' => 'Staff',
            'role_id' => Role::where('slug', $slug)->value('id'),
            'is_active' => true,
            'email_verified_at' => now(),
        ]);
    }

    private function project(string $code, string $title, string $status = 'ongoing'): Project
    {
        $funder = FundingAgency::firstOrCreate(['acronym' => 'MOST-BARMM'], ['name' => 'MOST-BARMM']);

        return Project::create([
            'code' => $code,
            'title' => $title,
            'funding_agency_id' => $funder->id,
            'total_approved_budget' => 1000000,
            'start_date' => '2026-01-01',
            'end_date' => '2026-12-31',
            'status' => $status,
        ]);
    }
}
