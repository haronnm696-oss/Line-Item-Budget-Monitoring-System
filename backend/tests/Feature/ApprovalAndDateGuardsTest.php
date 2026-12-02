<?php

namespace Tests\Feature;

use App\Models\ApprovalRequest;
use App\Models\LibCategory;
use App\Models\ProjectTranche;
use App\Services\AuditLogger;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Notification;
use Illuminate\Support\Facades\Storage;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * Guards on approvals and project dates:
 *  1. a realignment never moves more than the source line has available;
 *  2. approving a release, realignment or liquidation follows the project status;
 *  3. a liquidation names a released release, once, for at most its amount;
 *  4. a start date sent alone stays before the end date and the extension;
 *  5. the end date stays before a recorded extended end date.
 *
 * Today is 2026-12-01 (TestCase::TODAY); WF-001 runs 2026-01-01 .. 2026-12-31.
 * Supplies ($this->lineItem) has 500,000 allocated.
 */
class ApprovalAndDateGuardsTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    private LibCategory $equipment;

    protected function setUp(): void
    {
        parent::setUp();
        config(['documents.disk' => 'local']);
        Storage::fake('local');
        Notification::fake();
        $this->buildWorkflowFixtures();
        $this->equipment = AuditLogger::muted(fn () => LibCategory::create([
            'project_id' => $this->project->id, 'category_type' => 'MOOE',
            'line_item_name' => 'Equipment', 'allocated_amount' => 50000,
        ]));
    }

    private function requestsUrl(): string
    {
        return "/api/projects/{$this->project->id}/budget-requests";
    }

    private function realignment(float $amount)
    {
        return $this->actingAs($this->projectLeader)->postJson($this->requestsUrl(), [
            'type' => 'realignment',
            'from_lib_category_id' => $this->lineItem->id,
            'to_lib_category_id' => $this->equipment->id,
            'amount' => $amount,
            'justification' => 'Move savings to equipment.',
        ]);
    }

    private function liquidation(array $extra = [])
    {
        return $this->actingAs($this->projectLeader)->post($this->requestsUrl(), array_merge([
            'type' => 'liquidation', 'title' => 'Liquidation', 'amount' => 1000,
            'justification' => 'Receipts for the release.', 'files' => [$this->uniqueUpload('l-' . uniqid() . '.pdf', 40)],
        ], $extra), ['Accept' => 'application/json']);
    }

    private function decide(int $id, string $decision, ?string $remarks = null)
    {
        return $this->actingAs($this->programLeader)->postJson("/api/program/approvals/{$id}/decision", array_filter([
            'decision' => $decision, 'remarks' => $remarks,
        ]));
    }

    private function scheduledTranche(float $amount = 100000): ProjectTranche
    {
        return AuditLogger::muted(fn () => ProjectTranche::create([
            'project_id' => $this->project->id, 'sequence' => 2, 'name' => 'Second release', 'amount' => $amount,
            'status' => 'upcoming', 'planned_release_date' => '2026-12-15',
        ]));
    }

    // ---------------------------------------------------------------- 1. realignment balance

    public function test_approving_a_realignment_checks_what_the_source_line_has_available(): void
    {
        $id = $this->realignment(300000)->assertCreated()->json('budget_request.id');

        // While it waited, 300,000 of Supplies was spent: only 200,000 is left.
        AuditLogger::muted(fn () => $this->expenseIn('verified', null, true, ['amount' => 300000]));

        $this->decide($id, 'approved')
            ->assertStatus(422)
            ->assertJsonPath('errors.payload.0', 'This realignment cannot be approved: Supplies has only ₱200,000.00 available (allocated minus spent and pending), less than the ₱300,000.00 requested. Return it so the Project Leader can lower the amount.');

        $this->assertSame('pending', ApprovalRequest::findOrFail($id)->status);
        $this->assertSame(500000.0, (float) $this->lineItem->fresh()->allocated_amount);
        $this->assertSame(50000.0, (float) $this->equipment->fresh()->allocated_amount);

        // Pending (not yet verified) spending counts too: 50,000 left.
        $this->decide($id, 'returned', 'Lower the amount.')->assertOk();
        AuditLogger::muted(fn () => $this->expenseIn('submitted', null, true, ['amount' => 150000]));
        $small = $this->realignment(50000)->assertCreated()->json('budget_request.id');
        $this->decide($small, 'approved')->assertOk();
        $this->assertSame(450000.0, (float) $this->lineItem->fresh()->allocated_amount);
    }

    public function test_a_realignment_request_counts_other_pending_realignments_from_the_same_line(): void
    {
        $first = $this->realignment(300000)->assertCreated()->json('budget_request.id');

        // 500,000 available, 300,000 already asked for: 200,000 left.
        $this->realignment(250000)
            ->assertStatus(422)
            ->assertJsonPath('errors.amount.0', 'The source line item has only ₱200,000.00 available, after ₱300,000.00 held by other pending realignment requests.');
        $this->realignment(200000)->assertCreated();

        // A resubmitted request does not hold its own amount against itself.
        $this->decide($first, 'returned', 'Lower it a little.')->assertOk();
        $this->actingAs($this->projectLeader)->postJson("/api/budget-requests/{$first}/resubmit", [
            'from_lib_category_id' => $this->lineItem->id, 'to_lib_category_id' => $this->equipment->id,
            'amount' => 300000, 'justification' => 'Same amount, now justified.',
        ])->assertOk()->assertJsonPath('budget_request.status', 'pending');

        $this->assertSame(2, ApprovalRequest::where('type', 'budget_realignment')->where('status', 'pending')->count());
    }

    // ---------------------------------------------------------------- 2. project status on approval

    public function test_approving_a_release_or_realignment_is_refused_once_spending_is_closed(): void
    {
        $tranche = $this->scheduledTranche();
        $release = $this->actingAs($this->projectLeader)->postJson($this->requestsUrl(), [
            'type' => 'fund_release', 'project_tranche_id' => $tranche->id, 'justification' => 'More funds.',
        ])->assertCreated()->json('budget_request.id');
        $realign = $this->realignment(1000)->assertCreated()->json('budget_request.id');

        // The project ended yesterday: For closeout.
        AuditLogger::muted(fn () => $this->project->update(['end_date' => '2026-11-30']));
        $message = 'This project is for closeout; no new spending can be recorded.';

        $this->decide($release, 'approved')->assertStatus(422)->assertJsonPath('errors.project.0', $message);
        $this->decide($realign, 'approved')->assertStatus(422)->assertJsonPath('errors.project.0', $message);
        $this->assertNotSame('released', $tranche->fresh()->status);
        $this->assertSame(500000.0, (float) $this->lineItem->fresh()->allocated_amount);
        $this->assertSame('pending', ApprovalRequest::findOrFail($release)->status);

        // A return is always allowed.
        $this->decide($release, 'returned', 'The project has ended.')->assertOk();
        $this->decide($realign, 'returned', 'The project has ended.')->assertOk();
    }

    public function test_approving_a_liquidation_is_refused_once_the_project_is_completed(): void
    {
        $tranche = $this->releaseFunds();
        $closeout = $this->liquidation(['project_tranche_id' => $tranche->id])->assertCreated()->json('budget_request.id');

        // For closeout still allows liquidation.
        AuditLogger::muted(fn () => $this->project->update(['end_date' => '2026-11-30']));
        $this->decide($closeout, 'approved')->assertOk();

        $other = $this->releaseFunds();
        $completed = $this->liquidation(['project_tranche_id' => $other->id])->assertCreated()->json('budget_request.id');
        AuditLogger::muted(fn () => $this->project->update(['status' => 'completed']));

        $this->decide($completed, 'approved')->assertStatus(422)
            ->assertJsonPath('errors.project.0', 'This project is completed; no new liquidation can be submitted.');
        $this->assertSame('pending', ApprovalRequest::findOrFail($completed)->status);
        $this->decide($completed, 'returned', 'Project already completed.')->assertOk();
    }

    // ---------------------------------------------------------------- 3. liquidation rules

    public function test_a_liquidation_must_name_a_released_release(): void
    {
        $this->releaseFunds();
        $scheduled = $this->scheduledTranche();

        $this->liquidation(['project_tranche_id' => $scheduled->id])->assertStatus(422)
            ->assertJsonPath('errors.project_tranche_id.0', $scheduled->fresh()->releaseLabel() . ' has not been released yet; only a released release can be liquidated.');
        $this->assertSame(0, ApprovalRequest::where('type', 'liquidation')->count());
    }

    public function test_a_release_is_liquidated_only_once_at_a_time(): void
    {
        $tranche = $this->releaseFunds();
        $message = $tranche->releaseLabel() . ' already has a pending or approved liquidation.';
        $first = $this->liquidation(['project_tranche_id' => $tranche->id])->assertCreated()->json('budget_request.id');

        // Pending: refused.
        $this->liquidation(['project_tranche_id' => $tranche->id])->assertStatus(422)
            ->assertJsonPath('errors.project_tranche_id.0', $message);

        // Returned: its maker resubmits the same request (it does not block itself).
        $this->decide($first, 'returned', 'Add the ORs.')->assertOk();
        $this->actingAs($this->projectLeader)->post("/api/budget-requests/{$first}/resubmit", [
            'project_tranche_id' => $tranche->id, 'amount' => 1000, 'justification' => 'ORs attached.',
        ], ['Accept' => 'application/json'])->assertOk()->assertJsonPath('budget_request.status', 'pending');

        // Approved: still refused.
        $this->decide($first, 'approved')->assertOk();
        $this->liquidation(['project_tranche_id' => $tranche->id])->assertStatus(422)
            ->assertJsonPath('errors.project_tranche_id.0', $message);
        $this->assertSame(1, ApprovalRequest::where('type', 'liquidation')->count());
    }

    public function test_a_liquidation_cannot_be_more_than_its_release(): void
    {
        $tranche = $this->releaseFunds(null, 250000);

        $this->liquidation(['project_tranche_id' => $tranche->id, 'amount' => '250,000.01'])->assertStatus(422)
            ->assertJsonPath('errors.amount.0', 'The liquidation amount cannot be more than ' . $tranche->releaseLabel() . ' (₱250,000.00).');
        $this->liquidation(['project_tranche_id' => $tranche->id, 'amount' => '250,000.00'])->assertCreated();
    }

    // ---------------------------------------------------------------- 4 and 5. project dates

    public function test_a_start_date_sent_alone_must_be_before_the_end_date(): void
    {
        $url = "/api/program/projects/{$this->project->id}";
        $this->actingAs($this->programLeader);

        $this->patchJson($url, ['start_date' => '2027-01-15'])->assertStatus(422)
            ->assertJsonPath('errors.start_date.0', 'The start date must be before the end date (Dec 31, 2026).');
        $this->patchJson($url, ['start_date' => '2026-12-31'])->assertStatus(422)->assertJsonValidationErrors('start_date');
        $this->assertSame('2026-01-01', $this->project->fresh()->start_date->toDateString());

        $this->patchJson($url, ['start_date' => '2026-02-01'])->assertOk();
        $this->assertSame('2026-02-01', $this->project->fresh()->start_date->toDateString());
    }

    public function test_a_start_date_cannot_be_after_the_extended_end_date(): void
    {
        AuditLogger::muted(fn () => $this->project->update(['extended_end_date' => '2027-03-31']));
        $url = "/api/program/projects/{$this->project->id}";
        $this->actingAs($this->programLeader);

        // Both dates sent: the end date is after the start, but the start is past the extension.
        $this->patchJson($url, ['start_date' => '2027-04-01', 'end_date' => '2027-05-01'])->assertStatus(422)
            ->assertJsonPath('errors.start_date.0', 'The start date cannot be after the extended end date (Mar 31, 2027).');
        $this->assertSame('2026-01-01', $this->project->fresh()->start_date->toDateString());
    }

    public function test_the_end_date_stays_before_a_recorded_extension(): void
    {
        AuditLogger::muted(fn () => $this->project->update(['extended_end_date' => '2027-03-31']));
        $url = "/api/program/projects/{$this->project->id}";
        $this->actingAs($this->programLeader);
        $message = 'The end date must be before the extended end date (Mar 31, 2027). To move the end date later, record a new extension in the Project status card.';

        foreach (['2027-03-31', '2027-06-30'] as $end) {
            $this->patchJson($url, ['end_date' => $end])->assertStatus(422)->assertJsonPath('errors.end_date.0', $message);
        }
        $project = $this->project->fresh();
        $this->assertSame('2026-12-31', $project->end_date->toDateString());
        $this->assertSame('2027-03-31', $project->currentEndDate()->toDateString());

        // Earlier than the extension is fine.
        $this->patchJson($url, ['end_date' => '2027-01-31'])->assertOk();
        $this->assertSame('2027-01-31', $this->project->fresh()->end_date->toDateString());

        // Without an extension, the end date moves freely.
        AuditLogger::muted(fn () => $this->project->update(['extended_end_date' => null]));
        $this->patchJson($url, ['end_date' => '2027-06-30'])->assertOk();
    }
}
