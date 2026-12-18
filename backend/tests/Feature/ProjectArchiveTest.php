<?php

namespace Tests\Feature;

use App\Models\AuditTrail;
use App\Models\Project;
use App\Models\PurchaseRequest;
use App\Services\AuditLogger;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Notification;
use Illuminate\Support\Facades\Schema;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * Archive / Restore a project (ProjectArchiveService, EnsureProjectWritable).
 * Today is 2026-12-01 (TestCase::TODAY); WF-001 runs through 2026.
 */
class ProjectArchiveTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    protected function setUp(): void
    {
        parent::setUp();
        Notification::fake();
        $this->buildWorkflowFixtures();
    }

    private function url(string $action): string
    {
        return "/api/program/projects/{$this->project->id}/{$action}";
    }

    private function closeProject(string $status = Project::STATUS_COMPLETED): void
    {
        AuditLogger::muted(fn () => $this->project->update($status === Project::STATUS_COMPLETED
            ? ['status' => $status, 'completed_at' => now(), 'completed_by' => $this->programLeader->id]
            : ['status' => $status, 'terminated_at' => '2026-11-01', 'terminated_by' => $this->programLeader->id, 'termination_reason' => 'Funding ended.']));
    }

    private function archive(): void
    {
        $this->closeProject();
        $this->actingAs($this->programLeader)->postJson($this->url('archive'), ['reason' => 'Closed last year.'])->assertOk();
        $this->assertTrue($this->project->fresh()->isArchived());
    }

    /** Project codes of a list response: under $key, or the whole body when $key is null. */
    private function codes($response, ?string $key = 'projects'): array
    {
        $response->assertOk();
        $rows = $key === null ? $response->json() : $response->json($key);
        $this->assertIsArray($rows);

        return collect($rows)->pluck('code')->all();
    }

    private function workspaceCodes(): array
    {
        $workspaces = $this->getJson('/api/me')->assertOk()->json('user.workspaces');
        $this->assertIsArray($workspaces);

        return collect($workspaces)->pluck('code')->all();
    }

    // ---------------------------------------------------------------- schema

    public function test_the_migration_only_adds_nullable_archived_columns(): void
    {
        $this->assertTrue(Schema::hasColumn('projects', 'archived_at'));
        $this->assertTrue(Schema::hasColumn('projects', 'archived_by'));
        // A project inserted without them is simply not archived.
        $this->assertNull($this->project->fresh()->archived_at);
        $this->assertFalse($this->project->fresh()->isArchived());
    }

    // ---------------------------------------------------------------- who and when

    public function test_an_ongoing_project_cannot_be_archived(): void
    {
        $this->actingAs($this->programLeader)->postJson($this->url('archive'))
            ->assertStatus(422)
            ->assertJsonPath('errors.project.0', 'Only a completed or terminated project can be archived. This project is ongoing.');

        $this->assertFalse($this->project->fresh()->isArchived());
        $this->assertSame(0, AuditTrail::where('action', 'project_archived')->count());
        $this->actingAs($this->programLeader)->getJson("/api/program/projects/{$this->project->id}")
            ->assertOk()->assertJsonPath('lifecycle.actions.archive', false)->assertJsonPath('lifecycle.actions.restore', false);
    }

    public function test_the_program_leader_archives_a_completed_project_with_one_audit_entry(): void
    {
        $this->closeProject();
        $this->actingAs($this->programLeader)->getJson("/api/program/projects/{$this->project->id}")
            ->assertOk()->assertJsonPath('lifecycle.actions.archive', true);

        $this->postJson($this->url('archive'), ['reason' => 'Closed last year.'])
            ->assertOk()
            ->assertJsonPath('lifecycle.archived', true)
            ->assertJsonPath('lifecycle.actions.restore', true)
            ->assertJsonPath('lifecycle.actions.reopen', false)
            ->assertJsonPath('lifecycle.archived_by', $this->programLeader->name);

        $project = $this->project->fresh();
        $this->assertNotNull($project->archived_at);
        $this->assertSame($this->programLeader->id, (int) $project->archived_by);
        // Archiving changes nothing else: still Completed.
        $this->assertSame(Project::STATUS_COMPLETED, $project->lifecycleStatus());

        $entry = AuditTrail::where('action', 'project_archived')->sole();
        $this->assertSame((int) $this->project->id, (int) $entry->project_id);
        $this->assertSame($this->programLeader->id, (int) $entry->user_id);
        $this->assertSame('Closed last year.', $entry->reason);
        $this->assertSame('Yes', $entry->new_values['archived']);
    }

    public function test_a_terminated_project_can_be_archived_but_not_while_something_is_pending(): void
    {
        $this->closeProject(Project::STATUS_TERMINATED);
        $request = AuditLogger::muted(fn () => PurchaseRequest::create([
            'project_id' => $this->project->id, 'lib_category_id' => $this->lineItem->id, 'requested_by' => $this->assistant->id,
            'description' => 'Supplies', 'quantity' => 1, 'estimated_amount' => 500, 'workflow_status' => 'submitted',
        ]));

        $this->actingAs($this->programLeader)->postJson($this->url('archive'))
            ->assertStatus(422)->assertJsonFragment(['This project still has 1 pending request. Decide or cancel it before archiving: an archived project is read-only.']);
        $this->assertFalse($this->project->fresh()->isArchived());

        AuditLogger::muted(fn () => $request->update(['workflow_status' => 'cancelled']));
        $this->postJson($this->url('archive'))->assertOk();
        $this->assertTrue($this->project->fresh()->isArchived());
    }

    public function test_only_the_program_leader_can_archive_or_restore(): void
    {
        $this->closeProject();
        foreach ([$this->projectLeader, $this->assistant, $this->finance, $this->researcher] as $user) {
            $this->actingAs($user)->postJson($this->url('archive'))->assertForbidden();
        }
        $this->assertFalse($this->project->fresh()->isArchived());

        $this->archive();
        foreach ([$this->projectLeader, $this->assistant, $this->finance, $this->researcher] as $user) {
            $this->actingAs($user)->postJson($this->url('restore'))->assertForbidden();
        }
        $this->assertTrue($this->project->fresh()->isArchived());
    }

    public function test_an_archived_project_cannot_be_archived_again(): void
    {
        $this->archive();
        // A write to an archived project: refused before the service runs.
        $this->postJson($this->url('archive'))->assertStatus(409);
        $this->assertSame(1, AuditTrail::where('action', 'project_archived')->count());
    }

    // ---------------------------------------------------------------- where it is listed

    public function test_an_archived_project_leaves_the_active_lists_switcher_and_dashboards(): void
    {
        $this->archive();

        $this->actingAs($this->programLeader);
        $this->assertNotContains('WF-001', $this->codes($this->getJson('/api/program/projects')));
        $this->assertNotContains('WF-001', $this->codes($this->getJson('/api/program/overview')));
        $this->assertSame(['WF-002'], $this->codes($this->getJson('/api/projects'), null));

        // The members: not in their project list nor in the workspace switcher
        // (before archiving, each had WF-001 in both).
        foreach ([$this->projectLeader, $this->assistant, $this->finance, $this->researcher] as $user) {
            $this->actingAs($user);
            $this->assertSame([], $this->codes($this->getJson('/api/projects'), null));
            $this->assertSame([], $this->workspaceCodes());
        }
        // Someone on another project keeps theirs.
        $this->actingAs($this->outsider);
        $this->assertSame(['WF-002'], $this->workspaceCodes());
    }

    public function test_an_archived_project_stays_in_the_archived_filter_reports_disbursements_and_audit_log(): void
    {
        $this->expenseIn('verified', null, true, ['date_issued' => '2026-05-10', 'check_no' => 'CHK-9', 'amount' => 2500]);
        $this->archive();

        $this->actingAs($this->programLeader);
        $archived = $this->getJson('/api/program/projects?archived=1')->assertOk();
        $this->assertSame(['WF-001'], $this->codes($archived));
        $this->assertTrue($archived->json('projects.0.archived'));
        $this->assertSame(1, $this->getJson('/api/program/projects')->json('archived_count'));

        // Reports list it with include_archived (marked archived), for the Program Leader and its members.
        $row = collect($this->getJson('/api/projects?include_archived=1')->assertOk()->json())->firstWhere('code', 'WF-001');
        $this->assertTrue($row['archived']);
        $this->actingAs($this->researcher);
        $this->assertSame(['WF-001'], $this->codes($this->getJson('/api/projects?include_archived=1'), null));
        $this->getJson("/api/projects/{$this->project->id}")->assertOk();
        $this->getJson("/api/projects/{$this->project->id}/form-b")->assertOk();

        // The List of disbursements, for the chosen year.
        $this->actingAs($this->projectLeader);
        $list = $this->getJson("/api/projects/{$this->project->id}/disbursements?year=2026")->assertOk();
        $this->assertSame(['CHK-9'], collect($list->json('disbursements'))->pluck('check_no')->all());
        $this->assertSame(0, $this->getJson("/api/projects/{$this->project->id}/disbursements?year=2025")->json('meta.count'));

        // The audit log, filtered to the project.
        $this->actingAs($this->programLeader);
        $audit = $this->getJson("/api/program/audit?project={$this->project->id}")->assertOk();
        $this->assertContains('Project archived', collect($audit->json('entries'))->pluck('action.label')->all());
        $this->assertContains($this->project->id, collect($audit->json('options.projects'))->pluck('id')->all());

        // The project page still opens, read-only.
        $this->getJson("/api/program/projects/{$this->project->id}")
            ->assertOk()->assertJsonPath('project.archived', true)->assertJsonPath('setup', null);
    }

    // ---------------------------------------------------------------- read-only

    public function test_every_write_to_an_archived_project_is_refused(): void
    {
        $expense = $this->expenseIn('verified', null, false, ['date_issued' => '2026-05-10', 'check_no' => 'CHK-1']);
        $this->archive();
        $before = AuditTrail::count();
        $id = $this->project->id;

        $this->actingAs($this->programLeader);
        $this->patchJson("/api/program/projects/{$id}", ['title' => 'Renamed'])->assertStatus(409)
            ->assertJsonPath('message', Project::ARCHIVED_READ_ONLY);
        $this->postJson("/api/program/projects/{$id}/tranches", ['name' => 'Late release', 'amount' => 1000, 'planned_release_date' => '2026-12-15'])->assertStatus(409);
        $this->postJson("/api/program/projects/{$id}/reopen", ['reason' => 'Mistake.'])->assertStatus(409);
        $this->patchJson("/api/line-items/{$this->lineItem->id}", ['allocated_amount' => 1])->assertStatus(409);
        $this->deleteJson("/api/program/assignments/{$this->researcher->id}/{$id}")->assertStatus(409);
        // Assign to project: the project comes in the body.
        $this->postJson('/api/program/assignments', ['user_id' => $this->freeLeader()->id, 'project_id' => $id, 'role' => 'researcher'])->assertStatus(409);

        $this->actingAs($this->projectLeader);
        $this->postJson("/api/projects/{$id}/budget-requests", ['type' => 'realignment', 'justification' => 'Move funds.'])->assertStatus(409);
        $this->actingAs($this->assistant);
        $this->postJson("/api/projects/{$id}/purchase-requests", ['purpose' => 'Supplies'])->assertStatus(409);
        $this->postJson("/api/expenses/{$expense->id}/documents", [])->assertStatus(409);

        $this->assertSame('Workflow project', $this->project->fresh()->title);
        $this->assertSame(1, $this->project->fresh()->projectUsers()->where('user_id', $this->researcher->id)->count());
        $this->assertSame($before, AuditTrail::count());

        // Another project is not affected.
        $this->actingAs($this->programLeader);
        $this->assertNotSame(409, $this->patchJson("/api/program/projects/{$this->otherProject->id}", ['title' => 'Other renamed'])->status());
    }

    public function test_the_confirmation_summary_gets_the_record_counts(): void
    {
        $this->expenseIn('verified', null, true, ['date_issued' => '2026-05-10', 'check_no' => 'CHK-2']);
        $this->closeProject();

        $records = $this->actingAs($this->programLeader)->getJson("/api/program/projects/{$this->project->id}")
            ->assertOk()->json('lifecycle.records');
        // One line item, one expense and its receipt.
        $this->assertSame(1, $records['line_items']);
        $this->assertSame(1, $records['expenses']);
        $this->assertSame(0, $records['payroll']);
        $this->assertSame(array_sum(array_diff_key($records, ['total' => 0])), $records['total']);
        $this->assertGreaterThanOrEqual(2, $records['total']);
    }

    public function test_actions_with_a_confirmation_are_not_offered_on_an_archived_project(): void
    {
        $this->archive();
        // Older rows still waiting (archiving refuses new ones): nothing may be decided or checked.
        [$approval, $expense] = AuditLogger::muted(fn () => [
            \App\Models\ApprovalRequest::create([
                'project_id' => $this->project->id, 'type' => 'budget_realignment', 'status' => 'pending', 'title' => 'Realignment',
                'requested_by' => $this->projectLeader->id, 'amount' => 100, 'justification' => 'Older request.',
            ]),
            $this->expenseIn('submitted'),
        ]);

        $this->actingAs($this->programLeader)->getJson("/api/approvals/{$approval->id}")
            ->assertOk()->assertJsonPath('approval.can_decide', false)->assertJsonPath('approval.blocked_text', \App\Support\ArchivedProject::BLOCKED_TEXT);
        $this->postJson("/api/program/approvals/{$approval->id}/decision", ['decision' => 'approved'])->assertStatus(409);

        $item = $this->actingAs($this->assistant)
            ->getJson("/api/projects/{$this->project->id}/my-submissions/expense/{$expense->id}")->assertOk()->json('item');
        $this->assertFalse($item['can_enter_check']);
        $this->assertEmpty(array_filter($item, fn ($value, $key) => str_starts_with((string) $key, 'can_') && $value === true, ARRAY_FILTER_USE_BOTH));
        $this->postJson("/api/expenses/{$expense->id}/enter-check", ['check_no' => 'CHK-7'])->assertStatus(409);

        // The same rows on a restored project offer them again.
        $this->actingAs($this->programLeader)->postJson($this->url('restore'))->assertOk();
        $this->getJson("/api/approvals/{$approval->id}")->assertOk()->assertJsonPath('approval.can_decide', true);
        $this->actingAs($this->assistant)
            ->getJson("/api/projects/{$this->project->id}/my-submissions/expense/{$expense->id}")
            ->assertOk()->assertJsonPath('item.can_enter_check', true);
    }

    // ---------------------------------------------------------------- restore

    public function test_restore_brings_the_project_back_with_one_audit_entry(): void
    {
        $this->archive();

        $this->postJson($this->url('restore'), ['reason' => 'Needed for the audit.'])
            ->assertOk()
            ->assertJsonPath('lifecycle.archived', false)
            ->assertJsonPath('lifecycle.actions.reopen', true);

        $project = $this->project->fresh();
        $this->assertNull($project->archived_at);
        $this->assertNull($project->archived_by);
        $this->assertSame(Project::STATUS_COMPLETED, $project->lifecycleStatus());

        $entry = AuditTrail::where('action', 'project_restored')->sole();
        $this->assertSame((int) $this->project->id, (int) $entry->project_id);
        $this->assertSame('Needed for the audit.', $entry->reason);

        $this->assertContains('WF-001', $this->codes($this->getJson('/api/program/projects')));
        $this->actingAs($this->researcher);
        $this->assertSame(['WF-001'], $this->workspaceCodes());

        // Writable again.
        $this->actingAs($this->programLeader)->postJson($this->url('reopen'), ['reason' => 'Mistake.'])->assertOk();
    }

    public function test_a_project_that_is_not_archived_cannot_be_restored(): void
    {
        $this->closeProject();
        $this->actingAs($this->programLeader)->postJson($this->url('restore'))
            ->assertStatus(422)->assertJsonPath('errors.project.0', 'This project is not archived.');
        $this->assertSame(0, AuditTrail::where('action', 'project_restored')->count());
    }

    // ---------------------------------------------------------------- no deletion

    public function test_there_is_no_delete_project_route(): void
    {
        $this->closeProject();
        $this->actingAs($this->programLeader)->deleteJson("/api/program/projects/{$this->project->id}")->assertStatus(405);
        $this->deleteJson("/api/projects/{$this->project->id}")->assertStatus(405);
        $this->assertNotNull(Project::find($this->project->id));
    }

    public function test_a_project_with_any_financial_record_cannot_be_deleted(): void
    {
        // WF-001 has a line item.
        try {
            $this->project->delete();
            $this->fail('A project with financial records was deleted.');
        } catch (\LogicException $exception) {
            $this->assertSame(Project::HAS_FINANCIAL_RECORDS, $exception->getMessage());
        }
        $this->assertNotNull(Project::find($this->project->id));

        $this->expectException(\LogicException::class);
        $this->project->forceDelete();
    }

    public function test_a_project_with_no_financial_record_can_still_be_removed_by_code(): void
    {
        // WF-002 has no line item, release, expense, payroll, request or liquidation.
        $this->assertFalse($this->otherProject->hasFinancialRecords());
        AuditLogger::muted(fn () => $this->otherProject->delete());
        $this->assertNull(Project::find($this->otherProject->id));
    }
}
