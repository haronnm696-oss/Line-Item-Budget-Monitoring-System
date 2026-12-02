<?php

namespace Tests\Feature;

use App\Models\ApprovalRequest;
use App\Models\AuditTrail;
use App\Models\Document;
use App\Models\LibCategory;
use App\Models\PayrollBatch;
use App\Models\Project;
use App\Models\PurchaseRequest;
use App\Models\ProjectReport;
use App\Models\ProjectTranche;
use App\Services\AuditLogger;
use Carbon\Carbon;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Notification;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * Project status lifecycle (ProjectLifecycleService): Planning, Ongoing,
 * Extended and For closeout from the dates; Completed and Terminated set by
 * the Program Leader. Today is 2026-12-01 (TestCase::TODAY); WF-001 runs
 * 2026-01-01 .. 2026-12-31.
 */
class ProjectLifecycleTest extends TestCase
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

    /** WF-001 ended yesterday: For closeout. */
    private function endProject(): void
    {
        AuditLogger::muted(fn () => $this->project->update(['end_date' => '2026-11-30']));
    }

    private function status(): string
    {
        return $this->project->fresh()->lifecycleStatus();
    }

    /** A fund release request for a scheduled (not yet released) tranche. */
    private function fundReleasePayload(): array
    {
        $scheduled = AuditLogger::muted(fn () => ProjectTranche::create([
            'project_id' => $this->project->id, 'sequence' => 2, 'name' => 'Second release', 'amount' => 100000,
            'status' => 'upcoming', 'planned_release_date' => '2026-12-15',
        ]));

        return ['type' => 'fund_release', 'project_tranche_id' => $scheduled->id, 'justification' => 'More funds.'];
    }

    // ---------------------------------------------------------------- derived statuses

    public function test_each_derived_status_follows_the_dates(): void
    {
        $project = $this->project;
        $at = fn (string $day) => $project->fresh()->lifecycleStatus(Carbon::parse($day));

        $this->assertSame(Project::STATUS_PLANNING, $at('2025-12-31'));
        $this->assertSame(Project::STATUS_ONGOING, $at('2026-01-01'));
        $this->assertSame(Project::STATUS_ONGOING, $at('2026-12-31'));
        $this->assertSame(Project::STATUS_FOR_CLOSEOUT, $at('2027-01-01'));

        // An extension moves the end date: Extended within it, For closeout after.
        AuditLogger::muted(fn () => $project->update(['extended_end_date' => '2027-03-31']));
        $this->assertSame(Project::STATUS_EXTENDED, $at('2027-01-01'));
        $this->assertSame(Project::STATUS_EXTENDED, $at('2027-03-31'));
        $this->assertSame(Project::STATUS_FOR_CLOSEOUT, $at('2027-04-01'));
        $this->assertSame(Project::STATUS_PLANNING, $at('2025-06-01'));

        // Stored statuses win over the dates.
        AuditLogger::muted(fn () => $project->update(['status' => 'completed']));
        $this->assertSame(Project::STATUS_COMPLETED, $at('2026-06-01'));
        AuditLogger::muted(fn () => $project->update(['status' => 'terminated']));
        $this->assertSame(Project::STATUS_TERMINATED, $at('2026-06-01'));
    }

    public function test_every_screen_shows_the_same_status_label(): void
    {
        $this->endProject();

        $this->actingAs($this->programLeader);
        $row = collect($this->getJson('/api/program/projects')->assertOk()->json('projects'))->firstWhere('code', 'WF-001');
        $this->assertSame('For closeout', $row['status']);
        $this->assertSame('for_closeout', $row['status_key']);
        $this->assertSame('Closeout', $row['health']);
        $this->assertSame('Terminal report not filed', $row['health_reason']);

        $detail = $this->getJson("/api/program/projects/{$this->project->id}")->assertOk();
        $detail->assertJsonPath('project.status', 'For closeout')->assertJsonPath('lifecycle.status_key', 'for_closeout');

        // The Status filter takes the label or the key.
        $this->assertSame(['WF-001'], collect($this->getJson('/api/program/projects?status=For%20closeout')->json('projects'))->pluck('code')->all());
        $this->assertSame(['WF-001'], collect($this->getJson('/api/program/projects?status=for_closeout')->json('projects'))->pluck('code')->all());

        $this->actingAs($this->projectLeader);
        $mine = collect($this->getJson('/api/projects')->assertOk()->json())->firstWhere('code', 'WF-001');
        $this->assertSame('For closeout', $mine['status']);
        $this->actingAs($this->researcher)->getJson("/api/projects/{$this->project->id}/budget-summary")
            ->assertOk()->assertJsonPath('project.status', 'For closeout');
    }

    // ---------------------------------------------------------------- extension

    public function test_recording_an_extension_moves_the_end_date(): void
    {
        $this->endProject();
        $this->actingAs($this->programLeader);

        // Must be after the current end date; reference required.
        $this->postJson($this->url('extension'), ['end_date' => '2026-11-30', 'reference' => 'DOST letter 12'])
            ->assertStatus(422)->assertJsonValidationErrors('end_date');
        $this->postJson($this->url('extension'), ['end_date' => '2027-03-31'])
            ->assertStatus(422)->assertJsonValidationErrors('reference');

        $this->post($this->url('extension'), [
            'end_date' => '2027-03-31', 'reference' => 'DOST letter 12',
            'file' => $this->uniqueUpload('extension-letter.pdf'),
        ], ['Accept' => 'application/json'])
            ->assertOk()
            ->assertJsonPath('lifecycle.status', 'Extended')
            ->assertJsonPath('lifecycle.status_note', 'Extended to Mar 31, 2027')
            ->assertJsonPath('lifecycle.current_end_date', '2027-03-31')
            ->assertJsonPath('lifecycle.extension_reference', 'DOST letter 12');

        $project = $this->project->fresh();
        $this->assertSame('2026-11-30', $project->end_date->toDateString(), 'the original end date is kept');
        $this->assertSame(Project::STATUS_EXTENDED, $project->lifecycleStatus());
        $this->assertSame(1, $project->documents()->where('document_type', 'extension')->count());

        $entry = AuditTrail::where('action', 'extension_recorded')->sole();
        $this->assertSame($this->programLeader->id, (int) $entry->user_id);
        $this->assertSame($this->project->id, (int) $entry->project_id);
        $this->assertSame('2027-03-31', $entry->new_values['extended_end_date']);
        $this->assertSame('For closeout', $entry->old_values['status']);
        $this->assertSame('Extended', $entry->new_values['status']);

        // Spending is open again, within the extended period.
        $this->releaseFunds();
        $this->actingAs($this->assistant)->postJson("/api/projects/{$this->project->id}/expenses", $this->expensePayload(['expense_date' => '2026-12-01']))
            ->assertCreated();

        // A second extension must go past the extended end date.
        $this->actingAs($this->programLeader)->postJson($this->url('extension'), ['end_date' => '2027-02-28', 'reference' => 'X'])
            ->assertStatus(422)->assertJsonPath('errors.end_date.0', 'The new end date must be after the current end date (Mar 31, 2027).');
    }

    public function test_only_the_program_leader_can_change_the_status(): void
    {
        $this->endProject();
        foreach ([$this->projectLeader, $this->finance, $this->assistant] as $user) {
            $this->actingAs($user)->postJson($this->url('extension'), ['end_date' => '2027-03-31', 'reference' => 'X'])->assertForbidden();
            $this->actingAs($user)->postJson($this->url('complete'))->assertForbidden();
            $this->actingAs($user)->postJson($this->url('terminate'), ['terminated_at' => '2026-11-15', 'reason' => 'X'])->assertForbidden();
        }
        $this->assertSame(Project::STATUS_FOR_CLOSEOUT, $this->status());
    }

    // ---------------------------------------------------------------- mark completed

    public function test_mark_completed_is_blocked_until_the_three_checks_pass(): void
    {
        $this->actingAs($this->programLeader);

        // Only from For closeout.
        $this->postJson($this->url('complete'))->assertStatus(422)->assertJsonValidationErrors('project');
        $this->assertSame(Project::STATUS_ONGOING, $this->status());

        $tranche = $this->releaseFunds();
        $pending = $this->expenseIn('submitted');
        $this->endProject();

        $checks = collect($this->getJson($this->url('status'))->assertOk()->json('lifecycle.checks'))->keyBy('key');
        $this->assertFalse($checks['terminal_report']['ok']);
        $this->assertFalse($checks['nothing_pending']['ok']);
        $this->assertSame('1 expense still pending.', $checks['nothing_pending']['detail']);
        $this->assertFalse($checks['liquidations']['ok']);
        $this->assertSame('Release 1 has no approved liquidation.', $checks['liquidations']['detail']);
        $this->getJson($this->url('status'))->assertJsonPath('lifecycle.closeout_ready', false)->assertJsonPath('lifecycle.actions.complete', true);

        $this->postJson($this->url('complete'))->assertStatus(422)->assertJsonValidationErrors('project');

        // (a) terminal report filed.
        AuditLogger::muted(fn () => ProjectReport::create([
            'project_id' => $this->project->id, 'type' => 'terminal', 'title' => 'Terminal report',
            'due_date' => '2026-12-15', 'submitted_at' => '2026-11-30',
        ]));
        $this->postJson($this->url('complete'))->assertStatus(422);

        // (b) nothing pending.
        AuditLogger::muted(fn () => $pending->update(['workflow_status' => 'verified', 'status' => 'verified']));
        $this->postJson($this->url('complete'))->assertStatus(422);

        // (c) the released tranche has an approved liquidation.
        $liquidation = AuditLogger::muted(fn () => ApprovalRequest::create([
            'project_id' => $this->project->id, 'requested_by' => $this->projectLeader->id, 'type' => 'liquidation',
            'title' => 'Liquidation', 'amount' => 1000000, 'project_tranche_id' => $tranche->id, 'status' => 'pending',
            'justification' => 'Receipts for Release 1.',
        ]));
        // Still pending: it counts as a pending budget request and is not approved yet.
        $this->postJson($this->url('complete'))->assertStatus(422);
        AuditLogger::muted(fn () => $liquidation->update(['status' => 'approved']));

        $this->getJson($this->url('status'))->assertJsonPath('lifecycle.closeout_ready', true);
        $this->postJson($this->url('complete'))
            ->assertOk()
            ->assertJsonPath('lifecycle.status', 'Completed')
            ->assertJsonPath('lifecycle.completed_by', $this->programLeader->name)
            ->assertJsonPath('lifecycle.actions.reopen', true);

        $project = $this->project->fresh();
        $this->assertSame('completed', $project->status);
        $this->assertSame($this->programLeader->id, (int) $project->completed_by);
        $entry = AuditTrail::where('action', 'project_completed')->sole();
        $this->assertSame(['status' => 'For closeout'], array_intersect_key($entry->old_values, ['status' => 1]));
        $this->assertSame('Completed', $entry->new_values['status']);

        // Health: Closed.
        $row = collect($this->getJson('/api/program/projects')->json('projects'))->firstWhere('code', 'WF-001');
        $this->assertSame('Closed', $row['health']);
    }

    // ---------------------------------------------------------------- spending rules

    public function test_for_closeout_blocks_new_spending(): void
    {
        $this->releaseFunds();
        $draft = $this->expenseIn('draft');
        $this->endProject();

        $message = 'This project is for closeout; no new spending can be recorded.';
        $this->actingAs($this->assistant)->postJson("/api/projects/{$this->project->id}/expenses", $this->expensePayload(['expense_date' => '2026-11-20']))
            ->assertStatus(422)->assertJsonPath('errors.project.0', $message);
        $this->postJson("/api/expenses/{$draft->id}/submit")
            ->assertStatus(422)->assertJsonPath('errors.project.0', $message);
        $this->actingAs($this->projectLeader)->postJson("/api/projects/{$this->project->id}/budget-requests", $this->fundReleasePayload())
            ->assertStatus(422)->assertJsonPath('errors.project.0', $message);
    }

    public function test_terminate_blocks_spending_but_allows_liquidation(): void
    {
        $tranche = $this->releaseFunds();
        $this->actingAs($this->programLeader);

        $this->postJson($this->url('terminate'), ['terminated_at' => '2026-12-02', 'reason' => 'Funder withdrew'])
            ->assertStatus(422)->assertJsonPath('errors.terminated_at.0', 'The termination date cannot be in the future.');
        $this->postJson($this->url('terminate'), ['terminated_at' => '2026-11-15'])
            ->assertStatus(422)->assertJsonValidationErrors('reason');

        $this->post($this->url('terminate'), [
            'terminated_at' => '2026-11-15', 'reason' => 'Funder withdrew the grant', 'reference' => 'DOST memo 44',
            'file' => $this->uniqueUpload('termination.pdf'),
        ], ['Accept' => 'application/json'])
            ->assertOk()
            ->assertJsonPath('lifecycle.status', 'Terminated')
            ->assertJsonPath('lifecycle.status_note', 'Terminated Nov 15, 2026')
            ->assertJsonPath('lifecycle.termination_reason', 'Funder withdrew the grant')
            ->assertJsonPath('lifecycle.terminated_by', $this->programLeader->name)
            ->assertJsonPath('lifecycle.actions.reopen', true)
            ->assertJsonPath('lifecycle.actions.extend', false);
        $this->assertSame(1, Document::where('document_type', 'termination')->count());

        $entry = AuditTrail::where('action', 'project_terminated')->sole();
        $this->assertSame('Funder withdrew the grant', $entry->reason);
        $this->assertSame('Terminated', $entry->new_values['status']);

        $message = 'This project is terminated; no new spending can be recorded.';
        $this->actingAs($this->assistant)->postJson("/api/projects/{$this->project->id}/expenses", $this->expensePayload(['expense_date' => '2026-11-10']))
            ->assertStatus(422)->assertJsonPath('errors.project.0', $message);
        $this->actingAs($this->projectLeader)->postJson("/api/projects/{$this->project->id}/budget-requests", $this->fundReleasePayload())
            ->assertStatus(422)->assertJsonPath('errors.project.0', $message);

        // Liquidation stays allowed.
        $this->actingAs($this->projectLeader)->post("/api/projects/{$this->project->id}/budget-requests", [
            'type' => 'liquidation', 'amount' => 1200, 'justification' => 'Receipts for Release 1.',
            'project_tranche_id' => $tranche->id, 'files' => [$this->uniqueUpload('receipts.pdf')],
        ], ['Accept' => 'application/json'])->assertCreated();

        // Health: Closed.
        $row = collect($this->actingAs($this->programLeader)->getJson('/api/program/projects')->json('projects'))->firstWhere('code', 'WF-001');
        $this->assertSame('Closed', $row['health']);
        $this->assertSame('Project terminated', $row['health_reason']);
    }

    /** The three statuses with no new spending, and how each is reached. */
    private function closedStates(): array
    {
        return [
            'for_closeout' => ['end_date' => '2026-11-30', 'status' => 'ongoing'],
            'completed' => ['end_date' => '2026-11-30', 'status' => 'completed'],
            'terminated' => ['end_date' => '2026-12-31', 'status' => 'terminated', 'terminated_at' => '2026-11-15'],
        ];
    }

    private function putInState(array $attributes): void
    {
        AuditLogger::muted(fn () => $this->project->update($attributes));
    }

    public function test_payroll_purchase_requests_and_realignment_are_refused_once_spending_is_closed(): void
    {
        $this->releaseFunds();
        [$ps, $equipment, $batch, $request] = AuditLogger::muted(function () {
            $ps = LibCategory::create([
                'project_id' => $this->project->id, 'category_type' => 'PS',
                'line_item_name' => 'Honoraria', 'allocated_amount' => 200000,
            ]);
            $equipment = LibCategory::create([
                'project_id' => $this->project->id, 'category_type' => 'MOOE',
                'line_item_name' => 'Equipment', 'allocated_amount' => 100000,
            ]);
            $batch = PayrollBatch::create([
                'project_id' => $this->project->id, 'pay_year' => 2026, 'pay_month' => 10,
                'prepared_by' => $this->assistant->id, 'workflow_status' => 'draft',
            ]);
            $request = PurchaseRequest::create([
                'project_id' => $this->project->id, 'lib_category_id' => $this->lineItem->id, 'requested_by' => $this->assistant->id,
                'description' => 'Reagents', 'quantity' => 1, 'estimated_amount' => 1000, 'workflow_status' => 'draft',
            ]);

            return [$ps, $equipment, $batch, $request];
        });

        foreach ($this->closedStates() as $key => $attributes) {
            $this->putInState($attributes);
            $this->assertSame($key, $this->status());
            $message = 'This project is ' . strtolower(Project::statusLabel($key)) . '; no new spending can be recorded.';

            // Payroll: prepare (create the period), compute and submit.
            $this->actingAs($this->assistant)
                ->postJson("/api/projects/{$this->project->id}/payroll", ['month' => '2026-10', 'lib_category_id' => $ps->id])
                ->assertStatus(422)->assertJsonPath('errors.project.0', $message);
            $this->postJson("/api/projects/{$this->project->id}/payroll/compute", ['month' => '2026-10'])
                ->assertStatus(422)->assertJsonPath('errors.project.0', $message);
            $this->postJson("/api/payroll-batches/{$batch->id}/submit")
                ->assertStatus(422)->assertJsonPath('errors.project.0', $message);
            $this->assertSame('draft', $batch->fresh()->workflow_status, $key);

            // Purchase request submit.
            $this->postJson("/api/purchase-requests/{$request->id}/submit")
                ->assertStatus(422)->assertJsonPath('errors.project.0', $message);
            $this->assertSame('draft', $request->fresh()->workflow_status, $key);

            // Realignment request.
            $this->actingAs($this->projectLeader)->postJson("/api/projects/{$this->project->id}/budget-requests", [
                'type' => 'realignment', 'from_lib_category_id' => $this->lineItem->id, 'to_lib_category_id' => $equipment->id,
                'amount' => 1000, 'justification' => 'Move funds to equipment.',
            ])->assertStatus(422)->assertJsonPath('errors.project.0', $message);
        }

        $this->assertSame(0, ApprovalRequest::where('type', 'budget_realignment')->count());
    }

    public function test_liquidation_is_allowed_for_closeout_and_terminated_but_refused_once_completed(): void
    {
        // A release takes one open liquidation at a time: each attempt liquidates its own release.
        $liquidate = fn (string $name) => $this->actingAs($this->projectLeader)->post("/api/projects/{$this->project->id}/budget-requests", [
            'type' => 'liquidation', 'amount' => 1200, 'justification' => 'Receipts for the release.',
            'project_tranche_id' => $this->releaseFunds()->id, 'files' => [$this->uniqueUpload($name)],
        ], ['Accept' => 'application/json']);
        $states = $this->closedStates();

        $this->putInState($states['for_closeout']);
        $liquidate('closeout.pdf')->assertCreated();

        $this->putInState($states['terminated']);
        $liquidate('terminated.pdf')->assertCreated();

        $this->putInState($states['completed']);
        $liquidate('completed.pdf')->assertStatus(422)
            ->assertJsonPath('errors.project.0', 'This project is completed; no new liquidation can be submitted.');

        $this->assertSame(2, ApprovalRequest::where('type', 'liquidation')->count());
    }

    public function test_expense_dates_must_be_within_the_project_period(): void
    {
        $this->releaseFunds();
        $this->actingAs($this->assistant);
        $url = "/api/projects/{$this->project->id}/expenses";

        $this->postJson($url, $this->expensePayload(['expense_date' => '2025-12-31']))
            ->assertStatus(422)->assertJsonPath('errors.expense_date.0', 'The date must be within the project period (Jan 1, 2026 to Dec 31, 2026).');
        $this->postJson($url, $this->expensePayload(['expense_date' => '2026-01-01']))->assertCreated();

        // The extended end date counts.
        AuditLogger::muted(fn () => $this->project->update(['end_date' => '2026-12-01', 'extended_end_date' => '2027-01-31']));
        $this->postJson($url, $this->expensePayload(['expense_date' => '2027-01-15']))->assertCreated();
        $this->postJson($url, $this->expensePayload(['expense_date' => '2027-02-01']))
            ->assertStatus(422)->assertJsonValidationErrors('expense_date');
    }

    // ---------------------------------------------------------------- reopen

    public function test_reopen_undoes_completed_or_terminated(): void
    {
        $this->actingAs($this->programLeader);
        $this->postJson($this->url('reopen'), ['reason' => 'Mistake'])->assertStatus(422)->assertJsonValidationErrors('project');

        $this->postJson($this->url('terminate'), ['terminated_at' => '2026-11-15', 'reason' => 'Wrong project'])->assertOk();
        $this->postJson($this->url('reopen'), [])->assertStatus(422)->assertJsonValidationErrors('reason');

        $this->postJson($this->url('reopen'), ['reason' => 'Terminated the wrong project'])
            ->assertOk()
            ->assertJsonPath('lifecycle.status', 'Ongoing')
            ->assertJsonPath('lifecycle.terminated_at', null)
            ->assertJsonPath('lifecycle.termination_reason', null);
        $this->assertSame(Project::STATUS_ONGOING, $this->status());

        $entry = AuditTrail::where('action', 'project_reopened')->sole();
        $this->assertSame('Terminated the wrong project', $entry->reason);
        $this->assertSame('Terminated', $entry->old_values['status']);
        $this->assertSame('Ongoing', $entry->new_values['status']);
        $this->assertSame('Wrong project', $entry->old_values['termination_reason']);

        // Spending is allowed again.
        $this->releaseFunds();
        $this->actingAs($this->assistant)->postJson("/api/projects/{$this->project->id}/expenses", $this->expensePayload())->assertCreated();
    }

    public function test_the_audit_log_names_each_action(): void
    {
        $this->endProject();
        $this->actingAs($this->programLeader);
        $this->postJson($this->url('extension'), ['end_date' => '2027-03-31', 'reference' => 'Letter 1'])->assertOk();
        $this->postJson($this->url('terminate'), ['terminated_at' => '2026-11-30', 'reason' => 'Stopped'])->assertOk();
        $this->postJson($this->url('reopen'), ['reason' => 'Mistake'])->assertOk();

        $this->assertSame(
            ['extension_recorded', 'project_terminated', 'project_reopened'],
            AuditTrail::where('model_type', 'Project')->orderBy('id')->pluck('action')->all()
        );
        $actions = collect($this->getJson('/api/program/audit')->assertOk()->json('entries') ?? [])->pluck('action.label')->filter()->values()->all();
        foreach (['Extension recorded', 'Project terminated', 'Project reopened'] as $label) {
            $this->assertContains($label, $actions);
        }
    }
}
