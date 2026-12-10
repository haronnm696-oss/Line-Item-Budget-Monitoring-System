<?php

namespace Tests\Feature;

use App\Models\ApprovalRequest;
use App\Models\AuditTrail;
use App\Models\LibCategory;
use App\Models\Payroll;
use App\Models\PayrollBatch;
use App\Models\User;
use App\Services\AuditLogger;
use App\Models\PayrollDeduction;
use App\Models\ProjectPersonnel;
use App\Services\PayrollService;
use App\Services\ProjectFinancialService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * Payroll: honoraria from the project's personnel (Special Orders) for a
 * pay period of consecutive months, amount = monthly honorarium x months
 * effective, with NO deductions and NO allowances (net = gross); and the
 * batch workflow with maker-checker, one audit entry and one notification
 * per batch hand-off.
 */
class PayrollTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    private LibCategory $ps;
    private string $month = '2026-11';

    protected function setUp(): void
    {
        parent::setUp();
        $this->buildWorkflowFixtures();
        $this->releaseFunds(); // funder spending starts after a release
        config(['documents.disk' => 'local']);
        Storage::fake('local');
        $this->ps = AuditLogger::muted(fn () => LibCategory::create([
            'project_id' => $this->project->id, 'category_type' => 'PS',
            'line_item_name' => 'Salaries of project staff', 'allocated_amount' => 900000,
        ]));
    }

    // ------------------------------------------------------------ pay period: honorarium x effective months

    public function test_a_row_is_the_monthly_honorarium_times_the_effective_months(): void
    {
        $this->appoint($this->researcher, 8800, '2025-10-01', '2025-12-31');

        $response = $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/payroll", ['month' => '2025-10', 'to' => '2025-12', 'lib_category_id' => $this->ps->id])
            ->assertCreated()
            ->assertJsonPath('month_label', 'October to December 2025')
            ->assertJsonPath('months', 3)
            ->assertJsonPath('batch.months', 3)
            // Numbered per project and year of creation; the period has its own label.
            ->assertJsonPath('batch.reference', 'PAY-' . now()->format('Y') . '-001')
            ->assertJsonCount(1, 'rows');

        $row = $response->json('rows.0');
        $this->assertSame('(8,800 x 3 months) = 26,400.00', $row['computation']);
        $this->assertSame(3, $row['months']);
        $this->assertEquals(8800, $row['basic']);
        $this->assertEquals(26400, $row['gross']);
        $this->assertEquals(26400, $row['net']);

        $batch = PayrollBatch::firstOrFail();
        $this->assertSame([2025, 10, 2025, 12], [$batch->pay_year, $batch->pay_month, $batch->period_end_year, $batch->period_end_month]);
        // Any month of the period opens the same batch.
        $this->getJson("/api/projects/{$this->project->id}/payroll?month=2025-11")->assertOk()
            ->assertJsonPath('batch.id', $batch->id)->assertJsonPath('month', '2025-10')->assertJsonPath('to', '2025-12');
    }

    public function test_someone_effective_from_november_is_billed_two_of_three_months(): void
    {
        $this->appoint($this->researcher, 8800, '2025-10-01', '2025-12-31');
        $this->appoint($this->assistant, 8800, '2025-11-01', '2026-06-30');
        $late = AuditLogger::muted(fn () => $this->member('researcher'));
        $this->appoint($late, 9000, '2026-01-01', '2026-06-30'); // not effective in the period

        $response = $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/payroll", ['month' => '2025-10', 'to' => '2025-12', 'lib_category_id' => $this->ps->id])
            ->assertCreated();

        $rows = collect($response->json('rows'))->keyBy('personnel.id');
        $this->assertSame('(8,800 x 2 months) = 17,600.00', $rows[$this->assistant->id]['computation']);
        $this->assertEquals(17600, $rows[$this->assistant->id]['gross']);
        $this->assertEquals(26400, $rows[$this->researcher->id]['gross']);
        $this->assertFalse($rows->has($late->id));

        $this->assertSame([[
            'user_id' => $late->id, 'name' => $late->name, 'reason' => 'not_effective', 'reason_text' => 'appointment not effective',
        ]], $response->json('not_included'));
        $this->assertStringContainsString("Not included: appointment not effective: {$late->name}.", $response->json('message'));
        $this->assertEquals(44000, $response->json('totals.gross'));
        $this->assertEquals(44000, $response->json('totals.net'));
    }

    public function test_a_changed_honorarium_in_the_period_is_paid_per_month(): void
    {
        $this->appoint($this->researcher, 8800, '2025-10-01', '2025-10-31');
        $this->appoint($this->researcher, 9000, '2025-11-01', '2025-12-31', false);

        $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/payroll", ['month' => '2025-10', 'to' => '2025-12', 'lib_category_id' => $this->ps->id])
            ->assertCreated()
            ->assertJsonPath('rows.0.computation', '(8,800 x 1 month) + (9,000 x 2 months) = 26,800.00')
            ->assertJsonPath('rows.0.months', 3);
    }

    public function test_net_equals_gross_with_no_deductions_or_allowance(): void
    {
        $payroll = $this->onePayroll();

        $this->assertSame(30000.0, (float) $payroll->gross_pay);
        $this->assertSame(30000.0, (float) $payroll->net_pay);
        $this->assertSame(0.0, (float) $payroll->total_deductions);
        $this->assertSame(0.0, (float) $payroll->allowance);
        $this->assertSame(0, PayrollDeduction::count());

        $run = $this->getJson("/api/projects/{$this->project->id}/payroll?month={$this->month}")->assertOk();
        $this->assertFalse($run->json('legacy_amounts'));
        foreach (['deductionBreakdown', 'unset_rules', 'rates_label'] as $gone) {
            $this->assertArrayNotHasKey($gone, $run->json());
        }
        foreach (['allowance', 'deductions', 'deduction_items'] as $gone) {
            $this->assertArrayNotHasKey($gone, $run->json('rows.0'));
        }
        $this->assertSame(['gross', 'net', 'recorded_deductions'], array_keys($run->json('totals')));
    }

    public function test_no_allowance_can_be_entered(): void
    {
        $payroll = $this->onePayroll();

        $this->actingAs($this->assistant)
            ->patchJson("/api/payroll/{$payroll->id}", ['allowance' => 1000])
            ->assertStatus(422)
            ->assertJsonPath('errors.allowance.0', 'Project honoraria have no allowance.');
        $this->assertSame(0.0, (float) $payroll->fresh()->allowance);
        $this->assertSame(30000.0, (float) $payroll->fresh()->gross_pay);
    }

    public function test_no_deduction_setting_or_payroll_file_is_needed_to_route(): void
    {
        $this->assertFalse(file_exists(config_path('payroll.php')));
        $this->assertNull(config('payroll'));
        $this->onePayroll();

        $this->startRouting($this->batch())->assertCreated()->assertJsonPath('routing.workflow_status', 'routing');
        $this->assertRowsAre('routing', 'draft');
    }

    public function test_overlapping_periods_are_refused(): void
    {
        $this->appoint($this->researcher, 8800, '2025-01-01', '2026-12-31');
        $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/payroll", ['month' => '2025-10', 'to' => '2025-12', 'lib_category_id' => $this->ps->id])
            ->assertCreated();

        foreach ([['2025-11', '2025-11'], ['2025-12', '2026-02'], ['2025-09', '2025-10'], ['2025-08', '2026-01'], ['2025-10', '2025-11']] as [$from, $to]) {
            $this->postJson("/api/projects/{$this->project->id}/payroll", ['month' => $from, 'to' => $to, 'lib_category_id' => $this->ps->id])
                ->assertStatus(422)
                ->assertJsonValidationErrors(['period']);
        }
        $this->postJson("/api/projects/{$this->project->id}/payroll", ['month' => '2025-11', 'to' => '2025-11', 'lib_category_id' => $this->ps->id])
            ->assertJsonPath('errors.period.0', 'November 2025 overlaps the October to December 2025 payroll of this project. Each month is paid in one payroll only: choose months that no other payroll covers.');
        // The page says so before preparing.
        $this->getJson("/api/projects/{$this->project->id}/payroll?month=2025-09&to=2025-10")->assertOk()
            ->assertJsonPath('batch', null)
            ->assertJsonPath('overlap_text', 'September to October 2025 overlaps the October to December 2025 payroll of this project. Each month is paid in one payroll only: choose months that no other payroll covers.');

        // The next quarter, right after, is fine.
        $this->postJson("/api/projects/{$this->project->id}/payroll", ['month' => '2026-01', 'to' => '2026-03', 'lib_category_id' => $this->ps->id])
            ->assertCreated();
        $this->assertSame(2, PayrollBatch::count());
        $this->assertSame(2, Payroll::count());

        // The last month cannot come first; at most 12 months.
        $this->postJson("/api/projects/{$this->project->id}/payroll", ['month' => '2026-06', 'to' => '2026-04', 'lib_category_id' => $this->ps->id])
            ->assertStatus(422)->assertJsonPath('errors.to.0', 'The last month cannot be before the first month.');
        $this->postJson("/api/projects/{$this->project->id}/payroll", ['month' => '2026-04', 'to' => '2027-04', 'lib_category_id' => $this->ps->id])
            ->assertStatus(422)->assertJsonPath('errors.to.0', 'A payroll covers at most 12 consecutive months.');
    }

    public function test_verified_batches_stay_as_recorded_and_draft_ones_recompute_without_deductions_or_allowances(): void
    {
        $this->rate($this->researcher, 30000);
        $legacy = function (string $stage, int $month) {
            return AuditLogger::muted(function () use ($stage, $month) {
                $batch = PayrollBatch::create(['project_id' => $this->project->id, 'pay_year' => 2026, 'pay_month' => $month, 'prepared_by' => $this->assistant->id, 'workflow_status' => $stage]);
                $row = Payroll::create([
                    'project_id' => $this->project->id, 'payroll_batch_id' => $batch->id, 'lib_category_id' => $this->ps->id,
                    'personnel_id' => $this->researcher->id, 'computed_by' => $this->assistant->id,
                    'pay_month' => $month, 'pay_year' => 2026, 'basic_rate' => 30000, 'allowance' => 1000,
                    'gross_pay' => 31000, 'total_deductions' => 3100, 'net_pay' => 27900,
                    'status' => Payroll::STATUS_FOR_WORKFLOW[$stage], 'workflow_status' => $stage,
                ]);
                PayrollDeduction::create(['payroll_id' => $row->id, 'deduction_type' => 'GSIS', 'amount' => 3100]);

                return $batch;
            });
        };
        $verified = $legacy('verified', 9);
        $draft = $legacy('draft', 10);

        // Verified: unchanged, shown as recorded.
        $this->actingAs($this->assistant)->getJson("/api/projects/{$this->project->id}/payroll?month=2026-09")->assertOk()
            ->assertJsonPath('legacy_amounts', true)
            ->assertJsonPath('batch.needs_recompute', false)
            ->assertJsonPath('rows.0.computation', '(30,000 x 1 month) + allowance 1,000.00 = 31,000.00')
            ->assertJsonPath('rows.0.recorded_deductions', 3100);
        $this->postJson("/api/projects/{$this->project->id}/payroll/compute", ['month' => '2026-09'])->assertStatus(422);
        $row = $verified->rows()->firstOrFail();
        $this->assertSame([31000.0, 1000.0, 3100.0, 27900.0], [(float) $row->gross_pay, (float) $row->allowance, (float) $row->total_deductions, (float) $row->net_pay]);
        $this->assertSame(1, $row->deductions()->count());
        $register = $this->getJson("/api/projects/{$this->project->id}/payroll-register")->assertOk();
        $this->assertTrue($register->json('has_recorded_deductions'));
        $this->assertEquals(27900, $register->json('totals.net'));

        // Draft: must be recomputed before it can be routed; then net = gross.
        $this->getJson("/api/projects/{$this->project->id}/payroll?month=2026-10")->assertJsonPath('batch.needs_recompute', true);
        $this->startRouting($draft)->assertStatus(422)
            ->assertJsonPath('errors.rows.0', PayrollService::NEEDS_RECOMPUTE);
        $this->postJson("/api/projects/{$this->project->id}/payroll/compute", ['month' => '2026-10'])->assertOk()
            ->assertJsonPath('legacy_amounts', false)
            ->assertJsonPath('batch.needs_recompute', false)
            ->assertJsonPath('rows.0.computation', '(30,000 x 1 month) = 30,000.00');
        $row = $draft->rows()->firstOrFail();
        $this->assertSame([30000.0, 0.0, 0.0, 30000.0], [(float) $row->gross_pay, (float) $row->allowance, (float) $row->total_deductions, (float) $row->net_pay]);
        $this->assertSame(0, $row->deductions()->count());
        $this->startRouting($draft)->assertCreated();
    }

    // ------------------------------------------------------------ create from personnel
    // Personnel records (who is paid, and how much): PersonnelTest.

    public function test_compute_names_personnel_with_no_honorarium_and_never_pays_them_zero(): void
    {
        $this->rate($this->researcher, 30000);
        $this->rate($this->assistant, 0); // 0.00: named, never a 0.00 row
        $this->createMonth();

        $run = $this->actingAs($this->assistant)->getJson("/api/projects/{$this->project->id}/payroll?month={$this->month}")->assertOk();
        // Members without a personnel record (Job Order, professional
        // services) are not paid through payroll and are not listed.
        $this->assertSame([['user_id' => $this->assistant->id, 'name' => $this->assistant->name, 'reason' => 'zero', 'reason_text' => 'honorarium 0.00']], $run->json('not_included'));

        $response = $this->postJson("/api/projects/{$this->project->id}/payroll/compute", ['month' => $this->month])->assertOk();
        $this->assertSame("Payroll computed for 1 entry. Not included (honorarium 0.00): {$this->assistant->name}.", $response->json('message'));
        $this->assertSame(1, Payroll::count());
        $this->assertSame(0, Payroll::where('gross_pay', 0)->count());
    }

    public function test_only_personnel_whose_period_covers_the_month_are_paid(): void
    {
        $this->rate($this->researcher, 30000);
        $this->rate($this->assistant, 20000);
        AuditLogger::muted(fn () => \App\Models\ProjectPersonnel::where('user_id', $this->assistant->id)
            ->update(['effective_from' => '2026-01-01', 'effective_to' => '2026-10-31']));

        $this->createMonth();
        $this->assertSame([$this->researcher->id], Payroll::pluck('personnel_id')->map(fn ($id) => (int) $id)->all());
    }

    public function test_recompute_removes_rows_whose_rate_became_zero_or_not_set(): void
    {
        $this->rate($this->researcher, 30000);
        $this->rate($this->assistant, 20000);
        $this->rate($this->projectLeader, 50000);
        $this->createMonth();
        $this->assertSame(3, Payroll::count());

        // The assistant's honorarium becomes 0.00 and the Project Leader's record is removed.
        $this->rate($this->assistant, 0);
        $this->setHonorarium($this->projectLeader, null);
        $removedIds = Payroll::whereIn('personnel_id', [$this->assistant->id, $this->projectLeader->id])->pluck('id');

        $audit = AuditTrail::count();
        $response = $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/payroll/compute", ['month' => $this->month])
            ->assertOk()
            ->assertJsonCount(1, 'rows')
            ->assertJsonPath('rows.0.personnel.id', $this->researcher->id);

        // Removed from the batch, not kept at their old amounts and never 0.00.
        $this->assertSame([$this->researcher->id], Payroll::pluck('personnel_id')->map(fn ($id) => (int) $id)->all());
        $this->assertSame(0, \App\Models\PayrollDeduction::whereIn('payroll_id', $removedIds)->count());
        $message = $response->json('message');
        $this->assertStringStartsWith('Payroll computed for 1 entry.', $message);
        $this->assertStringContainsString("Not included (honorarium 0.00): {$this->assistant->name}.", $message);
        $this->assertStringContainsString("Removed from this payroll: {$this->projectLeader->name}.", $message);
        $this->assertEqualsCanonicalizing([$this->assistant->name, $this->projectLeader->name], $response->json('removed_members'));

        // One "deleted" entry per removed row, one "computed" for the row kept.
        $this->assertSame($audit + 3, AuditTrail::count());
        $this->assertSame(2, AuditTrail::where('id', '>', $audit)->where('action', 'deleted')->count());
        $this->assertSame(1, AuditTrail::where('id', '>', $audit)->where('action', 'computed')->count());

        // Once in routing, clearing a rate changes nothing and compute is refused.
        $this->startRouting($this->batch())->assertCreated();
        $this->rate($this->researcher, 0);
        $this->postJson("/api/projects/{$this->project->id}/payroll/compute", ['month' => $this->month])
            ->assertStatus(422)
            ->assertJsonPath('errors.workflow_status.0', 'This payroll cannot be computed while it is in routing.');
        $this->assertSame(30000.0, (float) Payroll::where('personnel_id', $this->researcher->id)->value('gross_pay'));
    }

    public function test_create_for_a_month_computes_one_row_per_rated_active_member(): void
    {
        $this->rate($this->researcher, 40000);
        $this->rate($this->assistant, 20000);
        $inactive = AuditLogger::muted(fn () => $this->member('researcher'));
        $this->rate($inactive, 25000);
        AuditLogger::muted(fn () => $inactive->forceFill(['is_active' => false])->save());
        // The project leader is not personnel: no row, and not named.

        $audit = AuditTrail::count();
        $response = $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/payroll", ['month' => $this->month, 'lib_category_id' => $this->ps->id])
            ->assertCreated()
            ->assertJsonPath('month_label', 'November 2026')
            ->assertJsonCount(2, 'rows');
        $this->assertSame('Payroll created for 2 people.', $response->json('message'));

        $this->assertSame($audit + 2, AuditTrail::count());
        $this->assertSame(['created', 'created'], AuditTrail::latest('id')->take(2)->pluck('action')->all());

        // Honorarium only, one month: no deductions, no allowance, net = gross.
        $row = collect($response->json('rows'))->firstWhere('personnel.id', $this->researcher->id);
        $this->assertEquals(40000, $row['gross']);
        $this->assertEquals(40000, $row['net']);
        $this->assertSame('(40,000 x 1 month) = 40,000.00', $row['computation']);
        $this->assertSame('draft', $row['workflow_status']);
        $this->assertSame(0, Payroll::findOrFail($row['id'])->deductions()->count());

        // A second create for the same month adds nothing.
        $this->postJson("/api/projects/{$this->project->id}/payroll", ['month' => $this->month, 'lib_category_id' => $this->ps->id])
            ->assertStatus(422)
            ->assertJsonPath('errors.month.0', 'Payroll for November 2026 already exists for all personnel.');
        $this->assertSame(2, Payroll::count());
    }

    public function test_create_is_refused_without_rates_or_for_the_wrong_role_or_line_item(): void
    {
        $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/payroll", ['month' => $this->month, 'lib_category_id' => $this->ps->id])
            ->assertStatus(422)
            ->assertJsonPath('errors.month.0', 'No personnel with an appointment effective in November 2026 and a monthly honorarium. The Program Leader adds personnel on the project page.');

        $this->rate($this->researcher, 30000);
        $this->postJson("/api/projects/{$this->project->id}/payroll", ['month' => $this->month, 'lib_category_id' => $this->lineItem->id])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['lib_category_id']); // MOOE, not PS
        $this->postJson("/api/projects/{$this->project->id}/payroll", ['month' => '2026-13', 'lib_category_id' => $this->ps->id])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['month']);

        foreach ([$this->projectLeader, $this->researcher, $this->programLeader] as $user) {
            $this->actingAs($user)
                ->postJson("/api/projects/{$this->project->id}/payroll", ['month' => $this->month, 'lib_category_id' => $this->ps->id])
                ->assertForbidden();
        }
        $this->actingAs($this->outsider)
            ->postJson("/api/projects/{$this->project->id}/payroll", ['month' => $this->month, 'lib_category_id' => $this->ps->id])
            ->assertForbidden();

        $this->assertSame(0, Payroll::count());
    }

    public function test_compute_refreshes_every_row_while_the_batch_is_editable(): void
    {
        $this->rate($this->researcher, 30000);
        $this->rate($this->assistant, 20000);
        $this->createMonth();

        $this->rate($this->researcher, 40000);
        $this->rate($this->assistant, 25000);

        $audit = AuditTrail::count();
        $response = $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/payroll/compute", ['month' => $this->month])
            ->assertOk()
            ->assertJsonPath('rated_members', 2);
        $this->assertSame('Payroll computed for 2 entries.', $response->json('message'));
        $this->assertSame($audit + 2, AuditTrail::count()); // one per row changed
        $this->assertSame(40000.0, (float) Payroll::where('personnel_id', $this->researcher->id)->value('gross_pay'));
        $this->assertSame(25000.0, (float) Payroll::where('personnel_id', $this->assistant->id)->value('gross_pay'));

        // Not once the batch is in routing.
        $this->startRouting($this->batch())->assertCreated();
        $this->postJson("/api/projects/{$this->project->id}/payroll/compute", ['month' => $this->month])
            ->assertStatus(422)
            ->assertJsonPath('errors.workflow_status.0', 'This payroll cannot be computed while it is in routing.');
        $this->postJson("/api/projects/{$this->project->id}/payroll", ['month' => $this->month, 'lib_category_id' => $this->ps->id])
            ->assertStatus(422)
            ->assertJsonPath('errors.workflow_status.0', 'This payroll cannot be changed while it is in routing.');
    }

    public function test_rows_are_edited_only_while_the_batch_is_a_draft(): void
    {
        $payroll = $this->onePayroll();
        $otherPs = AuditLogger::muted(fn () => LibCategory::create([
            'project_id' => $this->project->id, 'category_type' => 'PS',
            'line_item_name' => 'Honoraria of consultants', 'allocated_amount' => 900000,
        ]));
        $audit = AuditTrail::count();

        // Only the PS line item changes; the honorarium stays the Special Order's.
        $this->actingAs($this->assistant)
            ->patchJson("/api/payroll/{$payroll->id}", ['lib_category_id' => $otherPs->id])
            ->assertOk()
            ->assertJsonPath('payroll.gross', 30000)
            ->assertJsonPath('payroll.net', 30000);
        $this->assertSame($audit + 1, AuditTrail::count());
        $this->assertSame((int) $otherPs->id, (int) $payroll->fresh()->lib_category_id);

        $batch = $this->batch();
        $this->startRouting($batch)->assertCreated();
        $this->patchJson("/api/payroll/{$payroll->id}", ['lib_category_id' => $this->ps->id])
            ->assertStatus(422)
            ->assertJsonPath('errors.workflow_status.0', 'This payroll cannot be edited while it is in routing.');

        // Sent back to draft by an office: editable again.
        $this->postJson("/api/payroll-batches/{$batch->id}/back-to-draft", ['remarks' => 'Check the line item.'])->assertOk();
        $this->patchJson("/api/payroll/{$payroll->id}", ['lib_category_id' => $this->ps->id])->assertOk();

        // Finance/Admin no longer edits payroll.
        $this->actingAs($this->finance)->patchJson("/api/payroll/{$payroll->id}", ['lib_category_id' => $otherPs->id])->assertForbidden();
    }

    // ------------------------------------------------------------ batch workflow

    public function test_the_batch_is_routed_and_the_check_pays_the_gross_on_each_ps_line_item(): void
    {
        // The Project Leader and a Finance/Admin are paid too: no escalation any more.
        $this->rate($this->researcher, 30000);
        $this->rate($this->projectLeader, 20000);
        $this->rate($this->finance, 45000);
        $this->createMonth();
        $batch = $this->batch();
        $finance = app(ProjectFinancialService::class);

        $audit = AuditTrail::count();
        $this->startRouting($batch)->assertCreated();
        $this->assertStep($audit, 'routed', $batch->id);
        $this->assertRowsAre('routing', 'draft');
        $this->assertSame(0, ApprovalRequest::count());
        // In routing: not spent, held from new requests.
        $this->assertSame(0.0, $finance->spent($this->project));
        $this->assertSame(95000.0, $finance->sourceBalance($this->project, $this->ps->id, 'funder')['in_routing']);

        foreach (['BUDGET', 'ACCOUNTING', 'CASHIER'] as $office) {
            $this->postJson("/api/payroll-batches/{$batch->id}/routing-steps", ['office' => $office, 'received_at' => now()->toDateString()])->assertOk();
        }
        $this->postJson("/api/payroll-batches/{$batch->id}/issue-check", ['check_no' => 'CHK-0451', 'date_issued' => now()->toDateString()])
            ->assertOk();

        $this->assertSame('paid', $batch->fresh()->workflow_status);
        $this->assertRowsAre('paid', 'released');
        // One verified expense for the PS line item: the gross pay.
        $this->assertSame(95000.0, $finance->spent($this->project));
        $this->assertSame(95000.0, $finance->spentPayroll($this->project));
        $expense = \App\Models\Expense::where('payroll_batch_id', $batch->id)->sole();
        $this->assertSame(['verified', 'payroll', 'CHK-0451', 95000.0], [$expense->workflow_status, $expense->source, $expense->check_no, (float) $expense->amount]);
        // The payroll register lists the paid batch.
        $register = $this->getJson("/api/projects/{$this->project->id}/payroll-register?period=all")->assertOk();
        $this->assertSame([$batch->id], array_column($register->json('months'), 'batch_id'));
        $this->assertEquals(95000, $register->json('totals.gross'));
    }

    public function test_only_research_assistants_prepare_and_route_payroll(): void
    {
        $this->onePayroll();
        $batch = $this->batch();

        foreach ([$this->projectLeader, $this->finance, $this->researcher, $this->programLeader, $this->outsider] as $user) {
            $this->startRouting($batch, $user)->assertForbidden();
            $this->actingAs($user)->postJson("/api/projects/{$this->project->id}/payroll/compute", ['month' => $this->month])->assertForbidden();
        }
        $this->assertSame('draft', $batch->fresh()->workflow_status);
    }

    public function test_payroll_files_are_no_longer_uploaded_but_older_ones_stay_listed(): void
    {
        $this->onePayroll();
        $batch = $this->batch();
        $this->payrollFileFor($batch, $this->assistant); // an older file

        $this->actingAs($this->assistant)->post("/api/payroll-batches/{$batch->id}/documents", [
            'file' => UploadedFile::fake()->create('payroll.pdf', 20, 'application/pdf'), 'document_type' => 'payroll_file',
        ], ['Accept' => 'application/json'])->assertStatus(405);

        $this->actingAs($this->projectLeader)->getJson("/api/payroll-batches/{$batch->id}/documents")->assertOk()->assertJsonCount(1, 'documents');
        $this->actingAs($this->outsider)->getJson("/api/payroll-batches/{$batch->id}/documents")->assertForbidden();
    }

    public function test_backfill_maps_the_old_payroll_status(): void
    {
        $base = [
            'project_id' => $this->project->id, 'lib_category_id' => $this->ps->id, 'computed_by' => $this->assistant->id,
            'pay_month' => 1, 'pay_year' => 2026, 'basic_rate' => 1, 'gross_pay' => 1, 'net_pay' => 1,
            'created_at' => '2026-01-31 08:00:00', 'updated_at' => '2026-02-02 08:00:00',
        ];
        $draft = DB::table('payrolls')->insertGetId($base + ['personnel_id' => $this->assistant->id, 'status' => 'draft']);
        $approved = DB::table('payrolls')->insertGetId($base + ['personnel_id' => $this->researcher->id, 'status' => 'approved']);
        $released = DB::table('payrolls')->insertGetId($base + ['personnel_id' => $this->finance->id, 'status' => 'released']);

        (require database_path('migrations/2026_11_17_000001_add_workflow_to_payrolls_table.php'))->backfill();

        $stage = fn ($id) => DB::table('payrolls')->where('id', $id)->value('workflow_status');
        $this->assertSame(['draft', 'verified', 'verified'], [$stage($draft), $stage($approved), $stage($released)]);
        $this->assertNotNull(DB::table('payrolls')->where('id', $released)->value('verified_at'));
    }

    public function test_existing_rows_are_grouped_into_monthly_batches(): void
    {
        $row = fn (int $month, int $personId, string $stage) => DB::table('payrolls')->insertGetId([
            'project_id' => $this->project->id, 'lib_category_id' => $this->ps->id, 'computed_by' => $this->assistant->id,
            'personnel_id' => $personId, 'pay_month' => $month, 'pay_year' => 2026, 'basic_rate' => 1, 'gross_pay' => 1,
            'net_pay' => 1, 'status' => $stage === 'verified' ? 'approved' : 'draft', 'workflow_status' => $stage,
            'created_at' => '2026-0' . $month . '-28 08:00:00', 'updated_at' => '2026-0' . $month . '-28 08:00:00',
        ]);
        // January: every row verified. February: mixed, so the batch is the least advanced (submitted).
        $jan = [$row(1, $this->assistant->id, 'verified'), $row(1, $this->researcher->id, 'verified')];
        $feb = [$row(2, $this->assistant->id, 'verified'), $row(2, $this->researcher->id, 'submitted')];

        $migration = require database_path('migrations/2026_11_18_000002_create_payroll_batches_table.php');
        $migration->backfill();
        $migration->backfill(); // safe to rerun

        $this->assertSame(2, PayrollBatch::count());
        $january = PayrollBatch::where('pay_month', 1)->firstOrFail();
        $february = PayrollBatch::where('pay_month', 2)->firstOrFail();
        $this->assertSame(['verified', 'submitted'], [$january->workflow_status, $february->workflow_status]);
        $this->assertSame($this->assistant->id, (int) $january->prepared_by);
        $this->assertSame($jan, Payroll::where('payroll_batch_id', $january->id)->orderBy('id')->pluck('id')->all());
        $this->assertSame($feb, Payroll::where('payroll_batch_id', $february->id)->orderBy('id')->pluck('id')->all());
        // Rows are left as they were.
        $this->assertSame('verified', Payroll::find($feb[0])->workflow_status);
    }

    // ------------------------------------------------------------ helpers

    /** A personnel record (Special Order) for $user; $replace removes their other records first. */
    private function appoint(User $user, float $monthly, string $from, string $to, bool $replace = true): void
    {
        AuditLogger::muted(function () use ($user, $monthly, $from, $to, $replace) {
            if ($replace) {
                ProjectPersonnel::where('project_id', $this->project->id)->where('user_id', $user->id)->delete();
            }
            ProjectPersonnel::create([
                'project_id' => $this->project->id, 'user_id' => $user->id, 'position' => 'Project Staff',
                'special_order_no' => 'SO No. 0002 s. 2025', 'effective_from' => $from, 'effective_to' => $to,
                'monthly_honorarium' => $monthly,
            ]);
        });
    }

    /** The person's personnel record with this monthly honorarium (project period). */
    private function rate(User $user, float $monthly): void
    {
        $this->setHonorarium($user, $monthly);
    }

    private function createMonth(?User $by = null): void
    {
        $this->actingAs($by ?? $this->assistant)
            ->postJson("/api/projects/{$this->project->id}/payroll", ['month' => $this->month, 'lib_category_id' => $this->ps->id])
            ->assertCreated();
    }

    /** One draft payroll row (researcher, 30,000) prepared by $by. */
    private function onePayroll(?User $by = null): Payroll
    {
        $this->rate($this->researcher, 30000);
        $this->createMonth($by);

        return Payroll::where('personnel_id', $this->researcher->id)->firstOrFail();
    }

    private function batch(): PayrollBatch
    {
        return PayrollBatch::where('project_id', $this->project->id)->where('pay_year', 2026)->where('pay_month', 11)->firstOrFail();
    }

    private function assertRowsAre(string $stage, string $status): void
    {
        $rows = Payroll::where('payroll_batch_id', $this->batch()->id)->get();
        $this->assertTrue($rows->isNotEmpty());
        $this->assertSame([$stage], $rows->pluck('workflow_status')->unique()->values()->all());
        $this->assertSame([$status], $rows->pluck('status')->unique()->values()->all());
    }

    private function assertStep(int $before, string $action, int $batchId): void
    {
        $this->assertSame($before + 1, AuditTrail::count(), "one audit entry for {$action}");
        $entry = AuditTrail::latest('id')->firstOrFail();
        $this->assertSame([$action, 'PayrollBatch', $batchId, $this->project->id], [$entry->action, $entry->model_type, (int) $entry->model_id, (int) $entry->project_id]);
    }

    private function assertNotified(User $user, string $event, ?string $link = null): void
    {
        $rows = $user->notifications()->get()->filter(fn ($n) => ($n->data['kind'] ?? null) === 'payroll' && ($n->data['event'] ?? null) === $event);
        $this->assertCount(1, $rows, "{$user->name}: one payroll {$event} notification");
        if ($link) {
            $this->assertSame($link, $rows->first()->data['link']);
        }
    }
}
