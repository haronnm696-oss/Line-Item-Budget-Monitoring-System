<?php

namespace Tests\Feature;

use App\Models\LibCategory;
use App\Models\PayrollBatch;
use App\Models\ProjectPersonnel;
use App\Services\AuditLogger;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Storage;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * Data for the printed reports' official layout: the Expense Ledger lists
 * verified expenses and verified payroll only, and notes the records still
 * waiting for verification (ledger_pending); the signature blocks name the
 * project's Finance/Admin and Project Leader, and the Program Leader.
 */
class ReportTemplateDataTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    protected function setUp(): void
    {
        parent::setUp();
        $this->buildWorkflowFixtures();
        $this->releaseFunds(); // funder spending starts after a release
        config(['documents.disk' => 'local']);
        Storage::fake('local');
    }

    public function test_the_ledger_lists_verified_rows_and_ledger_pending_holds_only_records_waiting_for_verification(): void
    {
        $verified = $this->expenseIn('verified', null, true, ['amount' => 1000, 'verified_by' => $this->finance->id]);
        $this->expenseIn('submitted', null, true, ['amount' => 200]);
        $this->expenseIn('endorsed', null, true, ['amount' => 300]);
        $this->expenseIn('draft', null, true, ['amount' => 5000]);     // not submitted: not pending verification
        $this->expenseIn('returned', null, true, ['amount' => 7000]);  // returned: not pending verification

        $payload = $this->actingAs($this->projectLeader)->getJson("/api/projects/{$this->project->id}")->assertOk();

        // The page's ledger rows keep their status; only "Verified" rows are printed.
        $printed = collect($payload->json('expenses'))->where('status', 'Verified');
        $this->assertSame([$verified->id], $printed->pluck('id')->all());

        $pending = collect($payload->json('ledger_pending'));
        $this->assertCount(2, $pending);
        $this->assertEquals(500, $pending->sum('amount'));
        $this->assertSame(['expense'], $pending->pluck('kind')->unique()->values()->all());
        $this->assertSame('MOOE', $pending->first()['type']);
        $this->assertSame('2026-11-05', $pending->first()['date']);
    }

    public function test_ledger_pending_leaves_out_payroll_in_routing_and_a_paid_batch_is_on_the_ledger(): void
    {
        $this->expenseIn('verified', null, true, ['verified_by' => $this->finance->id]);
        $url = "/api/projects/{$this->project->id}";
        $this->assertSame([], $this->actingAs($this->finance)->getJson($url)->assertOk()->json('ledger_pending'));

        $honoraria = AuditLogger::muted(fn () => LibCategory::create([
            'project_id' => $this->project->id, 'category_type' => 'PS',
            'line_item_name' => 'Honoraria of project staff', 'allocated_amount' => 50000,
        ]));
        AuditLogger::muted(fn () => ProjectPersonnel::create([
            'project_id' => $this->project->id, 'user_id' => $this->researcher->id, 'position' => 'Project Staff',
            'lib_category_id' => $honoraria->id, 'special_order_no' => 'SO No. 0003 s. 2026',
            'effective_from' => '2026-01-01', 'effective_to' => '2026-12-31', 'monthly_honorarium' => 30000,
        ]));
        $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/payroll", ['month' => '2026-11', 'lib_category_id' => $honoraria->id])
            ->assertCreated();
        $batch = PayrollBatch::where('project_id', $this->project->id)->firstOrFail();

        // A draft batch, or one in routing, is not committed spending (balancing
        // shows it as "in routing"), so the ledger lists nothing as waiting.
        $this->assertSame([], $this->actingAs($this->finance)->getJson($url)->json('ledger_pending'));
        $this->startRouting($batch)->assertCreated();
        $this->assertSame([], $this->actingAs($this->finance)->getJson($url)->json('ledger_pending'));

        // Paid by check: in the ledger as payroll.
        $this->actingAs($this->assistant);
        foreach (['BUDGET', 'ACCOUNTING', 'CASHIER'] as $office) {
            $this->postJson("/api/payroll-batches/{$batch->id}/routing-steps", ['office' => $office, 'received_at' => now()->toDateString()])->assertOk();
        }
        $this->postJson("/api/payroll-batches/{$batch->id}/issue-check", ['check_no' => 'CHK-5', 'date_issued' => now()->toDateString()])->assertOk();
        $after = $this->actingAs($this->finance)->getJson($url)->assertOk();
        $this->assertSame([], $after->json('ledger_pending'));
        $this->assertTrue(collect($after->json('expenses'))->contains(fn ($row) => $row['kind'] === 'payroll' && $row['status'] === 'Verified' && (float) $row['amount'] === 30000.0));
    }

    public function test_signatories_name_the_first_active_finance_admin_and_the_project_leader(): void
    {
        $url = "/api/projects/{$this->project->id}";
        $this->actingAs($this->assistant)->getJson($url)->assertOk()
            ->assertJsonPath('signatories.finance_admin', $this->finance->name)
            ->assertJsonPath('signatories.project_leader', $this->projectLeader->name)
            // Who the Project Leader is (the print swaps "Noted by" to the
            // Program Leader when they print it themselves).
            ->assertJsonPath('signatories.project_leader_id', $this->projectLeader->id)
            ->assertJsonPath('signatories.program_leader', $this->programLeader->name);

        // The first Finance/Admin deactivated: the next active one.
        AuditLogger::muted(fn () => $this->finance->update(['is_active' => false]));
        $this->getJson($url)->assertJsonPath('signatories.finance_admin', $this->finance2->name);

        // None active: null (a blank "Finance/Admin Staff" line).
        AuditLogger::muted(fn () => $this->finance2->update(['is_active' => false]));
        $this->getJson($url)->assertJsonPath('signatories.finance_admin', null);
    }

    public function test_report_signatories_names_the_program_leader(): void
    {
        $this->actingAs($this->finance)->getJson('/api/report-signatories')->assertOk()
            ->assertExactJson(['program_leader' => $this->programLeader->name]);

        $this->app['auth']->forgetGuards();
        $this->getJson('/api/report-signatories')->assertUnauthorized();
    }
}
