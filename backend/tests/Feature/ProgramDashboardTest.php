<?php

namespace Tests\Feature;

use App\Models\ApprovalRequest;
use App\Models\AuditTrail;
use App\Models\Expense;
use App\Models\FundingAgency;
use App\Models\LibCategory;
use App\Models\Liquidation;
use App\Models\Project;
use App\Models\ProjectTranche;
use App\Models\Role;
use App\Models\User;
use Carbon\Carbon;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class ProgramDashboardTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        Carbon::setTestNow(Carbon::parse('2026-11-03 12:00:00'));
    }

    protected function tearDown(): void
    {
        Carbon::setTestNow();
        parent::tearDown();
    }

    public function test_overview_is_forbidden_for_non_program_leaders(): void
    {
        $this->actingAs($this->userWithRole('project-leader'))
            ->getJson('/api/program/overview')
            ->assertForbidden();

        $response = $this->actingAs($this->userWithRole('program-leader'))
            ->getJson('/api/program/overview')
            ->assertOk()
            ->assertJsonStructure([
                'meta', 'kpis', 'projects', 'approvals',
                'funders', 'funding_sources', 'deadlines',
                'monthly_expenses', 'category_summary',
            ]);

        // Descriptive analytics only: no release forecast or exception flags.
        foreach (['forecast', 'scheduled_releases', 'exceptions'] as $key) {
            $this->assertArrayNotHasKey($key, $response->json());
        }
    }

    public function test_health_rules_and_funder_filter_are_applied(): void
    {
        $programLeader = $this->userWithRole('program-leader');
        $most = FundingAgency::create(['name' => 'MOST-BARMM', 'acronym' => 'MOST-BARMM']);
        $dost = FundingAgency::create(['name' => 'DOST', 'acronym' => 'DOST']);

        $atRisk = $this->project($most, [
            'code' => 'MOST-RD-2026-001',
            'title' => 'Enhancing Urban Mobility',
            'total_approved_budget' => 3178376,
            'start_date' => '2026-01-01',
            'end_date' => '2026-12-31',
        ]);
        $this->verifiedExpense($atRisk, 1360000);
        ProjectTranche::create([
            'project_id' => $atRisk->id,
            'sequence' => 1,
            'name' => 'Tranche 1',
            'amount' => 1000000,
            'status' => 'released',
            'planned_release_date' => '2026-01-15',
            'released_at' => '2026-01-20',
        ]);
        ProjectTranche::create([
            'project_id' => $atRisk->id,
            'sequence' => 2,
            'name' => 'Tranche 2',
            'amount' => 1000000,
            'status' => 'due',
            'planned_release_date' => '2026-09-30',
        ]);

        $healthy = $this->project($dost, [
            'code' => 'RP-2026-009',
            'title' => 'Halal Goat Value Chain',
            'total_approved_budget' => 1870000,
            'start_date' => '2026-03-01',
            'end_date' => '2027-02-28',
        ]);
        $this->verifiedExpense($healthy, 1514700);
        ProjectTranche::create([
            'project_id' => $healthy->id,
            'sequence' => 1,
            'name' => 'Tranche 1',
            'amount' => 1870000,
            'status' => 'released',
            'planned_release_date' => '2026-03-15',
            'released_at' => '2026-03-20',
        ]);

        $response = $this->actingAs($programLeader)
            ->getJson('/api/program/overview')
            ->assertOk();

        $rows = collect($response->json('projects'))->keyBy('code');
        $this->assertSame('At risk', $rows['MOST-RD-2026-001']['health']);
        $this->assertSame('Release overdue', $rows['MOST-RD-2026-001']['health_reason']);
        $this->assertSame('Healthy', $rows['RP-2026-009']['health']);
        $this->assertSame(1, $response->json('kpis.health.at_risk'));
        $this->assertSame(1, $response->json('kpis.health.healthy'));
        $this->assertSame(0, $response->json('kpis.health.awaiting_release'));

        $filtered = $this->actingAs($programLeader)
            ->getJson('/api/program/overview?funder=' . $dost->id)
            ->assertOk();

        $this->assertCount(1, $filtered->json('projects'));
        $this->assertSame('RP-2026-009', $filtered->json('projects.0.code'));
        $this->assertCount(1, $filtered->json('funding_sources'));
    }

    public function test_a_project_with_nothing_released_is_awaiting_release_not_under_spending(): void
    {
        $programLeader = $this->userWithRole('program-leader');
        $dost = FundingAgency::create(['name' => 'DOST', 'acronym' => 'DOST']);

        // 10 months into a 12-month project with nothing spent: under-spending
        // would score "At risk", but no funds have been released yet.
        $waiting = $this->project($dost, [
            'code' => 'WAIT-1', 'total_approved_budget' => 1000000,
            'start_date' => '2026-01-01', 'end_date' => '2026-12-31',
        ]);
        // The only release is planned for later: not overdue.
        ProjectTranche::create([
            'project_id' => $waiting->id, 'sequence' => 1, 'name' => 'Tranche 1',
            'amount' => 1000000, 'status' => 'due', 'planned_release_date' => '2026-12-15',
        ]);

        // No releases scheduled at all: also awaiting release.
        $this->project($dost, [
            'code' => 'WAIT-2', 'total_approved_budget' => 500000,
            'start_date' => '2026-01-01', 'end_date' => '2026-12-31',
        ]);

        // A planned release already past its date: still "Release overdue".
        $overdue = $this->project($dost, [
            'code' => 'LATE-1', 'total_approved_budget' => 500000,
            'start_date' => '2026-01-01', 'end_date' => '2026-12-31',
        ]);
        ProjectTranche::create([
            'project_id' => $overdue->id, 'sequence' => 1, 'name' => 'Tranche 1',
            'amount' => 500000, 'status' => 'due', 'planned_release_date' => '2026-02-01',
        ]);

        // Released, but spending far behind the timeline: the usual rule, one wording.
        $behind = $this->project($dost, [
            'code' => 'SLOW-1', 'total_approved_budget' => 1000000,
            'start_date' => '2026-01-01', 'end_date' => '2026-12-31',
        ]);
        ProjectTranche::create([
            'project_id' => $behind->id, 'sequence' => 1, 'name' => 'Tranche 1',
            'amount' => 1000000, 'status' => 'released',
            'planned_release_date' => '2026-01-15', 'released_at' => '2026-01-20',
        ]);
        $this->verifiedExpense($behind, 100000);

        $response = $this->actingAs($programLeader)->getJson('/api/program/overview')->assertOk();
        $rows = collect($response->json('projects'))->keyBy('code');

        foreach (['WAIT-1', 'WAIT-2'] as $code) {
            $this->assertSame('Awaiting release', $rows[$code]['health'], $code);
            $this->assertSame('No funds released yet', $rows[$code]['health_reason'], $code);
            $this->assertSame('No funds released yet', $rows[$code]['health_note'], $code);
        }
        $this->assertSame('At risk', $rows['LATE-1']['health']);
        $this->assertSame('Release overdue', $rows['LATE-1']['health_reason']);

        $this->assertSame('At risk', $rows['SLOW-1']['health']);
        $this->assertMatchesRegularExpression('/^Under-spending vs timeline by [\d.]+ pts$/', $rows['SLOW-1']['health_reason']);
        $this->assertSame($rows['SLOW-1']['health_reason'], $rows['SLOW-1']['health_note']);

        $this->assertSame(2, $response->json('kpis.health.awaiting_release'));
        $this->assertSame(2, $response->json('kpis.health.at_risk'));
    }

    public function test_project_leader_budget_alert_uses_the_same_under_spending_wording(): void
    {
        $project = $this->project($this->funder(), [
            'start_date' => '2026-01-01', 'end_date' => '2026-12-31',
        ]);
        ProjectTranche::create([
            'project_id' => $project->id, 'sequence' => 1, 'name' => 'Tranche 1', 'amount' => 500000,
            'status' => 'released', 'planned_release_date' => '2026-01-15', 'released_at' => '2026-01-20',
        ]);

        $burn = app(\App\Services\DashboardService::class)->burnRate($project, 1000000, 100000);

        $this->assertSame('under_spending', $burn['status']);
        $this->assertSame(
            \App\Services\ProgramDashboardService::underSpendingText($burn['variance_pct']),
            $burn['message']
        );
        $this->assertMatchesRegularExpression('/^Under-spending vs timeline by [\d.]+ pts$/', $burn['message']);
        $this->assertStringNotContainsString('behind', $burn['message']);
    }

    public function test_project_leader_spending_alert_is_awaiting_release_like_the_program_health(): void
    {
        $service = app(\App\Services\DashboardService::class);
        $make = fn () => $this->project($this->funder(), ['start_date' => '2026-01-01', 'end_date' => '2026-12-31']);

        // Nothing released, the only release planned later: neutral "Awaiting release".
        $waiting = $make();
        ProjectTranche::create([
            'project_id' => $waiting->id, 'sequence' => 1, 'name' => 'Tranche 1', 'amount' => 500000,
            'status' => 'due', 'planned_release_date' => '2026-12-15',
        ]);
        $burn = $service->burnRate($waiting, 1000000, 0);
        $this->assertSame(['awaiting_release', 'Awaiting release', 'neutral', 'No funds released yet'],
            [$burn['status'], $burn['status_label'], $burn['tone'], $burn['message']]);

        // No releases at all: the same.
        $this->assertSame('awaiting_release', $service->burnRate($make(), 1000000, 0)['status']);

        // A release overdue: the usual rule (here far behind the timeline).
        $overdue = $make();
        ProjectTranche::create([
            'project_id' => $overdue->id, 'sequence' => 1, 'name' => 'Tranche 1', 'amount' => 500000,
            'status' => 'due', 'planned_release_date' => '2026-02-01',
        ]);
        $this->assertSame('under_spending', $service->burnRate($overdue, 1000000, 0)['status']);

        // The Program Leader's health agrees for the same projects.
        $rows = collect($this->actingAs($this->userWithRole('program-leader'))->getJson('/api/program/overview')->json('projects'))->keyBy('id');
        $this->assertSame('Awaiting release', $rows[$waiting->id]['health']);
        $this->assertSame('At risk', $rows[$overdue->id]['health']);
    }

    public function test_only_the_next_unreleased_release_can_be_overdue(): void
    {
        $programLeader = $this->userWithRole('program-leader');
        $funder = $this->funder();
        $service = app(\App\Services\DashboardService::class);

        // [release number => [status, planned date]]; numbers follow creation order.
        $make = function (array $releases) use ($funder) {
            $project = $this->project($funder, []);
            foreach ($releases as $number => [$status, $date]) {
                ProjectTranche::create([
                    'project_id' => $project->id, 'sequence' => $number, 'name' => 'Tranche ' . $number,
                    'amount' => 100000, 'status' => $status, 'planned_release_date' => $date,
                    'released_at' => $status === 'released' ? $date : null,
                ]);
            }

            return $project;
        };
        $statuses = function (Project $project) use ($programLeader, $service) {
            $detail = $this->actingAs($programLeader)->getJson("/api/program/projects/{$project->id}")->assertOk();
            $program = collect($detail->json('tranches'))->pluck('status', 'sequence')->all();
            $leader = collect($service->trancheRows($project->fresh())['items'])->pluck('display_status', 'sequence')->all();

            return [$program, $leader, $detail->json('project.health'), $detail->json('project.health_reason')];
        };

        // Release 1 past and not released; Release 2 also past: only Release 1 is overdue.
        $first = $make([1 => ['due', '2026-09-01'], 2 => ['due', '2026-10-01']]);
        [$program, $leader, $health, $reason] = $statuses($first);
        $this->assertSame([1 => 'Overdue', 2 => 'Scheduled'], $program);
        $this->assertSame([1 => 'overdue', 2 => 'due'], $leader);
        $this->assertSame(['At risk', 'Release overdue'], [$health, $reason]);
        $this->assertSame(1, \App\Services\ProgramDashboardService::overdueRelease($first)->release_number);

        // Release 1 released, Releases 2 and 3 past: only Release 2 is overdue.
        $second = $make([1 => ['released', '2026-01-15'], 2 => ['due', '2026-09-01'], 3 => ['due', '2026-10-01']]);
        [$program, $leader, $health, $reason] = $statuses($second);
        $this->assertSame([1 => 'Released', 2 => 'Overdue', 3 => 'Scheduled'], $program);
        $this->assertSame([1 => 'released', 2 => 'overdue', 3 => 'due'], $leader);
        $this->assertSame(['At risk', 'Release overdue'], [$health, $reason]);

        // Both in the future: none overdue, and nothing released means "Awaiting release".
        $future = $make([1 => ['due', '2026-12-01'], 2 => ['due', '2027-01-15']]);
        [$program, $leader, $health] = $statuses($future);
        $this->assertSame([1 => 'Scheduled', 2 => 'Scheduled'], $program);
        $this->assertSame([1 => 'due', 2 => 'due'], $leader);
        $this->assertSame('Awaiting release', $health);
        $this->assertFalse(\App\Services\ProgramDashboardService::hasOverdueRelease($future));
        $this->assertSame('awaiting_release', $service->burnRate($future->fresh(), 1000000, 0)['status']);

        // Release 1 in the future, Release 2 already past: releases go out by planned
        // date, so Release 2 is next and overdue (not the lowest number).
        $outOfOrder = $make([1 => ['due', '2026-12-01'], 2 => ['due', '2026-10-01']]);
        [$program, $leader, $health, $reason] = $statuses($outOfOrder);
        // Rows are listed by planned date, so compare without key order.
        $this->assertEquals([1 => 'Scheduled', 2 => 'Overdue'], $program);
        $this->assertEquals([1 => 'due', 2 => 'overdue'], $leader);
        $this->assertSame(['At risk', 'Release overdue'], [$health, $reason]);
        $this->assertSame(2, \App\Services\ProgramDashboardService::overdueRelease($outOfOrder)->release_number);
    }

    public function test_a_release_is_overdue_by_the_philippine_date(): void
    {
        $project = $this->project($this->funder(), []);
        ProjectTranche::create([
            'project_id' => $project->id, 'sequence' => 1, 'name' => 'Tranche 1',
            'amount' => 100000, 'status' => 'due', 'planned_release_date' => '2026-11-03',
        ]);

        // 15:00 UTC on Nov 3 is still Nov 3 in UTC, but 23:00 Nov 3 in Manila: not yet overdue.
        Carbon::setTestNow(Carbon::parse('2026-11-03 15:00:00', 'UTC'));
        $this->assertFalse(\App\Services\ProgramDashboardService::hasOverdueRelease($project));

        // 16:00 UTC on Nov 3 is midnight Nov 4 in Manila: overdue, though UTC still says Nov 3.
        Carbon::setTestNow(Carbon::parse('2026-11-03 16:00:00', 'UTC'));
        $this->assertTrue(\App\Services\ProgramDashboardService::hasOverdueRelease($project));
    }

    public function test_decision_is_forbidden_for_non_program_leaders(): void
    {
        $approval = $this->approvalFor($this->project($this->funder(), []), 'budget_realignment');

        $this->actingAs($this->userWithRole('project-leader'))
            ->postJson("/api/program/approvals/{$approval->id}/decision", [
                'decision' => 'approved',
            ])
            ->assertForbidden();

        $this->assertSame('pending', $approval->fresh()->status);
    }

    public function test_rejecting_requires_remarks(): void
    {
        $programLeader = $this->userWithRole('program-leader');
        $approval = $this->approvalFor($this->project($this->funder(), []), 'budget_realignment');

        $this->actingAs($programLeader)
            ->postJson("/api/program/approvals/{$approval->id}/decision", [
                'decision' => 'rejected',
            ])
            ->assertStatus(422)
            ->assertJsonValidationErrors('remarks');
    }

    public function test_approving_a_tranche_releases_it_and_writes_an_audit_row(): void
    {
        $programLeader = $this->userWithRole('program-leader');
        $project = $this->project($this->funder(), []);
        $tranche = ProjectTranche::create([
            'project_id' => $project->id,
            'sequence' => 1,
            'name' => 'Tranche 1',
            'amount' => 500000,
            'status' => 'due',
            'planned_release_date' => '2026-10-01',
        ]);
        $approval = $this->approvalFor($project, 'disbursement', [
            'project_tranche_id' => $tranche->id,
        ]);

        $this->actingAs($programLeader)
            ->postJson("/api/program/approvals/{$approval->id}/decision", [
                'decision' => 'approved',
            ])
            ->assertOk();

        $this->assertSame('released', $tranche->fresh()->status);
        $this->assertNotNull($tranche->fresh()->released_at);
        $this->assertSame('approved', $approval->fresh()->status);
        $this->assertDatabaseHas('audit_trails', [
            'user_id' => $programLeader->id,
            'action' => 'approved',
            'model_type' => 'ApprovalRequest',
            'model_id' => $approval->id,
        ]);
    }

    public function test_approving_a_realignment_moves_allocation(): void
    {
        $programLeader = $this->userWithRole('program-leader');
        $project = $this->project($this->funder(), []);
        $source = LibCategory::create([
            'project_id' => $project->id,
            'category_type' => 'MOOE',
            'line_item_name' => 'Professional Services',
            'allocated_amount' => 500000,
        ]);
        $target = LibCategory::create([
            'project_id' => $project->id,
            'category_type' => 'MOOE',
            'line_item_name' => 'Traveling Expenses',
            'allocated_amount' => 100000,
        ]);
        $approval = $this->approvalFor($project, 'budget_realignment', [
            'amount' => 40000,
            'payload' => [
                'from_lib_category_id' => $source->id,
                'to_lib_category_id' => $target->id,
                'amount' => 40000,
            ],
        ]);

        $this->actingAs($programLeader)
            ->postJson("/api/program/approvals/{$approval->id}/decision", [
                'decision' => 'approved',
                'remarks' => 'Approved for field travel.',
            ])
            ->assertOk();

        $this->assertSame(460000.0, (float) $source->fresh()->allocated_amount);
        $this->assertSame(140000.0, (float) $target->fresh()->allocated_amount);
    }

    public function test_rejecting_a_liquidation_updates_the_liquidation_record(): void
    {
        $programLeader = $this->userWithRole('program-leader');
        $project = $this->project($this->funder(), []);
        $liquidation = Liquidation::create([
            'project_id' => $project->id,
            'title' => 'Liquidation report',
            'amount' => 250000,
            'due_date' => '2026-10-15',
            'status' => 'pending',
        ]);
        $approval = $this->approvalFor($project, 'liquidation', [
            'liquidation_id' => $liquidation->id,
        ]);

        $this->actingAs($programLeader)
            ->postJson("/api/program/approvals/{$approval->id}/decision", [
                'decision' => 'rejected',
                'remarks' => 'Missing official receipts.',
            ])
            ->assertOk();

        $this->assertSame('rejected', $liquidation->fresh()->status);
        $this->assertEquals($programLeader->id, $liquidation->fresh()->reviewed_by);
        $this->assertSame('Missing official receipts.', $liquidation->fresh()->remarks);
        $this->assertSame('rejected', $approval->fresh()->status);
    }

    protected function userWithRole(string $slug): User
    {
        $role = Role::where('slug', $slug)->firstOrFail();

        return User::create([
            'name' => ucfirst($slug) . ' User',
            'email' => $slug . '.' . uniqid() . '@example.com',
            'password' => bcrypt('password'),
            'role_id' => $role->id,
            'is_active' => true,
        ]);
    }

    protected function funder(): FundingAgency
    {
        return FundingAgency::create([
            'name' => 'MOST-BARMM ' . uniqid(),
            'acronym' => 'MOST',
        ]);
    }

    protected function project(FundingAgency $funder, array $overrides): Project
    {
        return Project::create(array_merge([
            'code' => 'TEST-' . uniqid(),
            'title' => 'Test project',
            'funding_agency_id' => $funder->id,
            'total_approved_budget' => 1000000,
            'start_date' => '2026-01-01',
            'end_date' => '2026-12-31',
            'status' => 'ongoing',
        ], $overrides));
    }

    protected function verifiedExpense(Project $project, float $amount): Expense
    {
        $category = LibCategory::create([
            'project_id' => $project->id,
            'category_type' => 'MOOE',
            'line_item_name' => 'General expenses',
            'allocated_amount' => max($amount, $project->total_approved_budget),
        ]);

        $expense = Expense::create([
            'project_id' => $project->id,
            'lib_category_id' => $category->id,
            'recorded_by' => $this->userWithRole('research-assistant')->id,
            'description' => 'Demo expense',
            'amount' => $amount,
            'expense_date' => '2026-06-01',
            'status' => 'verified',
        ]);

        // Receipt compliance reads receipt documents.
        $expense->documents()->create([
            'uploaded_by' => $expense->recorded_by,
            'document_type' => 'receipt',
            'file_name' => 'demo.pdf',
            'file_path' => 'documents/expenses/' . $expense->id . '/demo.pdf',
            'disk' => 'local',
            'uploaded_at' => now(),
        ]);

        return $expense;
    }

    protected function approvalFor(Project $project, string $type, array $overrides = []): ApprovalRequest
    {
        return ApprovalRequest::create(array_merge([
            'project_id' => $project->id,
            'type' => $type,
            'title' => 'Test approval',
            'justification' => 'The next project phase starts this month and needs the scheduled funds.',
            'amount' => 40000,
            'requested_by' => $this->userWithRole('project-leader')->id,
            'status' => 'pending',
        ], $overrides));
    }
}
