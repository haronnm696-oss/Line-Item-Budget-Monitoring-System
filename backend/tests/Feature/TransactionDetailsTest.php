<?php

namespace Tests\Feature;

use App\Models\Expense;
use App\Models\LibCategory;
use App\Models\Payroll;
use App\Models\PayrollBatch;
use App\Models\PurchaseRequest;
use App\Services\AuditLogger;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Storage;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * Transactions show where the money went: what for, to whom, when, from
 * which source, and who recorded, approved and verified it (with earlier
 * returns, and who entered the check). Payroll shows the period and head
 * count, never pay per person. Older records keep what they were saved with.
 */
class TransactionDetailsTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    protected function setUp(): void
    {
        parent::setUp();
        $this->buildWorkflowFixtures();
        $this->releaseFunds();
        config(['documents.disk' => 'local']);
        Storage::fake('local');
    }

    private function transactions(): array
    {
        return $this->getJson("/api/projects/{$this->project->id}/transactions")->assertOk()->json('transactions');
    }

    public function test_a_verified_expense_carries_its_details_and_full_trail(): void
    {
        $request = AuditLogger::muted(fn () => PurchaseRequest::create([
            'project_id' => $this->project->id, 'lib_category_id' => $this->lineItem->id, 'requested_by' => $this->assistant->id,
            'description' => 'Reagents for the soil tests', 'quantity' => 1, 'estimated_amount' => 2500,
            'workflow_status' => 'fulfilled', 'submitted_at' => now(), 'pr_no' => 'PR-2026-11-004',
        ]));

        // An older expense: recorded by the Research Assistant, returned once by the
        // Project Leader, resubmitted and approved before routing; then its check is entered.
        $expense = $this->expenseIn('endorsed', null, true, $this->expensePayload([
            'purchase_request_id' => $request->id,
            'submitted_at' => now()->subDays(3), 'pl_reviewed_by' => $this->projectLeader->id, 'pl_reviewed_at' => now()->subDays(2),
        ]));
        AuditLogger::write('returned', $expense, ['workflow_status' => 'submitted'], ['workflow_status' => 'returned'], $this->projectLeader, 'Add the supplier name to the OR.');
        $id = $expense->id;
        $this->actingAs($this->assistant)->postJson("/api/expenses/{$id}/enter-check", ['check_no' => '0007788', 'date_issued' => '2026-11-12'])->assertOk();

        foreach ([$this->researcher, $this->projectLeader, $this->finance, $this->assistant] as $user) {
            $row = collect($this->actingAs($user)->transactions())->firstWhere('id', $id);

            $this->assertSame('expense', $row['kind']);
            $this->assertSame('Laboratory reagents', $row['description']);
            $this->assertSame('Iligan Lab Supply', $row['payee']);
            $this->assertSame('OR-1001', $row['reference_no']);
            $this->assertSame('2026-11-10', $row['expense_date']);
            $this->assertSame('funder', $row['funding_source']);
            $this->assertSame(['id' => $request->id, 'pr_no' => 'PR-2026-11-004', 'reference' => 'PR-2026-11-004', 'purpose' => 'Reagents for the soil tests'], $row['purchase_request']);
            $this->assertSame($this->projectLeader->name, $row['pl_reviewed_by']);
            $this->assertNotNull($row['submitted_at']);
            $this->assertNotNull($row['pl_reviewed_at']);
            $this->assertNotNull($row['verified_at']);

            $this->assertSame(['returned', 'submitted', 'approved', 'verified'], array_column($row['trail'], 'step'));
            [$returned, $submitted, $approved, $verified] = $row['trail'];
            $this->assertSame(['id' => $this->projectLeader->id, 'name' => $this->projectLeader->name, 'role' => 'Project Leader'], $returned['by']);
            $this->assertSame('Add the supplier name to the OR.', $returned['reason']);
            $this->assertSame(['id' => $this->assistant->id, 'name' => $this->assistant->name, 'role' => 'Research Assistant'], $submitted['by']);
            $this->assertSame(['id' => $this->projectLeader->id, 'name' => $this->projectLeader->name, 'role' => 'Project Leader'], $approved['by']);
            $this->assertNull($approved['note']);
            // The check was entered by the Research Assistant.
            $this->assertSame(['id' => $this->assistant->id, 'name' => $this->assistant->name, 'role' => 'Research Assistant'], $verified['by']);
            foreach ($row['trail'] as $step) {
                $this->assertNotNull($step['at'], $step['step'] . ' has a date and time');
            }
        }

        $labels = $this->actingAs($this->researcher)->getJson("/api/projects/{$this->project->id}/transactions")->json('labels');
        $this->assertNotEmpty($labels['funder']);
        $this->assertNotEmpty($labels['implementing_agency']);
        $this->actingAs($this->outsider)->getJson("/api/projects/{$this->project->id}/transactions")->assertForbidden();
    }

    public function test_an_expense_the_project_leader_recorded_says_it_went_straight_to_finance(): void
    {
        // An older expense the Project Leader recorded (no approval of their own), paid by check.
        $id = $this->expenseIn('endorsed', $this->projectLeader, true, ['submitted_at' => now()->subDay()])->id;
        $this->actingAs($this->assistant)->postJson("/api/expenses/{$id}/enter-check", ['check_no' => '0007789', 'date_issued' => '2026-11-12'])->assertOk();

        $row = collect($this->actingAs($this->researcher)->transactions())->firstWhere('id', $id);
        [$submitted, $approved] = $row['trail'];
        $this->assertSame('Project Leader', $submitted['by']['role']);
        $this->assertSame(['step' => 'approved', 'by' => null, 'at' => null, 'note' => 'Recorded by the Project Leader; sent straight to Finance'], $approved);
    }

    public function test_payroll_shows_period_head_count_and_trail_but_no_pay_per_person(): void
    {
        $batch = AuditLogger::muted(function () {
            $ps = LibCategory::create([
                'project_id' => $this->project->id, 'category_type' => 'PS',
                'line_item_name' => 'Honoraria', 'allocated_amount' => 500000,
            ]);
            $batch = PayrollBatch::create([
                'project_id' => $this->project->id, 'pay_year' => 2026, 'pay_month' => 10,
                'prepared_by' => $this->assistant->id, 'submitted_by' => $this->assistant->id, 'submitted_at' => now()->subDays(3),
                'pl_reviewed_by' => $this->projectLeader->id, 'pl_reviewed_at' => now()->subDays(2),
                'workflow_status' => 'verified', 'verified_by' => $this->finance->id, 'verified_at' => now()->subDay(),
            ]);
            foreach ([[$this->member('research-assistant'), 18111], [$this->member('research-assistant'), 12222]] as [$person, $pay]) {
                Payroll::create([
                    'project_id' => $this->project->id, 'payroll_batch_id' => $batch->id, 'lib_category_id' => $ps->id,
                    'personnel_id' => $person->id, 'computed_by' => $this->assistant->id,
                    'pay_year' => 2026, 'pay_month' => 10, 'basic_rate' => $pay, 'months' => 1,
                    'computation' => [['honorarium' => $pay, 'months' => 1]], 'allowance' => 0,
                    'gross_pay' => $pay, 'total_deductions' => 0, 'net_pay' => $pay,
                    'status' => 'approved', 'workflow_status' => 'verified',
                ]);
            }

            return $batch;
        });

        $row = collect($this->actingAs($this->researcher)->transactions())->firstWhere('kind', 'payroll');
        $this->assertSame($batch->id, $row['batch_id']);
        $this->assertSame($batch->monthLabel(), $row['period']);
        $this->assertSame(2, $row['people']);
        $this->assertSame('Honoraria', $row['line_item']);
        $this->assertEquals(30333, $row['amount']);
        $this->assertSame(['submitted', 'approved', 'verified'], array_column($row['trail'], 'step'));
        $this->assertSame($this->assistant->name, $row['trail'][0]['by']['name']);
        $this->assertSame($this->projectLeader->name, $row['trail'][1]['by']['name']);
        $this->assertSame($this->finance->name, $row['trail'][2]['by']['name']);

        // Nothing per person: no pay figures, no rows, no names of the paid.
        $json = json_encode($row);
        foreach (['18111', '12222'] as $pay) {
            $this->assertStringNotContainsString($pay, $json);
        }
        foreach (['rows', 'gross_pay', 'net_pay', 'basic_rate', 'personnel', 'computation'] as $key) {
            $this->assertArrayNotHasKey($key, $row);
        }
    }

    public function test_an_older_expense_without_payee_or_with_a_short_description_still_gets_its_check(): void
    {
        // Older records keep what they were saved with; nothing is edited any more.
        $old = $this->expenseIn('submitted', null, true, ['description' => 'Fuel', 'payee' => null]);

        $this->actingAs($this->assistant)->postJson("/api/expenses/{$old->id}/enter-check", ['check_no' => '0007790', 'date_issued' => '2026-11-12'])->assertOk();

        $row = collect($this->actingAs($this->researcher)->transactions())->firstWhere('id', $old->id);
        $this->assertSame(['Fuel', null], [$row['description'], $row['payee']]);
        $this->assertContains($this->actingAs($this->assistant)->patchJson("/api/expenses/{$old->id}", ['description' => 'x'])->status(), [404, 405]);
    }
}
