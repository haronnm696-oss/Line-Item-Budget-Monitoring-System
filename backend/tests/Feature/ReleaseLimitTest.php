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

    public function test_an_expense_is_refused_before_any_release(): void
    {
        $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/expenses", $this->expensePayload())
            ->assertStatus(422)
            ->assertJsonPath('errors.amount.0', ProjectFinancialService::NO_RELEASE);
        $this->assertSame(0, Expense::count());

        // An older draft cannot be submitted either.
        $draft = $this->expenseIn('draft');
        $this->postJson("/api/expenses/{$draft->id}/submit")
            ->assertStatus(422)
            ->assertJsonPath('errors.amount.0', ProjectFinancialService::NO_RELEASE);
        $this->assertSame('draft', $draft->fresh()->workflow_status);
    }

    public function test_the_project_leaders_record_transaction_is_refused_before_any_release(): void
    {
        $this->actingAs($this->projectLeader)
            ->postJson("/api/projects/{$this->project->id}/expenses", $this->expensePayload())
            ->assertStatus(422)
            ->assertJsonPath('errors.amount.0', ProjectFinancialService::NO_RELEASE);
        $this->assertSame(0, Expense::count());
    }

    public function test_payroll_is_refused_before_any_release(): void
    {
        $this->setHonorarium($this->researcher, 8800);
        $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/payroll", ['month' => '2026-11', 'lib_category_id' => $this->ps->id])
            ->assertStatus(422)
            ->assertJsonPath('errors.amount.0', ProjectFinancialService::NO_RELEASE);
        $this->assertSame(0, PayrollBatch::count());

        // A batch prepared while a release counted cannot be submitted once none does.
        $release = $this->releaseFunds();
        $batch = $this->preparePayroll();
        $this->payrollFileFor($batch, $this->assistant);
        AuditLogger::muted(fn () => $release->update(['status' => 'upcoming', 'released_at' => null]));
        $this->postJson("/api/payroll-batches/{$batch->id}/submit")
            ->assertStatus(422)
            ->assertJsonPath('errors.amount.0', ProjectFinancialService::NO_RELEASE);
        $this->assertSame('draft', $batch->fresh()->workflow_status);
    }

    public function test_a_purchase_request_can_be_drafted_but_not_submitted_before_any_release(): void
    {
        // Drafts may still be saved.
        $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/purchase-requests", [
                'lib_category_id' => $this->lineItem->id, 'description' => 'Microscope slides', 'quantity' => 1, 'estimated_amount' => 3500,
            ])
            ->assertCreated();

        $request = $this->draftPurchaseRequest();
        $this->postJson("/api/purchase-requests/{$request->id}/submit")
            ->assertStatus(422)
            ->assertJsonPath('errors.items.0', ProjectFinancialService::NO_RELEASE);
        $this->assertSame('draft', $request->fresh()->workflow_status);
    }

    public function test_a_counterpart_expense_is_allowed_before_any_release(): void
    {
        $shared = AuditLogger::muted(fn () => LibCategory::create([
            'project_id' => $this->project->id, 'category_type' => 'MOOE', 'line_item_name' => 'Travel',
            'allocated_amount' => 50000, 'funder_amount' => 30000, 'implementing_agency_amount' => 20000,
        ]));

        $id = $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/expenses", $this->expensePayload([
                'lib_category_id' => $shared->id, 'funding_source' => LibCategory::SOURCE_COUNTERPART, 'amount' => 5000,
            ]))
            ->assertCreated()
            ->json('expense.id');
        $expense = Expense::findOrFail($id);
        $this->receiptFor($expense, $this->assistant);
        $this->postJson("/api/expenses/{$id}/submit")->assertOk()->assertJsonPath('expense.workflow_status', 'submitted');
        $this->actingAs($this->projectLeader)->postJson("/api/expenses/{$id}/endorse")->assertOk();
        $this->actingAs($this->finance)->postJson("/api/expenses/{$id}/verify")->assertOk();

        // The same expense on the funder's share is refused.
        $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/expenses", $this->expensePayload(['lib_category_id' => $shared->id, 'amount' => 5000]))
            ->assertStatus(422)
            ->assertJsonPath('errors.amount.0', ProjectFinancialService::NO_RELEASE);
    }

    // ------------------------------------------------------------ the released total is the limit

    public function test_spending_may_reach_the_released_total_but_not_pass_it(): void
    {
        $this->releaseFunds(null, 10000);
        $this->expenseIn('verified', null, true, ['amount' => 4000]);

        $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/expenses", $this->expensePayload(['amount' => 6000.01]))
            ->assertStatus(422)
            ->assertJsonPath('errors.amount.0', $this->capMessage('10,000.01', '10,000.00'));

        // Equal to the released total: allowed, and it can be submitted.
        $id = $this->postJson("/api/projects/{$this->project->id}/expenses", $this->expensePayload(['amount' => 6000]))
            ->assertCreated()
            ->json('expense.id');
        $this->receiptFor(Expense::findOrFail($id), $this->assistant);
        $this->postJson("/api/expenses/{$id}/submit")->assertOk();

        // Nothing is left: a purchase request on the funder is refused too.
        $request = $this->draftPurchaseRequest(1);
        $this->postJson("/api/purchase-requests/{$request->id}/submit")
            ->assertStatus(422)
            ->assertJsonPath('errors.items.0', $this->capMessage('10,001.00', '10,000.00'));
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

    public function test_the_limit_is_checked_again_when_an_expense_is_approved_and_verified(): void
    {
        $this->releaseFunds(null, 10000);
        // Two expenses that passed their checks while the other was not counted yet (a race).
        $submitted = $this->expenseIn('submitted', null, true, ['amount' => 6000]);
        $endorsed = $this->expenseIn('endorsed', null, true, ['amount' => 5000, 'pl_reviewed_by' => $this->projectLeader->id, 'pl_reviewed_at' => now()]);

        $this->actingAs($this->projectLeader)->postJson("/api/expenses/{$submitted->id}/endorse")
            ->assertStatus(422)
            ->assertJsonPath('errors.amount.0', $this->capMessage('11,000.00', '10,000.00'));
        $this->actingAs($this->finance)->postJson("/api/expenses/{$endorsed->id}/verify")
            ->assertStatus(422)
            ->assertJsonPath('errors.amount.0', $this->capMessage('11,000.00', '10,000.00'));
        $this->assertSame('submitted', $submitted->fresh()->workflow_status);
        $this->assertSame('endorsed', $endorsed->fresh()->workflow_status);

        // The next release covers both.
        $this->releaseFunds(null, 1000);
        $this->actingAs($this->projectLeader)->postJson("/api/expenses/{$submitted->id}/endorse")->assertOk();
        $this->actingAs($this->finance)->postJson("/api/expenses/{$endorsed->id}/verify")->assertOk();
    }

    public function test_the_limit_is_checked_again_when_a_payroll_or_purchase_request_is_approved(): void
    {
        $release = $this->releaseFunds(null, 8800);
        $batch = $this->preparePayroll();
        $this->payrollFileFor($batch, $this->assistant);
        $this->postJson("/api/payroll-batches/{$batch->id}/submit")->assertOk();

        // Another expense got in meanwhile.
        $this->expenseIn('verified', null, true, ['amount' => 100]);
        $this->actingAs($this->projectLeader)->postJson("/api/payroll-batches/{$batch->id}/endorse")
            ->assertStatus(422)
            ->assertJsonPath('errors.amount.0', $this->capMessage('8,900.00', '8,800.00'));
        $this->assertSame('submitted', $batch->fresh()->workflow_status);

        AuditLogger::muted(fn () => $release->update(['amount' => 12400]));
        $request = $this->draftPurchaseRequest(3500);
        $this->actingAs($this->assistant)->postJson("/api/purchase-requests/{$request->id}/submit")->assertOk();
        $this->actingAs($this->projectLeader)->postJson("/api/payroll-batches/{$batch->id}/endorse")->assertOk();
        // 8,800 payroll + 100 spent + 3,500 requested = 12,400: one peso short now.
        AuditLogger::muted(fn () => $release->update(['amount' => 12399]));
        $this->postJson("/api/purchase-requests/{$request->id}/endorse")
            ->assertStatus(422)
            ->assertJsonPath('errors.items.0', $this->capMessage('12,400.00', '12,399.00'));
        $this->assertSame('submitted', $request->fresh()->workflow_status);
        $this->assertSame(1, ProjectTranche::count());
    }
}
