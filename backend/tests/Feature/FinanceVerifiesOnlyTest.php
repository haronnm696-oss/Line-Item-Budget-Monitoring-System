<?php

namespace Tests\Feature;

use App\Models\ApprovalRequest;
use App\Models\Expense;
use App\Services\AuditLogger;
use App\Services\ProjectFinancialService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * Finance/Admin reads: the Finance Overview's figures all come from
 * ProjectFinancialService, and nothing is verified or escalated any more
 * (the Research Assistant enters the check, which counts it as spent).
 */
class FinanceVerifiesOnlyTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    protected function setUp(): void
    {
        parent::setUp();
        $this->buildWorkflowFixtures();
        $this->releaseFunds();
    }

    /**
     * RP-2026-021 showed ₱365.00 for Total spent and Verified this month
     * beside ₱500.00 elsewhere. The API gives one number for one verified
     * expense of ₱500.00 (another project's ₱365.00 never leaks in), on
     * every load.
     */
    public function test_every_overview_figure_matches_one_verified_expense_of_500(): void
    {
        $this->verifiedExpense(500, $this->project);
        $this->verifiedExpense(365, $this->otherProject);
        $this->assertSame(500.0, app(ProjectFinancialService::class)->spent($this->project));

        $this->actingAs($this->finance);
        foreach ([1, 2] as $load) {
            $overview = $this->getJson("/api/projects/{$this->project->id}/finance-overview")->assertOk();
            $this->assertEquals(500, $overview->json('kpis.total_spent'), "load {$load}: Total spent");
            $this->assertEquals(500, $overview->json('kpis.verified_this_month'), "load {$load}: Verified this month");
            $this->assertSame(1, $overview->json('kpis.verified_this_month_expenses'));
            $this->assertEquals(500, $overview->json('disbursements.0.amount'), "load {$load}: newest disbursement");
            $this->assertCount(1, $overview->json('disbursements'));
        }

        $history = $this->getJson("/api/projects/{$this->project->id}/transactions")->assertOk();
        $this->assertEquals(500, $history->json('meta.amount'));
        $list = $this->getJson("/api/projects/{$this->project->id}/disbursements")->assertOk();
        $this->assertEquals(500, $list->json('meta.amount'));
    }

    public function test_the_overview_counts_what_is_in_routing_and_offers_nothing_to_verify(): void
    {
        $overview = $this->actingAs($this->finance)->getJson("/api/projects/{$this->project->id}/finance-overview")->assertOk();

        $this->assertSame(0, $overview->json('kpis.in_routing'));
        $this->assertNull($overview->json('kpis.to_verify'));
        $this->assertNull($overview->json('queue'));
    }

    public function test_an_older_expense_escalation_can_no_longer_be_decided(): void
    {
        $expense = $this->expenseIn('endorsed', $this->finance);
        $approval = AuditLogger::muted(fn () => ApprovalRequest::create([
            'project_id' => $this->project->id,
            'requested_by' => $this->finance->id,
            'type' => 'expense',
            'title' => 'Verify expense',
            'justification' => 'No other Finance/Admin on the project.',
            'amount' => $expense->amount,
            'status' => 'pending',
            'payload' => ['expense_id' => $expense->id],
        ]));

        $this->actingAs($this->programLeader)
            ->getJson("/api/approvals/{$approval->id}")
            ->assertOk()
            ->assertJsonPath('approval.details.kind', 'expense')
            ->assertJsonPath('approval.can_decide', false);
        $this->postJson("/api/program/approvals/{$approval->id}/decision", ['decision' => 'approved'])->assertStatus(409);

        $this->assertSame('endorsed', $expense->fresh()->workflow_status);
        $this->assertSame('pending', $approval->fresh()->status);
    }

    public function test_removing_a_finance_admin_creates_no_escalation(): void
    {
        $this->expenseIn('endorsed', $this->finance, true, ['pl_reviewed_by' => $this->projectLeader->id, 'pl_reviewed_at' => now()]);

        $this->actingAs($this->programLeader)
            ->deleteJson("/api/program/assignments/{$this->finance2->id}/{$this->project->id}", ['reason' => 'Moved to another office'])
            ->assertSuccessful();

        $this->assertSame(0, ApprovalRequest::where('type', 'expense')->count());
    }

    public function test_the_missing_receipt_filter_lists_only_verified_expenses_without_a_receipt(): void
    {
        $missing = $this->verifiedExpense(800, $this->project, false);
        $this->verifiedExpense(500, $this->project);

        $this->actingAs($this->finance);
        $all = $this->getJson("/api/projects/{$this->project->id}/transactions")->assertOk();
        $this->assertSame(2, $all->json('meta.total'));

        $filtered = $this->getJson("/api/projects/{$this->project->id}/transactions?receipt=missing")->assertOk();
        $this->assertSame(1, $filtered->json('meta.total'));
        $this->assertSame($missing->id, $filtered->json('transactions.0.id'));
        $this->assertSame(0, $filtered->json('transactions.0.receipts_count'));

        // Same count as the Overview's "Missing receipts" KPI.
        $this->assertSame(1, $this->getJson("/api/projects/{$this->project->id}/finance-overview")->json('kpis.missing_receipts'));

        $this->getJson("/api/projects/{$this->project->id}/transactions?receipt=other")->assertStatus(422);
    }

    private function verifiedExpense(float $amount, $project, bool $withReceipt = true): Expense
    {
        $lineItem = $project->is($this->project) ? $this->lineItem : AuditLogger::muted(fn () => \App\Models\LibCategory::create([
            'project_id' => $project->id,
            'category_type' => 'MOOE',
            'line_item_name' => 'Supplies',
            'allocated_amount' => 500000,
        ]));

        return $this->expenseIn('verified', $this->assistant, $withReceipt, [
            'project_id' => $project->id,
            'lib_category_id' => $lineItem->id,
            'amount' => $amount,
            'expense_date' => now()->toDateString(),
            'verified_by' => $this->finance->id,
            'verified_at' => now(),
            'pl_reviewed_by' => $this->projectLeader->id,
        ]);
    }
}
