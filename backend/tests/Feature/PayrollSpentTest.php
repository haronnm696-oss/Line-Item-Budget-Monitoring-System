<?php

namespace Tests\Feature;

use App\Models\LibCategory;
use App\Models\PayrollBatch;
use App\Models\ProjectPersonnel;
use App\Models\User;
use App\Services\AuditLogger;
use App\Services\ProjectFinancialService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Storage;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * A verified payroll batch counts as spent (charged to each person's linked
 * PS line item, funder share); a waiting one is pending; a batch may not
 * charge a line item more than its available amount; and honoraria lines
 * (personnel linked) take no expenses, so nothing is counted twice.
 */
class PayrollSpentTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    private LibCategory $honoraria;

    protected function setUp(): void
    {
        parent::setUp();
        $this->buildWorkflowFixtures();
        $this->releaseFunds(); // funder spending starts after a release
        config(['documents.disk' => 'local']);
        Storage::fake('local');
        $this->honoraria = AuditLogger::muted(fn () => LibCategory::create([
            'project_id' => $this->project->id, 'category_type' => 'PS',
            'line_item_name' => 'Honoraria of project staff', 'allocated_amount' => 50000,
        ]));
    }

    public function test_a_payroll_in_routing_is_held_and_a_paid_one_is_spent_on_its_line_item(): void
    {
        $this->appoint($this->researcher, 30000);
        $batch = $this->prepare();
        $line = fn () => collect($this->actingAs($this->assistant)->getJson($this->url('balancing'))->assertOk()->json('line_items'))
            ->firstWhere('id', $this->honoraria->id);

        $this->assertSame([0, 0, 50000], [$line()['spent'], $line()['pending'], $line()['available']]);

        $this->startRouting($batch)->assertCreated();
        $this->assertSame([0, 0, 30000, 20000], [$line()['spent'], $line()['pending'], $line()['in_routing'], $line()['available_for_new']]);

        $this->pay($batch)->assertOk();
        $this->assertSame([30000, 30000, 0, 0, 20000], [$line()['spent'], $line()['spent_payroll'], $line()['pending'], $line()['in_routing'], $line()['available']]);
        $this->assertSame(30000.0, $this->honoraria->fresh()->spentAmount());

        // Listed with the spent transactions, and in the monthly chart and PS split.
        $transactions = $this->actingAs($this->researcher)->getJson($this->url('transactions'))->assertOk();
        $transactions->assertJsonPath('meta.total', 1)->assertJsonPath('meta.amount', 30000)
            ->assertJsonPath('transactions.0.kind', 'payroll')
            ->assertJsonPath('transactions.0.line_item', 'Honoraria of project staff');
        $summary = $this->getJson($this->url('budget-summary'))->assertOk();
        $this->assertEquals(30000, $summary->json('category_summary.ps.spent'));
        $this->assertEquals(30000, collect($summary->json('monthly_expenses'))->sum('amount'));
    }

    public function test_a_batch_over_the_available_amount_of_its_line_item_is_refused(): void
    {
        $this->appoint($this->researcher, 30000);
        $this->appoint($this->assistant, 25000);
        $batch = $this->prepare(); // 55,000 on a 50,000 line

        $message = 'The November 2026 payroll charges ₱55,000.00 to Honoraria of project staff, more than the ₱50,000.00 available. Ask the Project Leader for a realignment, or take people out of this payroll.';
        $this->actingAs($this->assistant)->getJson($this->url('payroll?month=2026-11'))->assertOk()
            ->assertJsonPath('batch.over_balance', [$message]);
        $this->startRouting($batch)
            ->assertStatus(422)->assertJsonPath('errors.amount.0', '₱55,000.00 on Honoraria of project staff is more than the ₱50,000.00 still available. Lower the amounts or ask the Project Leader for a realignment.');
        $this->assertSame('draft', $batch->fresh()->workflow_status);

        // Within the balance once one person is taken out.
        $this->appoint($this->assistant, 0);
        $this->actingAs($this->assistant)->postJson($this->url('payroll/compute'), ['month' => '2026-11'])->assertOk()->assertJsonPath('batch.over_balance', []);
        $this->startRouting($batch->fresh())->assertCreated();

        // The balance shrank before the check (e.g. an older allocation change): the Cashier step refuses it.
        AuditLogger::muted(fn () => $this->honoraria->update(['allocated_amount' => 20000]));
        $this->pay($batch)->assertStatus(422)->assertJsonValidationErrors(['amount']);
        $this->assertSame('routing', $batch->fresh()->workflow_status);
        $this->assertSame(0.0, app(ProjectFinancialService::class)->spentPayroll($this->project));
    }

    /** The Research Assistant records Budget, Accounting and Cashier, then the check. */
    private function pay(PayrollBatch $batch): \Illuminate\Testing\TestResponse
    {
        $this->actingAs($this->assistant);
        foreach (['BUDGET', 'ACCOUNTING', 'CASHIER'] as $office) {
            $this->postJson("/api/payroll-batches/{$batch->id}/routing-steps", ['office' => $office, 'received_at' => now()->toDateString()])->assertOk();
        }

        return $this->postJson("/api/payroll-batches/{$batch->id}/issue-check", ['check_no' => 'CHK-11', 'date_issued' => now()->toDateString()]);
    }

    public function test_honoraria_lines_are_refused_for_expenses(): void
    {
        $this->appoint($this->researcher, 30000); // links the honoraria line
        $otherPs = AuditLogger::muted(fn () => LibCategory::create([
            'project_id' => $this->project->id, 'category_type' => 'PS', 'line_item_name' => 'Professional services', 'allocated_amount' => 10000,
        ]));

        // The balancing query flags it, so Record expense leaves it out.
        $rows = collect($this->actingAs($this->assistant)->getJson($this->url('balancing'))->json('line_items'))->keyBy('id');
        $this->assertTrue($rows[$this->honoraria->id]['honoraria']);
        $this->assertFalse($rows[$otherPs->id]['honoraria']);
        $this->assertFalse($rows[$this->lineItem->id]['honoraria']);

        $refused = 'Honoraria are paid through Payroll. Choose another line item for this expense.';
        $this->postJson($this->url('expenses'), $this->expensePayload(['lib_category_id' => $this->honoraria->id]))
            ->assertStatus(422)->assertJsonPath('errors.lib_category_id.0', $refused);

        // Another PS line (no personnel) and MOOE are fine; moving one onto the honoraria line is not.
        $this->postJson($this->url('expenses'), $this->expensePayload(['lib_category_id' => $otherPs->id, 'amount' => 100]))->assertCreated();
        $id = $this->postJson($this->url('expenses'), $this->expensePayload())->assertCreated()->json('expense.id');
        $this->patchJson("/api/expenses/{$id}", ['lib_category_id' => $this->honoraria->id])
            ->assertStatus(422)->assertJsonPath('errors.lib_category_id.0', $refused);

        // An older draft on that line cannot be submitted either.
        $legacy = $this->expenseIn('draft', $this->assistant, true, ['lib_category_id' => $this->honoraria->id]);
        $this->postJson("/api/expenses/{$legacy->id}/submit")
            ->assertStatus(422)->assertJsonPath('errors.lib_category_id.0', $refused);
    }

    // ------------------------------------------------------------ helpers

    private function url(string $path): string
    {
        return "/api/projects/{$this->project->id}/{$path}";
    }

    /** A Special Order for the person on the honoraria line (2026), replacing any other. */
    private function appoint(User $user, float $monthly): void
    {
        AuditLogger::muted(function () use ($user, $monthly) {
            ProjectPersonnel::where('project_id', $this->project->id)->where('user_id', $user->id)->delete();
            ProjectPersonnel::create([
                'project_id' => $this->project->id, 'user_id' => $user->id, 'position' => 'Project Staff',
                'lib_category_id' => $this->honoraria->id, 'special_order_no' => 'SO No. 0003 s. 2026',
                'effective_from' => '2026-01-01', 'effective_to' => '2026-12-31', 'monthly_honorarium' => $monthly,
            ]);
        });
    }

    /** The November 2026 batch prepared by the Research Assistant. */
    private function prepare(): PayrollBatch
    {
        $this->actingAs($this->assistant)
            ->postJson($this->url('payroll'), ['month' => '2026-11', 'lib_category_id' => $this->honoraria->id])
            ->assertCreated();

        return PayrollBatch::where('project_id', $this->project->id)->firstOrFail();
    }
}
