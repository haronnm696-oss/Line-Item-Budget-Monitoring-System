<?php

namespace Tests\Feature;

use App\Models\Expense;
use App\Models\LibCategory;
use App\Models\Payroll;
use App\Models\PayrollBatch;
use App\Models\PurchaseRequest;
use App\Services\AuditLogger;
use App\Services\ExpenseWorkflowService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Storage;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * Transactions show where the money went: what for, to whom, when, from
 * which source, and who recorded, approved and verified it (with earlier
 * returns). Payroll shows the period and head count, never pay per person.
 * New expenses need a payee and a description of at least 10 characters;
 * older records stay editable as they are.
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

        // Recorded by the Research Assistant, returned once, resubmitted, approved, verified.
        $this->actingAs($this->assistant);
        $id = $this->postJson("/api/projects/{$this->project->id}/expenses", $this->expensePayload())->assertCreated()->json('expense.id');
        AuditLogger::muted(fn () => Expense::whereKey($id)->update(['purchase_request_id' => $request->id]));
        $this->receiptFor(Expense::findOrFail($id), $this->assistant);
        $this->postJson("/api/expenses/{$id}/submit")->assertOk();
        $this->actingAs($this->projectLeader)->postJson("/api/expenses/{$id}/return", ['reason' => 'Add the supplier name to the OR.'])->assertOk();
        $this->actingAs($this->assistant)->postJson("/api/expenses/{$id}/submit")->assertOk();
        $this->actingAs($this->projectLeader)->postJson("/api/expenses/{$id}/endorse")->assertOk();
        $this->actingAs($this->finance)->postJson("/api/expenses/{$id}/verify")->assertOk();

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
            $this->assertSame(['id' => $this->finance->id, 'name' => $this->finance->name, 'role' => 'Finance/Admin Staff'], $verified['by']);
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
        $this->actingAs($this->projectLeader);
        $id = $this->postJson("/api/projects/{$this->project->id}/expenses", $this->expensePayload())->assertCreated()->json('expense.id');
        $this->receiptFor(Expense::findOrFail($id), $this->projectLeader);
        $this->postJson("/api/expenses/{$id}/submit")->assertOk();
        $this->actingAs($this->finance)->postJson("/api/expenses/{$id}/verify")->assertOk();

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

    public function test_a_new_expense_needs_a_payee_and_a_description_of_ten_characters(): void
    {
        $this->actingAs($this->assistant);
        $url = "/api/projects/{$this->project->id}/expenses";

        $this->postJson($url, $this->expensePayload(['payee' => null]))
            ->assertStatus(422)->assertJsonPath('errors.payee.0', ExpenseWorkflowService::PAYEE_MESSAGE);
        $this->postJson($url, $this->expensePayload(['payee' => '   ']))->assertStatus(422)->assertJsonValidationErrors('payee');
        $this->postJson($url, $this->expensePayload(['description' => 'Fuel']))
            ->assertStatus(422)->assertJsonPath('errors.description.0', ExpenseWorkflowService::DESCRIPTION_MESSAGE);
        $this->postJson($url, $this->expensePayload(['description' => '123456789']))->assertStatus(422)->assertJsonValidationErrors('description');
        $this->assertSame(0, Expense::count());

        $this->postJson($url, $this->expensePayload(['description' => '1234567890']))->assertCreated();
    }

    public function test_an_older_record_without_payee_or_with_a_short_description_can_still_be_updated(): void
    {
        $old = $this->expenseIn('draft', null, true, ['description' => 'Fuel', 'payee' => null]);
        $this->actingAs($this->assistant);

        // Unchanged fields are not checked again.
        $this->patchJson("/api/expenses/{$old->id}", ['amount' => 900])->assertOk();
        $this->patchJson("/api/expenses/{$old->id}", ['description' => 'Fuel', 'payee' => null, 'reference_no' => 'OR-77'])->assertOk();
        $this->assertSame(['Fuel', null, 'OR-77'], [$old->fresh()->description, $old->fresh()->payee, $old->fresh()->reference_no]);

        // What changes meets the new rules.
        $this->patchJson("/api/expenses/{$old->id}", ['description' => 'Gas'])->assertStatus(422)->assertJsonValidationErrors('description');
        $this->patchJson("/api/expenses/{$old->id}", ['description' => 'Fuel for the field trip to Lanao'])->assertOk();

        $withPayee = $this->expenseIn('returned', null, true, ['payee' => 'Iligan Lab Supply']);
        $this->patchJson("/api/expenses/{$withPayee->id}", ['payee' => null])->assertStatus(422)->assertJsonValidationErrors('payee');
        $this->patchJson("/api/expenses/{$withPayee->id}", ['payee' => 'Mindanao Lab Supply'])->assertOk();

        // Someone who may not edit is still told so first.
        $this->actingAs($this->researcher)->patchJson("/api/expenses/{$old->id}", ['description' => 'x'])->assertForbidden();
    }
}
