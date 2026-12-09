<?php

namespace Tests\Feature;

use App\Models\Expense;
use App\Models\LibCategory;
use App\Models\PayrollBatch;
use App\Models\ProjectTranche;
use App\Models\PurchaseRequest;
use App\Services\AuditLogger;
use App\Services\ProjectFinancialService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Storage;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * Funder money: nothing can be spent before funds are released, and
 * spending (verified + pending, funder share) cannot go over the released
 * total. The implementing agency counterpart is not limited by releases.
 */
class ReleaseLimitTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    private LibCategory $ps;

    protected function setUp(): void
    {
        parent::setUp();
        $this->buildWorkflowFixtures();
        config(['documents.disk' => 'local']);
        Storage::fake('local');
        $this->ps = AuditLogger::muted(fn () => LibCategory::create([
            'project_id' => $this->project->id, 'category_type' => 'PS',
            'line_item_name' => 'Salaries of project staff', 'allocated_amount' => 300000,
        ]));
    }

    private function capMessage(string $total, string $released): string
    {
        return "This would bring spending to ₱{$total}, more than the ₱{$released} released so far. Ask the Project Leader to request the next release.";
    }

    private function draftPurchaseRequest(float $amount = 3500): PurchaseRequest
    {
        return AuditLogger::muted(function () use ($amount) {
            $request = PurchaseRequest::create([
                'project_id' => $this->project->id, 'lib_category_id' => $this->lineItem->id, 'requested_by' => $this->assistant->id,
                'description' => 'Microscope slides', 'quantity' => 1, 'estimated_amount' => $amount, 'workflow_status' => 'draft',
            ]);
            $request->documents()->create([
                'uploaded_by' => $this->assistant->id, 'document_type' => 'quotation', 'file_name' => 'quote.pdf',
                'file_path' => 'documents/purchase-requests/' . $request->id . '/quote.pdf', 'disk' => 'local',
                'size' => 1024, 'mime' => 'application/pdf', 'uploaded_at' => now(),
            ]);

            return $request;
        });
    }

    private function preparePayroll(): PayrollBatch
    {
        $this->setHonorarium($this->researcher, 8800);
        $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/payroll", ['month' => '2026-11', 'lib_category_id' => $this->ps->id])
            ->assertCreated();

        return PayrollBatch::where('project_id', $this->project->id)->firstOrFail();
    }

    // ------------------------------------------------------------ before any release

    public function test_payroll_is_refused_before_any_release(): void
    {
        $this->setHonorarium($this->researcher, 8800);
        $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/payroll", ['month' => '2026-11', 'lib_category_id' => $this->ps->id])
            ->assertStatus(422)
            ->assertJsonPath('errors.amount.0', ProjectFinancialService::NO_RELEASE);
        $this->assertSame(0, PayrollBatch::count());

        // A batch prepared while a release counted cannot be routed once none does.
        $release = $this->releaseFunds();
        $batch = $this->preparePayroll();
        AuditLogger::muted(fn () => $release->update(['status' => 'upcoming', 'released_at' => null]));
        $this->startRouting($batch)
            ->assertStatus(422)
            ->assertJsonPath('errors.amount.0', ProjectFinancialService::NO_RELEASE);
        $this->assertSame('draft', $batch->fresh()->workflow_status);
    }

    public function test_a_purchase_request_can_be_drafted_but_not_routed_before_any_release(): void
    {
        // Drafts may still be saved.
        $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/purchase-requests", [
                'lib_category_id' => $this->lineItem->id, 'description' => 'Microscope slides', 'quantity' => 1, 'estimated_amount' => 3500,
            ])
            ->assertCreated();

        $request = $this->draftPurchaseRequest();
        $this->startRouting($request)
            ->assertStatus(422)
            ->assertJsonPath('errors.amount.0', ProjectFinancialService::NO_RELEASE);
        $this->assertSame('draft', $request->fresh()->workflow_status);
    }

    // ------------------------------------------------------------ the released total is the limit

    public function test_spending_may_reach_the_released_total_but_not_pass_it(): void
    {
        $this->releaseFunds(null, 10000);
        $this->expenseIn('verified', null, true, ['amount' => 4000]);

        // Over by a centavo: refused.
        $this->startRouting($this->draftPurchaseRequest(6000.01))
            ->assertStatus(422)
            ->assertJsonPath('errors.amount.0', $this->capMessage('10,000.01', '10,000.00'));

        // Equal to the released total: allowed.
        $this->startRouting($this->draftPurchaseRequest(6000))->assertCreated();

        // Nothing is left: another request on the funder is refused.
        $request = $this->draftPurchaseRequest(1);
        $this->startRouting($request)
            ->assertStatus(422)
            ->assertJsonPath('errors.amount.0', $this->capMessage('10,001.00', '10,000.00'));
    }

    public function test_the_released_line_is_on_the_balancing_query(): void
    {
        $this->actingAs($this->assistant)
            ->getJson("/api/projects/{$this->project->id}/balancing")
            ->assertOk()
            ->assertJsonPath('releases.has_release', false)
            ->assertJsonPath('releases.released', 0);

        $this->releaseFunds(null, 10000);
        $this->expenseIn('verified', null, true, ['amount' => 4000]);
        $this->expenseIn('submitted', null, true, ['amount' => 1500]);

        $releases = $this->getJson("/api/projects/{$this->project->id}/balancing")->assertOk()->json('releases');
        $this->assertTrue($releases['has_release']);
        $this->assertEquals(10000, $releases['released']);
        $this->assertEquals(5500, $releases['spent_pending']);
        $this->assertEquals(4500, $releases['left']);
    }

    public function test_payroll_over_the_released_total_is_refused(): void
    {
        // 8,800 for November; only 8,000 released.
        $this->releaseFunds(null, 8000);
        $this->setHonorarium($this->researcher, 8800);
        $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/payroll", ['month' => '2026-11', 'lib_category_id' => $this->ps->id])
            ->assertStatus(422)
            ->assertJsonPath('errors.amount.0', $this->capMessage('8,800.00', '8,000.00'));
        $this->assertSame(0, PayrollBatch::count());

        $this->releaseFunds(null, 800);
        $this->postJson("/api/projects/{$this->project->id}/payroll", ['month' => '2026-11', 'lib_category_id' => $this->ps->id])
            ->assertCreated();
    }

    // ------------------------------------------------------------ checked again on approval and verification

    public function test_the_limit_is_checked_again_at_the_cashier(): void
    {
        $release = $this->releaseFunds(null, 8800);
        $batch = $this->preparePayroll();
        $this->startRouting($batch)->assertCreated();

        // Another expense got in meanwhile: the check would pass the released total.
        $this->expenseIn('verified', null, true, ['amount' => 100]);
        $this->actingAs($this->assistant);
        foreach (['BUDGET', 'ACCOUNTING', 'CASHIER'] as $office) {
            $this->postJson("/api/payroll-batches/{$batch->id}/routing-steps", ['office' => $office, 'received_at' => now()->toDateString()])->assertOk();
        }
        $check = fn () => $this->postJson("/api/payroll-batches/{$batch->id}/issue-check", ['check_no' => 'CHK-9', 'date_issued' => now()->toDateString()]);
        $check()->assertStatus(422)
            ->assertJsonPath('errors.amount.0', 'This check would bring spending to ₱8,900.00, more than the ₱8,800.00 released so far. Ask the Project Leader to request the next release.');
        $this->assertSame('routing', $batch->fresh()->workflow_status);

        // The next release covers it.
        AuditLogger::muted(fn () => $release->update(['amount' => 8900]));
        $check()->assertOk();
        $this->assertSame('paid', $batch->fresh()->workflow_status);
        $this->assertSame(1, ProjectTranche::count());
    }
}
