<?php

namespace Tests\Feature;

use App\Models\AuditTrail;
use App\Models\Expense;
use App\Models\LibCategory;
use App\Models\PurchaseRequest;
use App\Models\PurchaseRequestItem;
use App\Services\AuditLogger;
use App\Services\RoutingConversionService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\Storage;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * Older expenses recorded by hand paid ticked items of an approved purchase
 * request. Expenses are no longer recorded that way, but those links stay:
 * items are Open, Linked (pending) or Paid; the request is Partly fulfilled,
 * then Fulfilled. A linked item's money moves to the expense (a lower amount
 * releases the difference). Archiving a linked draft frees its items.
 */
class PurchaseRequestItemLinkTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    private LibCategory $equipment;
    private LibCategory $travel;
    private PurchaseRequest $request;
    /** @var Collection<int, PurchaseRequestItem> microscope, centrifuge (Equipment), containers (Supplies), transport (Travel) */
    private Collection $items;

    protected function setUp(): void
    {
        parent::setUp();
        config(['documents.disk' => 'local']);
        Storage::fake('local');
        $this->buildWorkflowFixtures();
        $this->releaseFunds();
        AuditLogger::muted(function () {
            $this->equipment = LibCategory::create(['project_id' => $this->project->id, 'category_type' => 'MOOE', 'line_item_name' => 'Laboratory equipment', 'allocated_amount' => 200000]);
            $this->travel = LibCategory::create(['project_id' => $this->project->id, 'category_type' => 'MOOE', 'line_item_name' => 'Travel', 'allocated_amount' => 50000]);
        });

        $id = $this->actingAs($this->assistant)->postJson("/api/projects/{$this->project->id}/purchase-requests", [
            'purpose' => 'Laboratory set-up', 'supplier' => 'ABC Lab Supply',
            'items' => [
                ['lib_category_id' => $this->equipment->id, 'quantity' => 2, 'unit' => 'unit', 'description' => 'Digital microscope', 'unit_cost' => 40000],
                ['lib_category_id' => $this->equipment->id, 'quantity' => 1, 'unit' => 'unit', 'description' => 'Centrifuge', 'unit_cost' => 20000],
                ['lib_category_id' => $this->lineItem->id, 'quantity' => 2, 'unit' => 'box', 'description' => 'Specimen containers', 'unit_cost' => 6000],
                ['lib_category_id' => $this->travel->id, 'quantity' => 1, 'unit' => 'lot', 'description' => 'Transport of samples', 'unit_cost' => 13500],
            ],
        ])->assertCreated()->json('purchase_request.id');
        $this->request = PurchaseRequest::findOrFail($id);
        // An older request approved before document routing.
        AuditLogger::muted(fn () => $this->request->update([
            'workflow_status' => 'endorsed', 'submitted_at' => now(), 'pl_reviewed_by' => $this->projectLeader->id, 'pl_reviewed_at' => now(),
        ]));
        $this->items = $this->request->items()->get()->values();
    }

    public function test_partial_then_full_fulfilment_with_item_statuses(): void
    {
        [$microscope, $centrifuge, $containers, $transport] = $this->items->all();

        $first = $this->linked('endorsed', $this->equipment, 80000, [$microscope], ['reference_no' => 'OR-2001']);
        $row = $this->requestRow();
        $this->assertSame('endorsed', $row['workflow_status']);
        $this->assertSame('Partly fulfilled', $row['workflow_label']);
        $this->assertSame('partial', $row['fulfilment']);
        $this->assertSame(['linked', 'open', 'open', 'open'], array_column($row['items'], 'status'));
        $this->assertSame(['Linked (pending)', 'Open'], [$row['items'][0]['status_label'], $row['items'][1]['status_label']]);
        $this->assertSame('OR-2001', $row['items'][0]['expense_reference']);

        $this->linked('endorsed', $this->equipment, 20000, [$centrifuge]);
        $this->linked('endorsed', $this->lineItem, 12000, [$containers]);
        $this->linked('endorsed', $this->travel, 13500, [$transport]);
        AuditLogger::muted(fn () => $this->request->update(['workflow_status' => 'fulfilled']));

        // Every item has an expense: not yet all paid.
        $this->assertSame('Partly fulfilled', $this->requestRow()['workflow_label']);

        // Paid once the check of each expense is entered.
        $this->actingAs($this->assistant)->postJson("/api/expenses/{$first->id}/enter-check", ['check_no' => 'C-1', 'date_issued' => '2026-11-20'])->assertOk();
        $row = $this->requestRow();
        $this->assertSame(['paid', 'linked', 'linked', 'linked'], array_column($row['items'], 'status'));
        $this->assertSame('Paid', $row['items'][0]['status_label']);
        $this->assertSame('Partly fulfilled', $row['workflow_label']);

        AuditLogger::muted(fn () => Expense::where('purchase_request_id', $this->request->id)->update(['workflow_status' => 'verified', 'status' => 'verified']));
        $row = $this->requestRow();
        $this->assertSame('Fulfilled', $row['workflow_label']);
        $this->assertSame('full', $row['fulfilment']);
    }

    public function test_a_lower_amount_releases_the_difference(): void
    {
        [$microscope] = $this->items->all();
        $before = $this->balancing();
        $this->assertEquals(100000, $before['lines'][$this->equipment->id]['pending']);
        $this->assertEquals(125500, $before['totals']['pending']);

        // The receipt came to 75,000 for an 80,000 item: 5,000 is released.
        $this->linked('submitted', $this->equipment, 75000, [$microscope]);
        $after = $this->balancing();
        $equipment = $after['lines'][$this->equipment->id];
        $this->assertEquals(75000, $equipment['pending_expenses']);
        $this->assertEquals(20000, $equipment['pending_purchase_requests']); // the centrifuge, still open
        $this->assertEquals(95000, $equipment['pending']);
        $this->assertEquals(105000, $equipment['available']);
        // No double counting: 75,000 + 20,000 + 12,000 + 13,500.
        $this->assertEquals(120500, $after['totals']['pending']);
    }

    public function test_archiving_a_linked_draft_frees_its_items(): void
    {
        [$microscope, $centrifuge] = $this->items->all();
        $expense = $this->linked('returned', $this->equipment, 100000, [$microscope, $centrifuge]);

        // Returned: items stay linked and count as pending on the expense.
        $this->assertSame(['linked', 'linked', 'open', 'open'], array_column($this->requestRow()['items'], 'status'));
        $this->assertEquals(100000, $this->balancing()['lines'][$this->equipment->id]['pending_expenses']);

        $counts = app(RoutingConversionService::class)->convert()['counts'];
        $this->assertSame(1, $counts['expenses_archived']);
        $this->assertSame(2, $counts['purchase_request_items_released']);

        $this->assertSame('archived', $expense->fresh()->workflow_status);
        $this->assertSame(['open', 'open', 'open', 'open'], array_column($this->requestRow()['items'], 'status'));
        $this->assertTrue(AuditTrail::where('action', 'unlinked')->exists());
        // The older approved request goes to routing with all its items: its check pays them.
        $this->assertSame('routing', $this->request->fresh()->workflow_status);
        $lines = $this->balancing()['lines'];
        $this->assertEquals(0, $lines[$this->equipment->id]['pending_expenses']);
        $this->assertEquals(0, $lines[$this->equipment->id]['pending_purchase_requests']);
        $this->assertEquals(100000, $lines[$this->equipment->id]['in_routing']);
    }

    public function test_the_migration_links_items_of_expenses_linked_before(): void
    {
        [$microscope, $centrifuge, $containers] = $this->items->all();
        $expense = AuditLogger::muted(fn () => Expense::create([
            'project_id' => $this->project->id, 'lib_category_id' => $this->equipment->id, 'purchase_request_id' => $this->request->id,
            'recorded_by' => $this->assistant->id, 'description' => 'Equipment', 'amount' => 100000, 'expense_date' => '2026-11-10',
            'workflow_status' => 'draft', 'status' => 'pending',
        ]));

        $migration = require database_path('migrations/2026_12_01_000001_add_expense_id_to_purchase_request_items.php');
        $migration->backfill();
        $migration->backfill();

        $this->assertSame([$expense->id, $expense->id, null], [
            $microscope->fresh()->expense_id, $centrifuge->fresh()->expense_id, $containers->fresh()->expense_id,
        ]);
    }

    // ------------------------------------------------------------ helpers

    /** An older expense in $state that paid the given items (built without the API). */
    private function linked(string $state, LibCategory $line, float $amount, array $items, array $extra = []): Expense
    {
        $expense = $this->expenseIn($state, null, true, array_merge([
            'lib_category_id' => $line->id, 'amount' => $amount, 'purchase_request_id' => $this->request->id,
        ], $extra));
        AuditLogger::muted(fn () => PurchaseRequestItem::whereIn('id', collect($items)->pluck('id'))->update(['expense_id' => $expense->id]));

        return $expense;
    }

    private function requestRow(): array
    {
        $rows = $this->actingAs($this->projectLeader)->getJson("/api/projects/{$this->project->id}/purchase-requests")->assertOk()->json('purchase_requests');

        return collect($rows)->firstWhere('id', $this->request->id);
    }

    /** @return array{lines: array<int, array<string, mixed>>, totals: array<string, mixed>} */
    private function balancing(): array
    {
        $data = $this->actingAs($this->projectLeader)->getJson("/api/projects/{$this->project->id}/balancing")->assertOk()->json();

        return ['lines' => collect($data['line_items'])->keyBy('id')->all(), 'totals' => $data['totals']];
    }
}
