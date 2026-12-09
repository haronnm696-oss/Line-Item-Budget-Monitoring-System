<?php

namespace Tests\Feature;

use App\Models\ApprovalRequest;
use App\Models\LibCategory;
use App\Models\Payroll;
use App\Models\PayrollBatch;
use App\Models\ProjectPersonnel;
use App\Models\ProjectTranche;
use App\Models\PurchaseRequest;
use App\Models\User;
use App\Services\AuditLogger;
use App\Services\PersonnelService;
use App\Services\ProgramDashboardService;
use App\Support\ReleaseLiquidation;
use Carbon\Carbon;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Storage;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * 1. Releases go out in planned-date order (ProjectTranche::sortByPlannedDate):
 *    a fund release request, and its approval, are only for the next
 *    unreleased release. A return is always allowed. The overdue release and
 *    the "next release" shown are that same release.
 * 2. A draft or returned expense / purchase request is edited and submitted
 *    only by the person who made it (payroll batches stay team work).
 * 3. Personnel with any payroll on the project cannot be removed.
 * 4. The project documents list leaves out payroll documents for users who
 *    may not see personnel pay.
 */
class ReleaseOrderAndRecordOwnershipTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    private User $assistant2;

    protected function setUp(): void
    {
        parent::setUp();
        config(['documents.disk' => 'local']);
        Storage::fake('local');
        $this->buildWorkflowFixtures();
        $this->assistant2 = AuditLogger::muted(fn () => $this->member('research-assistant'));
    }

    // ------------------------------------------------------------ 1. release order

    public function test_only_the_next_unreleased_release_can_be_requested(): void
    {
        // Numbers and dates disagree: Release 1 is planned after Release 2.
        $march = $this->release('2027-03-01');   // Release 1
        $december = $this->release('2026-12-01'); // Release 2, planned first

        $this->requestRelease($march)
            ->assertStatus(422)
            ->assertJsonPath('errors.project_tranche_id.0', 'Release 2 must be released first.');
        $this->assertSame(0, ApprovalRequest::where('type', 'disbursement')->count());

        $this->requestRelease($december)->assertCreated();

        // Once Release 2 is released, Release 1 is next.
        AuditLogger::muted(fn () => $december->update(['status' => 'released', 'released_at' => '2026-12-01']));
        $this->requestRelease($march)->assertCreated();
    }

    public function test_overdue_next_and_requestable_are_the_same_release_by_planned_date(): void
    {
        Carbon::setTestNow(Carbon::parse('2026-04-15 09:00', 'Asia/Manila'));
        try {
            $september = $this->release('2026-09-01'); // Release 1, planned Sep
            $march = $this->release('2026-03-01');     // Release 2, planned Mar (past)
            $this->assertSame([1, 2], [$september->release_number, $march->release_number]);

            // Overdue: Release 2 (the next by planned date), not the lowest number.
            $project = $this->project->fresh();
            $this->assertSame($march->id, ProgramDashboardService::nextUnreleasedRelease($project)->id);
            $this->assertSame($march->id, ProgramDashboardService::overdueRelease($project)->id);

            $rows = collect($this->actingAs($this->projectLeader)
                ->getJson("/api/projects/{$this->project->id}/tranches")->assertOk()->json('items'))->keyBy('id');
            $this->assertSame('overdue', $rows[$march->id]['display_status']);
            $this->assertNotSame('overdue', $rows[$september->id]['display_status']);
            // The labels keep their stored numbers.
            $this->assertSame(['Release 2', 'Release 1'], [$rows[$march->id]['name'], $rows[$september->id]['name']]);

            // The Project Leader's "next release" is Release 2 too.
            $this->getJson("/api/projects/{$this->project->id}/leader-overview")
                ->assertOk()->assertJsonPath('alerts.next_tranche.id', $march->id);

            // Only Release 2 can be requested.
            $this->requestRelease($september)
                ->assertStatus(422)
                ->assertJsonPath('errors.project_tranche_id.0', 'Release 2 must be released first.');
            $this->requestRelease($march)->assertCreated();
        } finally {
            Carbon::setTestNow();
        }
    }

    public function test_the_liquidation_reminder_lists_releases_by_planned_date(): void
    {
        $later = $this->release('2026-09-01');   // Release 1
        $earlier = $this->release('2026-03-01'); // Release 2
        AuditLogger::muted(function () use ($later, $earlier) {
            $earlier->update(['status' => 'released', 'released_at' => '2026-03-01']);
            $later->update(['status' => 'released', 'released_at' => '2026-09-01']);
        });

        $this->assertSame('Release 2 and Release 1 are not yet liquidated.', ReleaseLiquidation::warning($this->project));
    }

    public function test_a_resubmitted_fund_release_is_checked_again(): void
    {
        $first = $this->release('2026-12-01');  // Release 1
        $second = $this->release('2027-03-01'); // Release 2
        $id = $this->requestRelease($first)->assertCreated()->json('budget_request.id');
        $this->actingAs($this->programLeader)
            ->postJson("/api/program/approvals/{$id}/decision", ['decision' => 'returned', 'remarks' => 'Attach the work plan.'])
            ->assertOk();

        $this->actingAs($this->projectLeader)
            ->postJson("/api/budget-requests/{$id}/resubmit", [
                'project_tranche_id' => $second->id, 'justification' => 'Skip ahead.',
            ])
            ->assertStatus(422)
            ->assertJsonPath('errors.project_tranche_id.0', 'Release 1 must be released first.');
    }

    public function test_approving_a_release_out_of_order_is_refused_but_a_return_is_allowed(): void
    {
        $first = $this->release('2026-12-01');  // Release 1
        $second = $this->release('2027-03-01'); // Release 2
        // Requested while Release 1 was already released; Release 1 was then set back
        // (older data): the approval checks the order again.
        AuditLogger::muted(fn () => $first->update(['status' => 'released', 'released_at' => '2026-12-01']));
        $id = $this->requestRelease($second)->assertCreated()->json('budget_request.id');
        AuditLogger::muted(fn () => $first->update(['status' => 'due', 'released_at' => null]));

        $this->actingAs($this->programLeader)
            ->postJson("/api/program/approvals/{$id}/decision", ['decision' => 'approved'])
            ->assertStatus(422)
            ->assertJsonPath('errors.project_tranche_id.0', 'Release 1 must be released first.');
        $this->assertSame('pending', ApprovalRequest::find($id)->status);
        $this->assertNotSame('released', $second->fresh()->status);

        $this->postJson("/api/program/approvals/{$id}/decision", ['decision' => 'returned', 'remarks' => 'Release 1 first.'])
            ->assertOk();
        $this->assertTrue(ApprovalRequest::find($id)->isReturned());
    }

    public function test_approving_the_next_release_releases_it(): void
    {
        $first = $this->release('2026-12-01');
        $this->release('2027-03-01');
        $id = $this->requestRelease($first)->assertCreated()->json('budget_request.id');

        $this->actingAs($this->programLeader)
            ->postJson("/api/program/approvals/{$id}/decision", ['decision' => 'approved'])
            ->assertOk();
        $this->assertSame('released', $first->fresh()->status);
    }

    // ------------------------------------------------------------ 2. record ownership

    public function test_a_research_assistant_cannot_edit_or_submit_another_assistants_expense(): void
    {
        $this->releaseFunds();
        foreach (['draft', 'returned'] as $state) {
            $expense = $this->expenseIn($state, $this->assistant);

            $this->actingAs($this->assistant2)
                ->patchJson("/api/expenses/{$expense->id}", ['description' => 'Changed by someone else'])
                ->assertForbidden()->assertJsonPath('message', 'You can only edit expenses you recorded.');
            $this->postJson("/api/expenses/{$expense->id}/submit")
                ->assertForbidden()->assertJsonPath('message', 'You can only submit expenses you recorded.');
            $this->deleteJson("/api/expenses/{$expense->id}")
                ->assertForbidden()->assertJsonPath('message', 'You can only delete expenses you recorded.');

            $this->assertSame($state, $expense->fresh()->workflow_status);
            $this->assertSame('Field transport', $expense->fresh()->description);
        }

        // The recorder still can.
        $expense = $this->expenseIn('draft', $this->assistant);
        $this->actingAs($this->assistant)
            ->patchJson("/api/expenses/{$expense->id}", ['description' => 'Field transport (corrected)'])
            ->assertOk();
        $this->postJson("/api/expenses/{$expense->id}/submit")->assertOk();
        $this->assertSame('submitted', $expense->fresh()->workflow_status);
    }

    public function test_only_the_maker_edits_cancels_or_deletes_a_purchase_request(): void
    {
        $this->releaseFunds();
        $request = $this->draftRequest($this->assistant);

        $this->actingAs($this->assistant2)
            ->patchJson("/api/purchase-requests/{$request->id}", ['description' => 'Changed by someone else'])
            ->assertForbidden()->assertJsonPath('message', 'You can only edit purchase requests you made.');
        $this->deleteJson("/api/purchase-requests/{$request->id}")
            ->assertForbidden()->assertJsonPath('message', 'You can only delete purchase requests you made.');
        $this->postJson("/api/purchase-requests/{$request->id}/cancel", ['reason' => 'x'])->assertForbidden();
        // Finance/Admin never makes or changes purchase requests.
        $this->actingAs($this->finance)
            ->patchJson("/api/purchase-requests/{$request->id}", ['description' => 'Changed by someone else'])->assertForbidden();
        $this->startRouting($request, $this->finance)->assertForbidden();
        $this->assertSame('draft', $request->fresh()->workflow_status);
        $this->assertSame('Laboratory glassware set', $request->fresh()->description);

        // Returned: still the maker's only.
        AuditLogger::muted(fn () => $request->update(['workflow_status' => 'returned', 'return_reason' => 'Add a quotation.']));
        $this->actingAs($this->assistant2)
            ->patchJson("/api/purchase-requests/{$request->id}", ['description' => 'Changed by someone else'])
            ->assertForbidden();

        $this->actingAs($this->assistant)
            ->patchJson("/api/purchase-requests/{$request->id}", ['description' => 'Laboratory glassware (corrected)'])
            ->assertOk();
        AuditLogger::muted(fn () => $request->update(['workflow_status' => 'draft']));
        $this->startRouting($request->fresh())->assertCreated();
        $this->assertSame('routing', $request->fresh()->workflow_status);
    }

    public function test_the_lists_only_offer_edit_submit_and_delete_to_the_maker(): void
    {
        $this->releaseFunds();
        $expense = $this->expenseIn('draft', $this->assistant);
        $request = $this->draftRequest($this->assistant);
        $base = "/api/projects/{$this->project->id}/my-submissions";

        $mine = $this->actingAs($this->assistant)->getJson("{$base}/expense/{$expense->id}")->assertOk();
        $this->assertSame([true, true, true], [$mine->json('item.can_edit'), $mine->json('item.can_submit'), $mine->json('item.can_delete')]);
        $theirs = $this->actingAs($this->assistant2)->getJson("{$base}/expense/{$expense->id}")->assertOk();
        $this->assertSame([false, false, false], [$theirs->json('item.can_edit'), $theirs->json('item.can_submit'), $theirs->json('item.can_delete')]);

        $theirs = $this->actingAs($this->assistant2)->getJson("{$base}/purchase_request/{$request->id}")->assertOk();
        $this->assertSame([false, false, false], [$theirs->json('item.can_edit'), $theirs->json('item.can_submit'), $theirs->json('item.can_delete')]);
    }

    // ------------------------------------------------------------ 3. personnel with payroll

    public function test_personnel_with_payroll_on_the_project_cannot_be_removed(): void
    {
        $ps = $this->psLine();
        $this->setHonorarium($this->researcher, 30000);
        $record = ProjectPersonnel::where('project_id', $this->project->id)->where('user_id', $this->researcher->id)->sole();

        // Any status counts, even a draft row.
        foreach (['draft', 'verified'] as $status) {
            $row = AuditLogger::muted(fn () => Payroll::create([
                'project_id' => $this->project->id, 'lib_category_id' => $ps->id, 'personnel_id' => $this->researcher->id,
                'computed_by' => $this->assistant->id, 'pay_month' => $status === 'draft' ? 10 : 9, 'pay_year' => 2026,
                'basic_rate' => 30000, 'gross_pay' => 30000, 'net_pay' => 30000,
                'status' => $status === 'verified' ? 'approved' : 'draft', 'workflow_status' => $status,
            ]));

            $this->actingAs($this->programLeader)->deleteJson("/api/program/personnel/{$record->id}")
                ->assertStatus(422)
                ->assertJsonPath('errors.personnel.0', PersonnelService::HAS_PAYROLL);
            $this->assertNotNull($record->fresh());
            AuditLogger::muted(fn () => $row->delete());
        }

        // Payroll on another project does not count; without payroll here it can be removed.
        AuditLogger::muted(fn () => Payroll::create([
            'project_id' => $this->otherProject->id, 'lib_category_id' => $ps->id, 'personnel_id' => $this->researcher->id,
            'computed_by' => $this->assistant->id, 'pay_month' => 8, 'pay_year' => 2026,
            'basic_rate' => 30000, 'gross_pay' => 30000, 'net_pay' => 30000, 'status' => 'draft', 'workflow_status' => 'draft',
        ]));
        $this->actingAs($this->programLeader)->deleteJson("/api/program/personnel/{$record->id}")->assertSuccessful();
        $this->assertNull($record->fresh());
    }

    // ------------------------------------------------------------ 4. documents list

    public function test_payroll_documents_are_listed_only_for_users_who_may_see_personnel_pay(): void
    {
        $this->releaseFunds();
        $expense = $this->expenseIn('draft', $this->assistant);
        $batch = AuditLogger::muted(fn () => PayrollBatch::create([
            'project_id' => $this->project->id, 'pay_year' => 2026, 'pay_month' => 11,
            'prepared_by' => $this->assistant->id, 'workflow_status' => 'draft',
        ]));
        AuditLogger::muted(fn () => $this->payrollFileFor($batch, $this->assistant));
        $url = "/api/projects/{$this->project->id}/documents";

        foreach ([$this->assistant, $this->finance, $this->projectLeader, $this->programLeader] as $user) {
            $types = collect($this->actingAs($user)->getJson($url)->assertOk()->json('documents'))->pluck('record.type')->sort()->values()->all();
            $this->assertSame(['expense', 'payroll'], $types);
        }

        // A Researcher sees the expense receipt, never the payroll file.
        $types = collect($this->actingAs($this->researcher)->getJson($url)->assertOk()->json('documents'))->pluck('record.type')->all();
        $this->assertSame(['expense'], $types);
        $this->assertSame([], $this->getJson("{$url}?record=payroll")->assertOk()->json('documents'));
        $this->assertNotEmpty($expense->documents()->get());
    }

    // ------------------------------------------------------------ helpers

    private function release(string $planned): ProjectTranche
    {
        return AuditLogger::muted(fn () => ProjectTranche::create([
            'project_id' => $this->project->id,
            'sequence' => (int) ProjectTranche::where('project_id', $this->project->id)->max('sequence') + 1,
            'name' => 'Release', 'amount' => 250000, 'status' => 'due', 'planned_release_date' => $planned,
        ]));
    }

    private function requestRelease(ProjectTranche $tranche)
    {
        return $this->actingAs($this->projectLeader)
            ->postJson("/api/projects/{$this->project->id}/budget-requests", [
                'type' => 'fund_release', 'project_tranche_id' => $tranche->id, 'justification' => 'Fieldwork.',
            ]);
    }

    private function draftRequest(User $by): PurchaseRequest
    {
        return AuditLogger::muted(function () use ($by) {
            $request = PurchaseRequest::create([
                'project_id' => $this->project->id, 'lib_category_id' => $this->lineItem->id,
                'description' => 'Laboratory glassware set', 'quantity' => 3, 'estimated_amount' => 4500,
                'requested_by' => $by->id, 'workflow_status' => 'draft',
            ]);
            $request->documents()->create([
                'uploaded_by' => $by->id, 'document_type' => 'quotation', 'file_name' => 'q.pdf',
                'file_path' => 'documents/purchase-requests/q.pdf', 'disk' => 'local', 'uploaded_at' => now(),
            ]);

            return $request;
        });
    }

    private function psLine(): LibCategory
    {
        return AuditLogger::muted(fn () => LibCategory::create([
            'project_id' => $this->project->id, 'category_type' => 'PS',
            'line_item_name' => 'Honoraria', 'allocated_amount' => 900000,
        ]));
    }
}
