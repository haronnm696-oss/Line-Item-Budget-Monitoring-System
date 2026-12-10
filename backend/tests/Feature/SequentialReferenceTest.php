<?php

namespace Tests\Feature;

use App\Models\LibCategory;
use App\Models\Payroll;
use App\Models\PayrollBatch;
use App\Models\PurchaseRequest;
use App\Services\AuditLogger;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * Purchase requests and payroll batches are numbered one after the other per
 * project and per year (PR-2026-001, PAY-2026-001), never by database id,
 * and that reference is what every page shows.
 */
class SequentialReferenceTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    protected function setUp(): void
    {
        parent::setUp();
        config(['documents.disk' => 'local']);
        Storage::fake('local');
        Carbon::setTestNow('2026-12-10 09:00:00');
        $this->buildWorkflowFixtures();
        $this->releaseFunds();
    }

    protected function tearDown(): void
    {
        Carbon::setTestNow();
        parent::tearDown();
    }

    public function test_purchase_requests_are_numbered_per_project_and_year(): void
    {
        // Another project's request in between does not take a number here.
        $first = $this->request();
        $other = $this->request($this->otherProject->id);
        $second = $this->request();
        $this->assertSame(['PR-2026-001', 'PR-2026-001', 'PR-2026-002'], [$first->reference_no, $other->reference_no, $second->reference_no]);
        $this->assertSame('PR-2026-002', $second->reference());

        // Through the API: the next number, returned with the request.
        $created = $this->actingAs($this->assistant)->postJson("/api/projects/{$this->project->id}/purchase-requests", [
            'purpose' => 'Laboratory reagents', 'supplier' => 'Campus Supply', 'funding_source' => 'funder',
            'items' => [['lib_category_id' => $this->lineItem->id, 'quantity' => 1, 'unit' => 'lot', 'description' => 'Reagents', 'unit_cost' => 1200]],
        ])->assertCreated();
        $created->assertJsonPath('purchase_request.reference', 'PR-2026-003');

        // A deleted request keeps its number: it is never given again.
        AuditLogger::muted(fn () => $second->delete());
        $this->assertSame('PR-2026-004', $this->request()->reference_no);

        // A new year starts again at 001.
        Carbon::setTestNow('2027-01-04 08:00:00');
        $this->assertSame('PR-2027-001', $this->request()->reference_no);
    }

    public function test_payroll_batches_are_numbered_per_project_and_year_and_keep_their_period_label(): void
    {
        $october = $this->batch(10);
        $november = $this->batch(11);
        $elsewhere = $this->batch(10, $this->otherProject->id);

        $this->assertSame(['PAY-2026-001', 'PAY-2026-002', 'PAY-2026-001'], [$october->reference(), $november->reference(), $elsewhere->reference()]);
        $this->assertSame('November 2026', $november->monthLabel());
        // The Payroll page lists the batch by its reference.
        $this->actingAs($this->assistant)->getJson("/api/projects/{$this->project->id}/payroll?month=2026-11")
            ->assertOk()->assertSee('PAY-2026-002', false);
    }

    public function test_the_reference_is_unique_per_project(): void
    {
        $this->request();
        $this->expectException(\Illuminate\Database\QueryException::class);
        DB::table('purchase_requests')->insert([
            'project_id' => $this->project->id, 'lib_category_id' => $this->lineItem->id, 'requested_by' => $this->assistant->id,
            'description' => 'Duplicate', 'quantity' => 1, 'estimated_amount' => 100, 'workflow_status' => 'draft',
            'funding_source' => 'funder', 'reference_no' => 'PR-2026-001', 'created_at' => now(), 'updated_at' => now(),
        ]);
    }

    public function test_the_migration_numbers_older_records_by_date_of_creation_and_a_second_run_changes_nothing(): void
    {
        // Older records: no reference yet, created out of id order and across two years.
        $late = $this->request();
        $early = $this->request();
        $lastYear = $this->request();
        $deleted = $this->request();
        $stamps = [
            $late->id => '2026-03-10 10:00:00', $early->id => '2026-02-01 08:00:00',
            $lastYear->id => '2025-11-20 09:00:00', $deleted->id => '2026-02-15 09:00:00',
        ];
        foreach ($stamps as $id => $at) {
            DB::table('purchase_requests')->where('id', $id)->update(['reference_no' => null, 'created_at' => $at]);
        }
        AuditLogger::muted(fn () => $deleted->delete());
        // One record already numbered this year keeps its number; the older ones follow it.
        $kept = $this->request();
        DB::table('purchase_requests')->where('id', $kept->id)->update(['reference_no' => 'PR-2026-001', 'created_at' => '2026-12-01 09:00:00']);

        $october = $this->batch(10);
        $september = $this->batch(9);
        DB::table('payroll_batches')->where('id', $october->id)->update(['reference_no' => null, 'created_at' => '2026-10-31 09:00:00']);
        DB::table('payroll_batches')->where('id', $september->id)->update(['reference_no' => null, 'created_at' => '2026-09-30 09:00:00']);

        $migration = require database_path('migrations/2026_12_13_000001_add_reference_no_to_purchase_requests_and_payroll_batches.php');
        $migration->up();

        $ref = fn (string $table, int $id) => DB::table($table)->where('id', $id)->value('reference_no');
        $this->assertSame('PR-2025-001', $ref('purchase_requests', $lastYear->id));
        $this->assertSame('PR-2026-001', $ref('purchase_requests', $kept->id));
        $this->assertSame('PR-2026-002', $ref('purchase_requests', $early->id));
        $this->assertSame('PR-2026-003', $ref('purchase_requests', $deleted->id), 'soft-deleted rows are numbered too');
        $this->assertSame('PR-2026-004', $ref('purchase_requests', $late->id));
        $this->assertSame('PAY-2026-001', $ref('payroll_batches', $september->id));
        $this->assertSame('PAY-2026-002', $ref('payroll_batches', $october->id));

        // Idempotent: a second run gives no number twice and changes nothing.
        $before = DB::table('purchase_requests')->orderBy('id')->pluck('reference_no', 'id')->all();
        $migration->up();
        $this->assertSame($before, DB::table('purchase_requests')->orderBy('id')->pluck('reference_no', 'id')->all());
        // And the next new request continues after the highest number.
        $this->assertSame('PR-2026-005', $this->request()->reference_no);
    }

    public function test_every_page_shows_the_reference_instead_of_the_id(): void
    {
        // Push the ids past the numbers so an id can never pass for the reference.
        foreach (range(1, 6) as $i) {
            $this->request($this->otherProject->id);
        }
        $request = $this->request(null, true);
        $this->assertSame('PR-2026-001', $request->reference_no);
        $this->assertNotSame(1, $request->id);
        $url = "/api/projects/{$this->project->id}";

        // List (purchase requests API) and Tracking (my-submissions list and detail).
        $this->actingAs($this->assistant)->getJson("{$url}/purchase-requests")->assertOk()->assertJsonPath('purchase_requests.0.reference', 'PR-2026-001');
        $this->actingAs($this->assistant)->getJson("{$url}/my-submissions?tab=all&type=purchase_request")->assertOk()->assertJsonPath('items.0.reference', 'PR-2026-001');
        $this->actingAs($this->assistant)->getJson("{$url}/my-submissions/purchase_request/{$request->id}")->assertOk()->assertJsonPath('item.reference', 'PR-2026-001');

        // The printed PR form: its reference and the PDF title.
        $this->actingAs($this->assistant)->getJson("/api/purchase-requests/{$request->id}/form")->assertOk()
            ->assertJsonPath('reference', 'PR-2026-001')
            ->assertJsonPath('title', 'PR - WF-001 - PR-2026-001');

        // Routing: the In routing tab and the notifications name it by its reference.
        $this->startRouting($request)->assertSuccessful();
        $this->actingAs($this->projectLeader)->getJson("{$url}/routing")->assertOk()->assertJsonPath('routing.0.reference', 'PR-2026-001');
        $notice = $this->projectLeader->fresh()->notifications()->latest()->first();
        $this->assertStringContainsString('purchase request PR-2026-001 "Laboratory glassware set"', $notice->data['message']);

        // List of disbursements: after the check.
        foreach (['OVCRED', 'BUDGET', 'ACCOUNTING', 'CASHIER'] as $office) {
            $this->actingAs($this->assistant)->postJson("/api/purchase-requests/{$request->id}/routing-steps", ['office' => $office, 'received_at' => now()->toDateString()])->assertSuccessful();
        }
        $this->actingAs($this->assistant)->postJson("/api/purchase-requests/{$request->id}/issue-check", ['check_no' => 'CHK-77', 'date_issued' => now()->toDateString()])->assertSuccessful();
        $this->actingAs($this->projectLeader)->getJson("{$url}/disbursements")->assertOk()->assertJsonPath('disbursements.0.reference', 'PR-2026-001');

        // Audit log: "PR-2026-001 · <purpose>", and searchable by the reference.
        $feed = $this->actingAs($this->programLeader)->getJson('/api/program/audit?' . http_build_query(['q' => 'PR-2026-001']))->assertOk()->json();
        $this->assertGreaterThan(0, $feed['meta']['total']);
        $this->assertSame('PR-2026-001 · Laboratory glassware set', $feed['entries'][0]['record']['label']);

        // Nothing returned anywhere says "PR-{id}".
        foreach (["{$url}/routing", "{$url}/disbursements", "{$url}/my-submissions?tab=all"] as $path) {
            $this->assertStringNotContainsString('PR-' . $request->id . '"', $this->actingAs($this->assistant)->getJson($path)->getContent(), $path);
        }
    }

    private function request(?int $projectId = null, bool $withQuotation = false): PurchaseRequest
    {
        return AuditLogger::muted(function () use ($projectId, $withQuotation) {
            $request = PurchaseRequest::create([
                'project_id' => $projectId ?? $this->project->id, 'requested_by' => $this->assistant->id,
                'lib_category_id' => $this->lineItem->id, 'description' => 'Laboratory glassware set', 'supplier' => 'Iligan Lab Supply',
                'quantity' => 1, 'estimated_amount' => 1500, 'workflow_status' => 'draft',
            ]);
            $request->items()->create([
                'lib_category_id' => $this->lineItem->id, 'sort_order' => 0, 'quantity' => 1, 'unit' => 'lot',
                'description' => 'Glassware', 'unit_cost' => 1500, 'estimated_cost' => 1500,
            ]);
            if ($withQuotation) {
                $this->quotationFor($request, $this->assistant);
            }

            return $request->fresh();
        });
    }

    private function batch(int $month, ?int $projectId = null): PayrollBatch
    {
        return AuditLogger::muted(function () use ($month, $projectId) {
            $projectId ??= $this->project->id;
            $ps = LibCategory::firstOrCreate(
                ['project_id' => $projectId, 'category_type' => 'PS', 'line_item_name' => 'Salaries'],
                ['allocated_amount' => 900000]
            );
            $batch = PayrollBatch::create([
                'project_id' => $projectId, 'pay_year' => 2026, 'pay_month' => $month,
                'prepared_by' => $this->assistant->id, 'workflow_status' => 'draft',
            ]);
            Payroll::create([
                'project_id' => $projectId, 'payroll_batch_id' => $batch->id, 'personnel_id' => $this->researcher->id,
                'computed_by' => $this->assistant->id, 'lib_category_id' => $ps->id, 'pay_year' => 2026, 'pay_month' => $month,
                'basic_rate' => 30000, 'gross_pay' => 30000, 'net_pay' => 30000, 'workflow_status' => 'draft', 'status' => 'draft',
            ]);

            return $batch->fresh();
        });
    }
}
