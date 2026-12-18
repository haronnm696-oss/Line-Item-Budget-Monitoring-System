<?php

namespace Tests\Feature;

use App\Models\LibCategory;
use App\Models\Payroll;
use App\Models\PurchaseRequest;
use App\Services\AuditLogger;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * Balancing query per line item: allocated, spent (verified expenses and
 * verified payroll), pending (submitted / approved expenses and payroll,
 * unverified expenses linked to a purchase request, and approved open
 * purchase requests) and available = allocated - spent - pending. The same
 * money is never counted twice.
 */
class BalancingTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    public function test_the_numbers_per_line_item(): void
    {
        $this->buildWorkflowFixtures();
        $this->releaseFunds(); // funder spending starts after a release

        $ps = AuditLogger::muted(function () {
            // Supplies (500,000 allocated).
            $this->expenseIn('verified', null, true, ['amount' => 1000]);
            $this->expenseIn('verified', null, true, ['amount' => 250.50]);
            $this->expenseIn('submitted', null, true, ['amount' => 200]);
            $this->expenseIn('endorsed', null, true, ['amount' => 300]);
            $this->expenseIn('draft', null, true, ['amount' => 999]);      // not pending
            $this->expenseIn('returned', null, true, ['amount' => 50]);    // not pending
            $this->expenseIn('submitted', null, true, ['amount' => 777])->delete(); // deleted: ignored
            // Only an approved, open request counts: submitted, draft, returned,
            // fulfilled and cancelled ones do not.
            foreach (['submitted' => 400, 'endorsed' => 100, 'draft' => 77, 'returned' => 5, 'fulfilled' => 3000, 'cancelled' => 2000] as $stage => $amount) {
                PurchaseRequest::create([
                    'project_id' => $this->project->id, 'lib_category_id' => $this->lineItem->id, 'requested_by' => $this->assistant->id,
                    'description' => "PR {$stage}", 'quantity' => 1, 'estimated_amount' => $amount, 'workflow_status' => $stage,
                ]);
            }

            // A PS line with payroll: verified is spent (funder share), submitted
            // and approved are pending, draft and returned count nowhere.
            $ps = LibCategory::create(['project_id' => $this->project->id, 'category_type' => 'PS', 'line_item_name' => 'Salaries', 'allocated_amount' => 60000]);
            foreach (['verified' => [11, 30000], 'submitted' => [10, 5000], 'endorsed' => [9, 4000], 'draft' => [8, 700], 'returned' => [7, 60]] as $stage => [$month, $amount]) {
                Payroll::create([
                    'project_id' => $this->project->id, 'lib_category_id' => $ps->id, 'personnel_id' => $this->researcher->id,
                    'computed_by' => $this->assistant->id, 'pay_month' => $month, 'pay_year' => 2026, 'basic_rate' => $amount,
                    'gross_pay' => $amount, 'net_pay' => $amount, 'status' => $stage === 'verified' ? 'approved' : 'draft', 'workflow_status' => $stage,
                ]);
            }

            return $ps;
        });

        $response = $this->actingAs($this->projectLeader)->getJson("/api/projects/{$this->project->id}/balancing")->assertOk();
        $rows = collect($response->json('line_items'))->keyBy('id');

        $supplies = $rows[$this->lineItem->id];
        $this->assertSame(500000, $supplies['allocated']);
        $this->assertSame(1250.5, $supplies['spent']);
        $this->assertSame(500, $supplies['pending_expenses']);
        $this->assertSame(100, $supplies['pending_purchase_requests']);
        $this->assertSame(600, $supplies['pending']);
        $this->assertSame(498149.5, $supplies['available']);

        $salaries = $rows[$ps->id];
        $this->assertSame([60000, 30000, 9000, 21000], [$salaries['allocated'], $salaries['spent'], $salaries['pending'], $salaries['available']]);
        $this->assertSame([30000, 9000], [$salaries['spent_payroll'], $salaries['pending_payroll']]);
        $this->assertSame([30000, 9000], [$salaries['sources']['funder']['spent'], $salaries['sources']['funder']['pending']]);
        $this->assertSame([0, 0], [$salaries['sources']['implementing_agency']['spent'], $salaries['sources']['implementing_agency']['pending']]);

        $response->assertJsonPath('totals.allocated', 560000)
            ->assertJsonPath('totals.spent', 31250.5)
            ->assertJsonPath('totals.pending', 9600)
            ->assertJsonPath('totals.pending_payroll', 9000)
            ->assertJsonPath('totals.available', 519149.5);

        // One line item.
        $this->getJson("/api/projects/{$this->project->id}/balancing?line_item={$ps->id}")
            ->assertOk()->assertJsonCount(1, 'line_items')->assertJsonPath('line_items.0.name', 'Salaries');

        // A line item of another project, and an outsider.
        $foreign = AuditLogger::muted(fn () => LibCategory::create([
            'project_id' => $this->otherProject->id, 'category_type' => 'MOOE', 'line_item_name' => 'X', 'allocated_amount' => 1,
        ]));
        $this->getJson("/api/projects/{$this->project->id}/balancing?line_item={$foreign->id}")->assertStatus(422);
        $this->actingAs($this->outsider)->getJson("/api/projects/{$this->project->id}/balancing")->assertForbidden();
    }

    public function test_linking_an_expense_moves_the_money_from_the_request_without_double_counting(): void
    {
        $this->buildWorkflowFixtures();
        $this->releaseFunds(); // funder spending starts after a release
        $request = $this->approvedRequest(10000);
        $this->assertLine(0, 10000, 490000);

        // An older expense that fulfilled it, waiting for its check: the
        // request stops counting and the expense counts instead (9,500, not 19,500).
        AuditLogger::muted(fn () => $request->update(['workflow_status' => 'fulfilled']));
        $expense = $this->expenseIn('endorsed', null, true, ['amount' => 9500, 'purchase_request_id' => $request->id]);
        $this->assertLine(0, 9500, 490500);

        // The check moves it from pending to spent.
        $this->actingAs($this->assistant)->postJson("/api/expenses/{$expense->id}/enter-check", ['check_no' => '4410', 'date_issued' => '2026-11-25'])->assertOk();
        $this->assertLine(9500, 0, 490500);
    }

    public function test_cancelling_a_request_in_routing_releases_its_pending_amount(): void
    {
        $this->buildWorkflowFixtures();
        $this->releaseFunds(); // funder spending starts after a release
        $request = $this->approvedRequest(8000);
        AuditLogger::muted(fn () => $request->update(['workflow_status' => 'draft', 'pl_reviewed_by' => null, 'pl_reviewed_at' => null]));
        $this->quotationFor($request, $this->assistant);
        $this->startRouting($request)->assertCreated();
        // In routing: not committed yet, but held from new requests.
        $this->assertLine(0, 0, 500000);
        $this->assertRouting(8000, 492000);

        $this->actingAs($this->assistant)
            ->postJson("/api/purchase-requests/{$request->id}/cancel", ['reason' => 'Supplier closed.'])
            ->assertOk()
            ->assertJsonPath('routing.workflow_status', 'cancelled');
        $this->assertLine(0, 0, 500000);
        $this->assertRouting(0, 500000);
    }

    /** Supplies line: in routing, available for a new request. */
    private function assertRouting(float $inRouting, float $forNew): void
    {
        $line = $this->actingAs($this->projectLeader)
            ->getJson("/api/projects/{$this->project->id}/balancing?line_item={$this->lineItem->id}")
            ->assertOk()->json('line_items.0');
        $this->assertEquals([$inRouting, $forNew], [$line['in_routing'], $line['available_for_new']]);
    }

    public function test_archiving_a_linked_draft_sends_its_request_to_routing(): void
    {
        $this->buildWorkflowFixtures();
        $this->releaseFunds(); // funder spending starts after a release
        $request = $this->approvedRequest(6000);
        AuditLogger::muted(fn () => $request->update(['workflow_status' => 'fulfilled', 'fulfilled_at' => now()]));
        $item = AuditLogger::muted(fn () => \App\Models\PurchaseRequestItem::create([
            'purchase_request_id' => $request->id, 'lib_category_id' => $this->lineItem->id, 'funding_source' => 'funder',
            'quantity' => 1, 'unit' => 'lot', 'description' => 'Reagents', 'unit_cost' => 6000, 'estimated_cost' => 6000,
        ]));
        $expense = $this->expenseIn('draft', null, true, ['amount' => 5000, 'purchase_request_id' => $request->id]);
        AuditLogger::muted(fn () => $item->update(['expense_id' => $expense->id]));
        $this->assertLine(0, 5000, 495000); // the linked draft counts instead of the request

        app(\App\Services\RoutingConversionService::class)->convert();

        // The draft is archived (not counted); its item is open again and the
        // request goes to routing, so its check pays it.
        $this->assertSame('archived', $expense->fresh()->workflow_status);
        $this->assertNull($item->fresh()->expense_id);
        $this->assertSame('routing', $request->fresh()->workflow_status);
        $this->assertLine(0, 0, 500000);
        $this->assertRouting(6000, 494000);
    }

    /**
     * The KPI row under every project header (ProjectKpiRow) reads GET
     * /balancing -> kpis: the same figures for every role, and the same as
     * the Project Leader Overview's.
     */
    public function test_the_kpi_row_is_one_source_for_every_role(): void
    {
        $this->buildWorkflowFixtures();
        $this->releaseFunds();
        AuditLogger::muted(fn () => $this->expenseIn('verified', null, true, ['amount' => 1000]));

        $url = "/api/projects/{$this->project->id}/balancing";
        $kpis = $this->actingAs($this->projectLeader)->getJson($url)->assertOk()->json('kpis');
        $this->assertEquals(1000, $kpis['total_spent']);
        $this->assertEquals(round($kpis['total_budget'] - 1000, 2), $kpis['remaining']);
        $this->assertSame(0, $kpis['in_routing']);
        $this->assertArrayHasKey('funder', $kpis);
        $this->assertArrayHasKey('implementing_agency', $kpis);

        foreach ([$this->assistant, $this->finance, $this->researcher, $this->programLeader] as $user) {
            $this->actingAs($user)->getJson($url)->assertOk()->assertJsonPath('kpis', $kpis);
        }
        $this->actingAs($this->projectLeader)->getJson("/api/projects/{$this->project->id}/leader-overview")
            ->assertOk()->assertJsonPath('kpis', $kpis);
    }

    private function approvedRequest(float $amount): PurchaseRequest
    {
        return AuditLogger::muted(fn () => PurchaseRequest::create([
            'project_id' => $this->project->id, 'lib_category_id' => $this->lineItem->id, 'requested_by' => $this->assistant->id,
            'description' => 'Reagents', 'quantity' => 1, 'estimated_amount' => $amount, 'workflow_status' => 'endorsed',
            'pl_reviewed_by' => $this->projectLeader->id, 'pl_reviewed_at' => now(),
        ]));
    }

    /** Supplies line (500,000 allocated): spent, pending, available. */
    private function assertLine(float $spent, float $pending, float $available): void
    {
        $line = $this->actingAs($this->projectLeader)
            ->getJson("/api/projects/{$this->project->id}/balancing?line_item={$this->lineItem->id}")
            ->assertOk()
            ->json('line_items.0');
        $this->assertEquals([$spent, $pending, $available], [$line['spent'], $line['pending'], $line['available']]);
        $this->assertEquals(500000 - $spent - $pending, $line['available']);
    }
}
