<?php

namespace Tests\Feature;

use App\Models\Expense;
use App\Models\LibCategory;
use App\Models\Payroll;
use App\Models\PayrollBatch;
use App\Models\Project;
use App\Services\AuditLogger;
use App\Services\ProjectFinancialService;
use App\Services\QuarterlyReportService;
use Carbon\Carbon;
use Carbon\CarbonImmutable;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * GET /api/projects/{project}/reports/quarterly?year=YYYY
 *
 * A two-year project (Jul 2025 – Jun 2027). Supplies (MOOE, 500,000) and
 * Honoraria (PS, 300,000). Spent, dated as the List of disbursements dates it:
 *
 *   2025-11-20  manual expense            Supplies    10,000.00  (Q4 2025)
 *   2026-02-10  manual expense            Supplies     1,000.00  (Q1, no date issued)
 *   2026-05-15  purchase request check    Supplies     2,500.00  (Q2, date issued; expense date Mar 1)
 *   2026-03-31  payroll verified (rows)   Honoraria    6,000.00  (Q1, Jan–Mar 2026 batch)
 *   2026-08-05  payroll check             Honoraria    4,000.00  (Q3; its batch rows are "paid" and never counted)
 *   2027-01-10  manual expense            Supplies       700.00  (Q1 2027)
 *
 * Not spent: a submitted expense (Q3 2026) and a submitted payroll batch.
 */
class QuarterlyReportTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    private LibCategory $ps;

    protected function setUp(): void
    {
        parent::setUp();
        Carbon::setTestNow(Carbon::parse('2026-08-20 10:00:00', 'Asia/Manila'));
        $this->buildWorkflowFixtures();

        AuditLogger::muted(function () {
            $this->project->update(['start_date' => '2025-07-01', 'end_date' => '2027-06-30']);
            $this->ps = LibCategory::create([
                'project_id' => $this->project->id, 'category_type' => 'PS',
                'line_item_name' => 'Honoraria of project staff', 'allocated_amount' => 300000,
            ]);

            $this->expenseIn('verified', null, true, ['amount' => 10000, 'expense_date' => '2025-11-20']);
            $this->expenseIn('verified', null, true, ['amount' => 1000, 'expense_date' => '2026-02-10']);
            $this->expenseIn('verified', null, true, [
                'amount' => 2500, 'expense_date' => '2026-03-01', 'date_issued' => '2026-05-15',
                'source' => Expense::SOURCE_PURCHASE_REQUEST, 'check_no' => 'CHK-1',
            ]);
            $this->expenseIn('verified', null, true, ['amount' => 700, 'expense_date' => '2027-01-10']);
            $this->expenseIn('submitted', null, true, ['amount' => 900, 'expense_date' => '2026-08-01']);

            // Verified before routing: the rows are spent (Jan–Mar 2026, dated Mar 31).
            $this->batch(1, 'verified', 6000, 3, Carbon::parse('2026-04-10'));
            // Paid by check: the check's expense is spent, the rows are not.
            $paid = $this->batch(6, 'paid', 4000);
            $this->expenseIn('verified', null, false, [
                'lib_category_id' => $this->ps->id, 'amount' => 4000, 'expense_date' => '2026-08-05', 'date_issued' => '2026-08-05',
                'source' => Expense::SOURCE_PAYROLL, 'payroll_batch_id' => $paid->id, 'check_no' => 'CHK-2',
            ]);
            $this->batch(7, 'submitted', 5000);
        });
    }

    protected function tearDown(): void
    {
        Carbon::setTestNow();
        parent::tearDown();
    }

    private function batch(int $month, string $status, float $gross, int $months = 1, ?Carbon $verifiedAt = null): PayrollBatch
    {
        $batch = PayrollBatch::create([
            'project_id' => $this->project->id, 'pay_year' => 2026, 'pay_month' => $month,
            'period_end_year' => $months > 1 ? 2026 : null, 'period_end_month' => $months > 1 ? $month + $months - 1 : null,
            'prepared_by' => $this->assistant->id, 'workflow_status' => $status,
            'verified_by' => $status === 'verified' ? $this->finance->id : null,
            'verified_at' => $status === 'verified' ? $verifiedAt : null,
        ]);
        Payroll::create([
            'project_id' => $this->project->id, 'payroll_batch_id' => $batch->id, 'lib_category_id' => $this->ps->id,
            'personnel_id' => $this->researcher->id, 'computed_by' => $this->assistant->id,
            'pay_year' => 2026, 'pay_month' => $month, 'basic_rate' => $gross / $months, 'months' => $months,
            'computation' => [['honorarium' => $gross / $months, 'months' => $months]],
            'gross_pay' => $gross, 'net_pay' => $gross,
            'status' => $status === 'verified' ? 'approved' : 'draft', 'workflow_status' => $status,
        ]);

        return $batch;
    }

    private function report(int $year, $user = null): array
    {
        return $this->actingAs($user ?? $this->projectLeader)
            ->getJson("/api/projects/{$this->project->id}/reports/quarterly?year={$year}")
            ->assertOk()->json();
    }

    private function quarter(array $report, int $quarter): array
    {
        return $report['quarters'][$quarter - 1];
    }

    public function test_spent_is_counted_in_the_quarter_of_its_date_issued(): void
    {
        $report = $this->report(2026);

        $this->assertSame(['Q1', 'Q2', 'Q3', 'Q4'], array_column($report['quarters'], 'label'));
        $this->assertEquals([1000, 2500, 0, 0], array_map(fn ($q) => $q['mooe']['spent_quarter'], $report['quarters']));
        $this->assertEquals([6000, 0, 4000, 0], array_map(fn ($q) => $q['ps']['spent_quarter'], $report['quarters']));
        $this->assertEquals([7000, 2500, 4000, 0], array_map(fn ($q) => $q['total']['spent_quarter'], $report['quarters']));
    }

    public function test_cumulative_adds_every_earlier_quarter_of_the_year_only(): void
    {
        $report = $this->report(2026);

        // 2025's 10,000 is not in 2026's cumulative.
        $this->assertEquals([7000, 9500, 13500, 13500], array_map(fn ($q) => $q['total']['cumulative'], $report['quarters']));
        $this->assertEquals([1000, 3500, 3500, 3500], array_map(fn ($q) => $q['mooe']['cumulative'], $report['quarters']));
    }

    public function test_remaining_counts_earlier_years_of_a_multi_year_project(): void
    {
        $q1 = $this->quarter($this->report(2026), 1);

        $this->assertEquals(500000, $q1['mooe']['allocated']);
        $this->assertEquals(300000, $q1['ps']['allocated']);
        $this->assertEquals(800000, $q1['total']['allocated']);
        // 500,000 - (10,000 in 2025 + 1,000 in Q1 2026); 2027 not yet.
        $this->assertEquals(489000, $q1['mooe']['remaining']);
        $this->assertEquals(294000, $q1['ps']['remaining']);
        $this->assertEquals(783000, $q1['total']['remaining']);
        $this->assertEquals(2.1, $q1['total']['used_percent']); // 17,000 / 800,000 = 2.125

        $q4 = $this->quarter($this->report(2026), 4);
        $this->assertEquals(486500, $q4['mooe']['remaining']);
        $this->assertEquals(290000, $q4['ps']['remaining']);

        $q1Next = $this->quarter($this->report(2027), 1);
        $this->assertEquals(700, $q1Next['mooe']['spent_quarter']);
        $this->assertEquals(485800, $q1Next['mooe']['remaining']);
    }

    public function test_line_items_carry_the_same_figures(): void
    {
        $q3 = $this->quarter($this->report(2026), 3);
        $lines = collect($q3['line_items'])->keyBy('line_item');

        $this->assertSame('PS', $q3['line_items'][0]['category'], 'PS line items first');
        $this->assertEquals(['category' => 'PS', 'allocated' => 300000, 'spent_quarter' => 4000, 'cumulative' => 10000, 'remaining' => 290000],
            collect($lines['Honoraria of project staff'])->only(['category', 'allocated', 'spent_quarter', 'cumulative', 'remaining'])->all());
        $this->assertEquals(['category' => 'MOOE', 'allocated' => 500000, 'spent_quarter' => 0, 'cumulative' => 3500, 'remaining' => 486500],
            collect($lines['Supplies'])->only(['category', 'allocated', 'spent_quarter', 'cumulative', 'remaining'])->all());
    }

    public function test_payroll_is_never_counted_twice(): void
    {
        $report = $this->report(2026);
        $psYear = array_sum(array_map(fn ($q) => $q['ps']['spent_quarter'], $report['quarters']));

        // 6,000 verified rows + 4,000 check; the paid batch's 4,000 rows and the submitted batch count nowhere.
        $this->assertEquals(10000, $psYear);
    }

    public function test_the_quarters_add_up_to_spent_everywhere(): void
    {
        $service = app(ProjectFinancialService::class);
        $all = 0.0;
        foreach ([2025, 2026, 2027] as $year) {
            $report = $this->report($year);
            $sum = array_sum(array_map(fn ($q) => $q['total']['spent_quarter'], $report['quarters']));
            $all += $sum;

            // The List of disbursements of the same year shows the same total.
            $list = $this->actingAs($this->projectLeader)->getJson("/api/projects/{$this->project->id}/disbursements?year={$year}")->json('meta.amount');
            $this->assertEquals($list, $sum, "year {$year}");
        }

        $this->assertEquals($service->spent($this->project), round($all, 2));
        $this->assertEquals(24200, round($all, 2));
        $q4 = $this->quarter($this->report(2027), 4);
        $this->assertEquals($service->financials($this->project)['spent'], $q4['total']['allocated'] - $q4['total']['remaining']);

        $byLine = ProjectFinancialService::spentByLineItem($this->project->id);
        foreach ($q4['line_items'] as $line) {
            $this->assertEquals($byLine[$line['id']] ?? 0, $line['allocated'] - $line['remaining'], $line['line_item']);
        }
    }

    public function test_years_and_the_default_quarter(): void
    {
        $report = $this->report(2026);
        $this->assertSame([2027, 2026, 2025], $report['years']);
        // Aug 20, 2026 (Asia/Manila) is inside the project: Q3 2026.
        $this->assertSame(['year' => 2026, 'quarter' => 3], $report['default']);

        // Without ?year=, the default year.
        $plain = $this->actingAs($this->projectLeader)->getJson("/api/projects/{$this->project->id}/reports/quarterly")->assertOk()->json();
        $this->assertSame(2026, $plain['year']);

        // After the project: its last quarter.
        $service = app(QuarterlyReportService::class);
        $this->assertSame(['year' => 2027, 'quarter' => 2], $service->defaultPeriod($this->project->fresh(), CarbonImmutable::parse('2028-03-01')));
        // An extension moves the last quarter.
        $this->project->update(['extended_end_date' => '2027-12-31']);
        $this->assertSame(['year' => 2027, 'quarter' => 4], $service->defaultPeriod($this->project->fresh(), CarbonImmutable::parse('2028-03-01')));
    }

    public function test_the_year_is_checked(): void
    {
        $this->actingAs($this->projectLeader)->getJson("/api/projects/{$this->project->id}/reports/quarterly?year=1999")->assertStatus(422);
        $this->actingAs($this->projectLeader)->getJson("/api/projects/{$this->project->id}/reports/quarterly?year=abc")->assertStatus(422);
    }

    public function test_every_project_role_and_the_program_leader_may_read_it(): void
    {
        foreach ([$this->projectLeader, $this->finance, $this->assistant, $this->researcher, $this->programLeader] as $user) {
            $total = $this->quarter($this->report(2026, $user), 1)['total']['spent_quarter'];
            $this->assertEquals(7000, $total);
        }
    }

    public function test_people_outside_the_project_may_not(): void
    {
        $this->getJson("/api/projects/{$this->project->id}/reports/quarterly?year=2026")->assertUnauthorized();
        $this->actingAs($this->outsider)->getJson("/api/projects/{$this->project->id}/reports/quarterly?year=2026")->assertForbidden();
    }

    public function test_the_csv_report_types_still_answer(): void
    {
        $this->actingAs($this->projectLeader)->get("/api/projects/{$this->project->id}/reports/utilization")->assertOk();
        $this->actingAs($this->projectLeader)->get("/api/projects/{$this->project->id}/reports/nope")->assertNotFound();
    }
}
