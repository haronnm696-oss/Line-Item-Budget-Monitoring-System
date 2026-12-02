<?php

namespace Tests\Feature;

use App\Models\ApprovalRequest;
use App\Models\Liquidation;
use App\Models\ProjectTranche;
use App\Services\AuditLogger;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Notification;
use Illuminate\Support\Facades\Storage;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * The liquidation Release picker: GET /api/projects/{project}/tranches tells
 * each release's liquidation_status ("approved" | "pending" | null), and a
 * liquidation is refused while nothing has been released.
 */
class LiquidationReleasePickerTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    protected function setUp(): void
    {
        parent::setUp();
        config(['documents.disk' => 'local']);
        Storage::fake('local');
        Notification::fake();
        $this->buildWorkflowFixtures();
    }

    private function liquidate(?int $trancheId)
    {
        return $this->actingAs($this->projectLeader)->post("/api/projects/{$this->project->id}/budget-requests", array_filter([
            'type' => 'liquidation', 'amount' => 1000, 'justification' => 'Receipts for the release.',
            'project_tranche_id' => $trancheId, 'files' => [$this->uniqueUpload('l-' . uniqid() . '.pdf', 40)],
        ], fn ($value) => $value !== null), ['Accept' => 'application/json']);
    }

    /** @return array<int, string|null> release id => liquidation_status */
    private function statuses(): array
    {
        return collect($this->actingAs($this->projectLeader)->getJson("/api/projects/{$this->project->id}/tranches")
            ->assertOk()->json('items'))
            ->mapWithKeys(fn (array $item) => [$item['id'] => $item['liquidation_status']])
            ->all();
    }

    public function test_each_release_tells_its_liquidation_status(): void
    {
        $pending = $this->releaseFunds();
        $approved = $this->releaseFunds();
        $legacy = $this->releaseFunds();
        $legacyApproved = $this->releaseFunds();
        $free = $this->releaseFunds();
        $returned = $this->releaseFunds();
        $scheduled = AuditLogger::muted(fn () => ProjectTranche::create([
            'project_id' => $this->project->id, 'sequence' => 1, 'name' => 'Later', 'amount' => 1000,
            'status' => 'upcoming', 'planned_release_date' => '2026-12-20',
        ]));

        $this->liquidate($pending->id)->assertCreated();
        $approvedId = $this->liquidate($approved->id)->assertCreated()->json('budget_request.id');
        $this->actingAs($this->programLeader)->postJson("/api/program/approvals/{$approvedId}/decision", ['decision' => 'approved'])->assertOk();
        $returnedId = $this->liquidate($returned->id)->assertCreated()->json('budget_request.id');
        $this->actingAs($this->programLeader)->postJson("/api/program/approvals/{$returnedId}/decision", ['decision' => 'returned', 'remarks' => 'Wrong ORs.'])->assertOk();
        AuditLogger::muted(function () use ($legacy, $legacyApproved) {
            Liquidation::create(['project_id' => $this->project->id, 'project_tranche_id' => $legacy->id, 'title' => 'Old', 'amount' => 500, 'due_date' => '2026-06-30', 'status' => 'pending']);
            Liquidation::create(['project_id' => $this->project->id, 'project_tranche_id' => $legacyApproved->id, 'title' => 'Old', 'amount' => 500, 'due_date' => '2026-06-30', 'status' => 'approved']);
        });

        $statuses = $this->statuses();
        $this->assertSame('pending', $statuses[$pending->id]);
        $this->assertSame('approved', $statuses[$approved->id]);
        $this->assertSame('pending', $statuses[$legacy->id], 'an older liquidation record counts');
        $this->assertSame('approved', $statuses[$legacyApproved->id]);
        $this->assertNull($statuses[$free->id]);
        $this->assertNull($statuses[$returned->id], 'a returned liquidation no longer holds its release');
        $this->assertNull($statuses[$scheduled->id]);
    }

    public function test_the_statuses_take_one_query_for_every_release(): void
    {
        foreach (range(1, 4) as $i) {
            $this->liquidate($this->releaseFunds()->id)->assertCreated();
        }
        // [queries touching liquidations, of which the liquidation_status UNION]
        $count = function (): array {
            DB::flushQueryLog();
            DB::enableQueryLog();
            $this->actingAs($this->projectLeader)->getJson("/api/projects/{$this->project->id}/tranches")->assertOk();
            $queries = collect(DB::getQueryLog())->pluck('query')->filter(fn (string $q) => str_contains($q, 'liquidations'));
            DB::disableQueryLog();

            return [$queries->count(), $queries->filter(fn (string $q) => stripos($q, 'union all') !== false)->count()];
        };

        [$before, $union] = $count();
        $this->assertSame(1, $union, 'one query for the statuses of every release');
        foreach (range(1, 3) as $i) {
            $this->liquidate($this->releaseFunds()->id)->assertCreated();
        }
        $this->assertSame([$before, 1], $count(), 'no extra query per release');
    }

    public function test_an_approved_liquidation_wins_over_an_older_pending_record(): void
    {
        $release = $this->releaseFunds();
        $id = $this->liquidate($release->id)->assertCreated()->json('budget_request.id');
        $this->actingAs($this->programLeader)->postJson("/api/program/approvals/{$id}/decision", ['decision' => 'approved'])->assertOk();
        AuditLogger::muted(fn () => Liquidation::create([
            'project_id' => $this->project->id, 'project_tranche_id' => $release->id, 'title' => 'Old', 'amount' => 500, 'due_date' => '2026-06-30', 'status' => 'pending',
        ]));

        $this->assertSame('approved', $this->statuses()[$release->id]);
    }

    public function test_nothing_can_be_liquidated_before_the_first_release(): void
    {
        $message = 'Nothing has been released yet, so there is nothing to liquidate.';
        $scheduled = AuditLogger::muted(fn () => ProjectTranche::create([
            'project_id' => $this->project->id, 'sequence' => 1, 'name' => 'First', 'amount' => 250000,
            'status' => 'upcoming', 'planned_release_date' => '2026-12-20',
        ]));

        // Without a release, and naming a release that is only scheduled.
        $this->liquidate(null)->assertStatus(422)->assertJsonPath('errors.project_tranche_id.0', $message);
        $this->liquidate($scheduled->id)->assertStatus(422)->assertJsonPath('errors.project_tranche_id.0', $message);
        $this->assertSame(0, ApprovalRequest::where('type', 'liquidation')->count());

        // Once something is released, the release is always required.
        $released = $this->releaseFunds();
        $this->liquidate(null)->assertStatus(422)
            ->assertJsonPath('errors.project_tranche_id.0', 'Choose the release this liquidation is for.');
        $this->liquidate($released->id)->assertCreated();
    }

    public function test_a_resubmitted_liquidation_also_needs_something_released(): void
    {
        // An older returned liquidation with no release, from before this rule.
        $id = AuditLogger::muted(fn () => ApprovalRequest::create([
            'project_id' => $this->project->id, 'type' => 'liquidation', 'title' => 'Liquidation', 'amount' => 1000,
            'requested_by' => $this->projectLeader->id, 'justification' => 'Old request.', 'status' => 'rejected',
            'review_notes' => 'Add the ORs.', 'reviewed_by' => $this->programLeader->id, 'reviewed_at' => now(),
        ])->id);

        $this->actingAs($this->projectLeader)->post("/api/budget-requests/{$id}/resubmit", [
            'amount' => 1000, 'justification' => 'ORs attached.', 'files' => [$this->uniqueUpload('ors.pdf')],
        ], ['Accept' => 'application/json'])->assertStatus(422)
            ->assertJsonPath('errors.project_tranche_id.0', 'Nothing has been released yet, so there is nothing to liquidate.');
        $this->assertTrue(ApprovalRequest::findOrFail($id)->isReturned());
    }
}
