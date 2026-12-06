<?php

namespace Tests\Feature;

use App\Models\ApprovalRequest;
use App\Models\AuditTrail;
use App\Models\Expense;
use App\Models\FundingAgency;
use App\Models\LibCategory;
use App\Models\Payroll;
use App\Models\PayrollBatch;
use App\Models\Project;
use App\Models\ProjectPersonnel;
use App\Models\ProjectTranche;
use App\Models\ProjectUser;
use App\Models\PurchaseRequest;
use App\Models\Role;
use App\Models\User;
use App\Services\AuditLogger;
use App\Services\ProjectFinancialService;
use Carbon\Carbon;
use Database\Seeders\LiveSampleDataSeeder;
use Illuminate\Console\Command;
use Illuminate\Console\OutputStyle;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Notification;
use Symfony\Component\Console\Input\ArrayInput;
use Symfony\Component\Console\Output\BufferedOutput;
use Tests\TestCase;

/**
 * LiveSampleDataSeeder: sample data for the live project RP-2026-101, added
 * once, without emails or notifications, within every line item and the
 * released funds, with the real workflow's trail; nothing on a dry run.
 */
class LiveSampleDataSeederTest extends TestCase
{
    use RefreshDatabase;

    private const MOOE = [
        'Laptops for Software development' => 150000,
        'Computer Programmer' => 100000,
        'Computer Operator' => 100000,
        'IoT devices' => 450000,
        'Servers(Cloud)' => 100000,
        'Internet Subscription Expenses' => 40000,
        'Office Supplies' => 50000,
        'Local' => 100000,
        'Training Expenses' => 80000,
        'Rent Expenses' => 60000,
    ];

    /** The MOOE line items plus the 120,000 honoraria line. */
    private const BUDGET = 1350000;

    /** OR number => line item of its kind. */
    private const EXPECTED_LINES = [
        'WQ-SMP-OR-2026-001' => 'Office Supplies',
        'WQ-SMP-OR-2026-002' => 'IoT devices',
        'WQ-SMP-OR-2026-003' => 'IoT devices',
        'WQ-SMP-OR-2026-004' => 'Servers(Cloud)',
        'WQ-SMP-OR-2026-005' => 'Local',
        'WQ-SMP-OR-2026-006' => 'Laptops for Software development',
        'WQ-SMP-OR-2026-007' => 'Training Expenses',
        'WQ-SMP-OR-2026-008' => 'Internet Subscription Expenses',
        'WQ-SMP-OR-2026-009' => 'Local',
        'WQ-SMP-OR-2026-010' => 'Rent Expenses',
        'WQ-SMP-OR-2026-011' => 'Computer Programmer',
        'WQ-SMP-OR-2026-012' => 'Servers(Cloud)',
        'WQ-SMP-OR-2026-013' => 'IoT devices',
        'WQ-SMP-OR-2026-014' => 'Training Expenses',
        'WQ-SMP-OR-2026-015' => 'Local',
        'WQ-SMP-OR-2026-016' => 'Computer Operator',
    ];

    private Project $project;
    private User $leader;
    private User $assistant;
    private User $finance;
    private User $researcher;
    private User $programLeader;
    private LibCategory $honoraria;

    protected function setUp(): void
    {
        parent::setUp();
        Carbon::setTestNow(Carbon::parse('2026-12-06 09:00:00'));
        putenv('DEMO_SAMPLE_DRY_RUN');
        Notification::fake();
        Mail::fake();

        AuditLogger::muted(function () {
            $funder = FundingAgency::firstOrCreate(['acronym' => 'DOST-PCIEERD'], ['name' => 'DOST-PCIEERD']);
            $this->project = Project::create([
                'code' => LiveSampleDataSeeder::PROJECT_CODE,
                'title' => 'Smart Water Quality Monitoring for Lake Lanao Coastal Barangays',
                'funding_agency_id' => $funder->id,
                'total_approved_budget' => self::BUDGET,
                'start_date' => '2026-01-15',
                'end_date' => '2027-06-30',
                'status' => 'ongoing',
            ]);

            $this->honoraria = $this->line('PS', 'Honoraria of Project Staff', 120000);
            // The MOOE line items of the live RP-2026-101 LIB (names exactly as there).
            foreach (self::MOOE as $name => $amount) {
                $this->line('MOOE', $name, $amount);
            }

            $this->release(1, 900000, '2026-02-10');
            $this->release(2, 350000, '2026-08-01');

            $this->leader = $this->member('project-leader');
            $this->assistant = $this->member('research-assistant');
            $this->finance = $this->member('finance-admin');
            $this->researcher = $this->member('researcher');
            $this->programLeader = $this->person('program-leader');

            ProjectPersonnel::create([
                'project_id' => $this->project->id, 'user_id' => $this->researcher->id, 'position' => 'Science Research Assistant',
                'lib_category_id' => $this->honoraria->id, 'special_order_no' => 'SO No. 0450-OP s. 2026',
                'effective_from' => '2026-02-01', 'effective_to' => '2026-12-31', 'monthly_honorarium' => 7500,
            ]);
        });
    }

    protected function tearDown(): void
    {
        putenv('DEMO_SAMPLE_DRY_RUN');
        Carbon::setTestNow();
        parent::tearDown();
    }

    public function test_it_adds_the_sample_data_once_without_any_notification_or_mail(): void
    {
        $this->seed(LiveSampleDataSeeder::class);
        $after = $this->snapshot();

        $expenses = Expense::where('project_id', $this->project->id)->get();
        $this->assertSame(16, $expenses->count());
        $this->assertTrue($expenses->every(fn (Expense $e) => str_starts_with($e->reference_no, LiveSampleDataSeeder::PREFIX)));
        $this->assertSame(['endorsed' => 2, 'returned' => 1, 'submitted' => 2, 'verified' => 11], $expenses->countBy('workflow_status')->sortKeys()->all());
        $verified = (float) $expenses->where('workflow_status', 'verified')->sum('amount');
        $this->assertGreaterThanOrEqual(550000, $verified);
        $this->assertLessThanOrEqual(700000, $verified);
        $this->assertSame('Attach the official receipt. The uploaded file is only a delivery receipt.', $expenses->firstWhere('workflow_status', 'returned')->return_reason);
        $this->assertTrue($expenses->every(fn (Expense $e) => strlen($e->description) >= 10 && $e->payee !== null));
        foreach ($expenses as $expense) {
            $this->assertTrue($expense->receipts()->exists(), $expense->reference_no . ' has a receipt');
            $date = $expense->expense_date->toDateString();
            $this->assertTrue($date >= '2026-02-01' && $date <= '2026-12-05', $date);
        }
        // Only MOOE lines; never the honoraria line.
        $this->assertFalse($expenses->contains('lib_category_id', $this->honoraria->id));

        // Purchase requests: one approved and paid by a verified expense, one waiting, one returned.
        $requests = PurchaseRequest::where('project_id', $this->project->id)->get();
        $this->assertSame(['fulfilled' => 1, 'returned' => 1, 'submitted' => 1], $requests->countBy('workflow_status')->sortKeys()->all());
        $fulfilled = $requests->firstWhere('workflow_status', 'fulfilled');
        $this->assertStringStartsWith(LiveSampleDataSeeder::PREFIX, $fulfilled->pr_no);
        $linked = Expense::where('purchase_request_id', $fulfilled->id)->sole();
        $this->assertSame('verified', $linked->workflow_status);
        $this->assertSame('full', $fulfilled->fulfilment());

        // Release 1 released on Feb 10 through an approved fund release request.
        $release = ProjectTranche::where('project_id', $this->project->id)->where('release_number', 1)->sole();
        $this->assertSame(['released', '2026-02-10'], [$release->status, $release->released_at->toDateString()]);
        $approval = ApprovalRequest::where('project_tranche_id', $release->id)->sole();
        $this->assertSame(['disbursement', 'approved', $this->leader->id, $this->programLeader->id], [$approval->type, $approval->status, (int) $approval->requested_by, (int) $approval->reviewed_by]);
        $this->assertSame('upcoming', ProjectTranche::where('project_id', $this->project->id)->where('release_number', 2)->value('status'));

        // Payroll: February to October verified, November waiting for approval, 7,500 a month.
        $batches = PayrollBatch::where('project_id', $this->project->id)->orderBy('pay_month')->get();
        $this->assertSame(range(2, 11), $batches->pluck('pay_month')->all());
        $this->assertSame(array_merge(array_fill(0, 9, 'verified'), ['submitted']), $batches->pluck('workflow_status')->all());
        $rows = Payroll::where('project_id', $this->project->id)->get();
        $this->assertSame(10, $rows->count());
        $this->assertTrue($rows->every(fn (Payroll $row) => (float) $row->gross_pay === 7500.0 && (int) $row->personnel_id === $this->researcher->id && (int) $row->lib_category_id === $this->honoraria->id));
        $this->assertTrue($batches->every(fn (PayrollBatch $b) => $b->documents()->where('document_type', 'payroll_file')->exists()));

        // The dashboard figures come from the records.
        $financials = app(ProjectFinancialService::class)->financials($this->project->fresh());
        $this->assertSame(round($verified, 2), $financials['spent_expenses']);
        $this->assertSame(67500.0, $financials['spent_payroll']);
        $this->assertSame(round(self::BUDGET - $verified - 67500, 2), $financials['remaining']);
        $this->assertSame(100.0, $financials['receipt_compliance_pct']);

        // No email, no notification of any kind.
        Notification::assertNothingSent();
        Mail::assertNothingSent();
        $this->assertSame(0, DB::table('notifications')->count());

        // A second run adds nothing.
        $this->seed(LiveSampleDataSeeder::class);
        $this->assertEquals($after, $this->snapshot());
        Notification::assertNothingSent();
        Mail::assertNothingSent();
    }

    public function test_no_line_item_goes_over_its_allocation_or_the_released_funds(): void
    {
        $this->seed(LiveSampleDataSeeder::class);
        $this->assertWithinLimits();
    }

    public function test_a_small_release_scales_the_amounts_down_and_stays_within_every_limit(): void
    {
        AuditLogger::muted(fn () => ProjectTranche::where('project_id', $this->project->id)->where('release_number', 1)->update(['amount' => 300000]));
        AuditLogger::muted(fn () => LibCategory::where('project_id', $this->project->id)->where('line_item_name', 'Internet Subscription Expenses')->first()->update(['funder_amount' => 5000]));

        $this->seed(LiveSampleDataSeeder::class);

        $this->assertGreaterThan(0, Expense::where('project_id', $this->project->id)->count());
        $this->assertWithinLimits();
        Notification::assertNothingSent();
        Mail::assertNothingSent();
    }

    public function test_every_expense_and_purchase_request_is_on_the_line_item_of_its_kind(): void
    {
        $output = $this->seedWithOutput();

        $lines = LibCategory::where('project_id', $this->project->id)->pluck('line_item_name', 'id');
        $expenses = Expense::where('project_id', $this->project->id)->get()->keyBy('reference_no');
        $this->assertSame(array_keys(self::EXPECTED_LINES), $expenses->keys()->sort()->values()->all());
        foreach (self::EXPECTED_LINES as $ref => $line) {
            $this->assertSame($line, $lines[$expenses[$ref]->lib_category_id], $ref);
        }
        // The LIB has room for everything: nothing is scaled down.
        $this->assertSame(['186400.00', '142800.00', '23480.00'], [
            $expenses['WQ-SMP-OR-2026-002']->amount, $expenses['WQ-SMP-OR-2026-003']->amount, $expenses['WQ-SMP-OR-2026-013']->amount,
        ]);
        $this->assertSame('592700.00', number_format((float) $expenses->where('workflow_status', 'verified')->sum('amount'), 2, '.', ''));

        // Requests: A (paid by OR-002) and B on IoT devices, C on the laptop line; every item too.
        $requests = PurchaseRequest::where('project_id', $this->project->id)->with('items')->get()->keyBy('workflow_status');
        $expected = ['fulfilled' => 'IoT devices', 'submitted' => 'IoT devices', 'returned' => 'Laptops for Software development'];
        $this->assertEqualsCanonicalizing(array_keys($expected), $requests->keys()->all());
        foreach ($expected as $status => $line) {
            $this->assertSame($line, $lines[$requests[$status]->lib_category_id], $status);
            $this->assertTrue($requests[$status]->items->every(fn ($item) => $lines[$item->lib_category_id] === $line), $status);
        }
        $this->assertSame('186400.00', $requests['fulfilled']->estimated_amount);
        $this->assertSame((int) $expenses['WQ-SMP-OR-2026-002']->id, (int) $requests['fulfilled']->items->first()->expense_id);
        $this->assertSame('Iligan Computer Center', $requests['returned']->supplier);
        $this->assertSame('Attach a second quotation for comparison before resubmitting.', $requests['returned']->return_reason);

        // The document added after the laptop's return matches the return.
        $this->assertTrue($expenses['WQ-SMP-OR-2026-006']->documents()->where('file_name', 'like', 'delivery-receipt-and-warranty-card-%')->exists());
        $this->assertStringNotContainsString('left out', $output);
        $this->assertWithinLimits();
    }

    public function test_a_kind_without_its_line_item_is_left_out_and_never_moved_to_another_one(): void
    {
        // No line item matches "rent" any more.
        $venue = LibCategory::where('project_id', $this->project->id)->where('line_item_name', 'Rent Expenses')->first();
        // The group defaults to the name, and the seeder matches both.
        AuditLogger::muted(fn () => $venue->update(['line_item_name' => 'Field Office Space', 'expense_group' => 'Field Office Space']));

        $output = $this->seedWithOutput();

        $this->assertStringContainsString('No "rent" line item has room for "Rental of a field room in Barangay Bubong for sample processing and equipment storage, July 2026"; it is left out.', $output);
        $expenses = Expense::where('project_id', $this->project->id)->get();
        $this->assertCount(15, $expenses);
        $this->assertFalse($expenses->contains('reference_no', 'WQ-SMP-OR-2026-010'));
        $this->assertFalse($expenses->contains(fn (Expense $e) => str_contains($e->description, 'field room')));
        $this->assertFalse($expenses->contains('lib_category_id', $venue->id));
        $this->assertSame(10, $expenses->where('workflow_status', 'verified')->count());

        // Everything else is still on the line item of its kind.
        $lines = LibCategory::where('project_id', $this->project->id)->pluck('line_item_name', 'id');
        foreach ($expenses as $expense) {
            $this->assertSame(self::EXPECTED_LINES[$expense->reference_no], $lines[$expense->lib_category_id], $expense->reference_no);
        }
        $this->assertWithinLimits();
        Notification::assertNothingSent();
        Mail::assertNothingSent();
    }

    public function test_a_small_iot_room_scales_its_expenses_down_and_leaves_the_waiting_request_out(): void
    {
        $iot = LibCategory::where('project_id', $this->project->id)->where('line_item_name', 'IoT devices')->first();
        AuditLogger::muted(fn () => $iot->update(['funder_amount' => 200000]));

        $output = $this->seedWithOutput();

        $this->assertStringContainsString('IoT devices has room for only 57% of its planned expenses; they are scaled down.', $output);
        $onIot = Expense::where('project_id', $this->project->id)->where('lib_category_id', $iot->id)->orderBy('reference_no')->get();
        $this->assertSame(['WQ-SMP-OR-2026-002', 'WQ-SMP-OR-2026-003', 'WQ-SMP-OR-2026-013'], $onIot->pluck('reference_no')->all());
        [$probes, $loggers, $batteries] = $onIot->map(fn (Expense $e) => (float) $e->amount)->all();
        $this->assertTrue($probes < 186400 && $loggers < 142800 && $batteries < 23480);
        // Scaled by the same share, so the biggest stays the biggest.
        $this->assertTrue($probes > $loggers && $loggers > $batteries);
        $this->assertLessThanOrEqual(200000, $probes + $loggers + $batteries);
        $this->assertGreaterThan(190000, $probes + $loggers + $batteries);

        // Request A follows OR-002; the waiting request B no longer fits and is left out.
        $this->assertSame((string) number_format($probes, 2, '.', ''), PurchaseRequest::where('workflow_status', 'fulfilled')->value('estimated_amount'));
        $this->assertSame(0, PurchaseRequest::where('project_id', $this->project->id)->where('workflow_status', 'submitted')->count());
        $this->assertStringContainsString('No "iot" line item has room for "Replacement sensor cables and waterproof connectors for monitoring stations 4 to 6"; it is left out.', $output);
        $this->assertWithinLimits();
    }

    public function test_every_verified_expense_has_a_complete_trail(): void
    {
        $this->seed(LiveSampleDataSeeder::class);

        $verified = Expense::where('project_id', $this->project->id)->where('workflow_status', 'verified')->get();
        $this->assertCount(11, $verified);
        foreach ($verified as $expense) {
            $ref = $expense->reference_no;
            $this->assertSame([$this->assistant->id, $this->leader->id, $this->finance->id], [(int) $expense->recorded_by, (int) $expense->pl_reviewed_by, (int) $expense->verified_by], $ref);
            $this->assertTrue($expense->submitted_at->lt($expense->pl_reviewed_at) && $expense->pl_reviewed_at->lt($expense->verified_at), $ref);
            $this->assertSame('Verified by ' . $this->finance->name . '.', $expense->remarks);

            $entries = AuditTrail::where('model_type', 'Expense')->where('model_id', $expense->id)->orderBy('created_at')->orderBy('id')->get();
            $actions = $entries->pluck('action')->all();
            $this->assertSame('created', $actions[0], $ref);
            $this->assertSame('verified', end($actions), $ref);
            foreach (['submitted', 'endorsed'] as $action) {
                $this->assertContains($action, $actions, $ref);
            }
            $this->assertSame((int) $this->finance->id, (int) $entries->last()->user_id);
            $this->assertEquals($expense->verified_at, $entries->last()->created_at);
            $this->assertTrue($entries->every(fn (AuditTrail $e) => (int) $e->project_id === $this->project->id && $e->created_at->toDateString() <= '2026-12-05'));
        }

        // The Transactions dialog: every step named, earlier returns with their reason.
        $rows = collect();
        $page = 1;
        do {
            $response = $this->actingAs($this->leader)->getJson("/api/projects/{$this->project->id}/transactions?page={$page}")->assertOk();
            $rows = $rows->concat($response->json('transactions'));
        } while ($page++ < $response->json('meta.last_page'));

        $expenseRows = $rows->where('kind', 'expense')->keyBy('reference_no');
        $this->assertCount(11, $expenseRows);
        foreach ($expenseRows as $ref => $row) {
            $steps = collect($row['trail'])->keyBy('step');
            $this->assertSame(['Research Assistant', 'Project Leader', 'Finance/Admin Staff'], [
                $steps['submitted']['by']['role'], $steps['approved']['by']['role'], $steps['verified']['by']['role'],
            ], $ref);
            foreach (['submitted', 'approved', 'verified'] as $step) {
                $this->assertNotNull($steps[$step]['at'], "{$ref} {$step}");
            }
        }
        $returns = $rows->where('kind', 'expense')->flatMap(fn ($row) => collect($row['trail'])->where('step', 'returned'));
        $this->assertCount(2, $returns);
        $this->assertTrue($returns->every(fn ($step) => $step['by'] !== null && $step['reason'] !== null));

        // Payroll rows of the verified months carry their trail too.
        $payroll = $rows->where('kind', 'payroll');
        $this->assertCount(9, $payroll);
        $this->assertTrue($payroll->every(fn ($row) => collect($row['trail'])->every(fn ($step) => $step['by'] !== null && $step['at'] !== null)));
    }

    public function test_a_dry_run_writes_nothing(): void
    {
        $before = $this->snapshot();
        putenv('DEMO_SAMPLE_DRY_RUN=1');

        $this->seed(LiveSampleDataSeeder::class);

        $this->assertEquals($before, $this->snapshot());
        Notification::assertNothingSent();
        Mail::assertNothingSent();
    }

    public function test_without_the_project_nothing_is_written(): void
    {
        AuditLogger::muted(fn () => $this->project->update(['code' => 'RP-2026-999']));
        $before = $this->snapshot();

        $this->seed(LiveSampleDataSeeder::class);

        $this->assertEquals($before, $this->snapshot());
        $this->assertSame(0, Project::where('code', LiveSampleDataSeeder::PROJECT_CODE)->count());
    }

    // ------------------------------------------------------------ helpers

    /** Run the seeder and return what it printed (warnings included). */
    private function seedWithOutput(): string
    {
        $buffer = new BufferedOutput();
        $command = new Command();
        $command->setLaravel($this->app);
        $command->setOutput(new OutputStyle(new ArrayInput([]), $buffer));
        $this->app->make(LiveSampleDataSeeder::class)->setContainer($this->app)->setCommand($command)->__invoke();

        return $buffer->fetch();
    }

    private function assertWithinLimits(): void
    {
        $financials = app(ProjectFinancialService::class);
        $project = $this->project->fresh();
        foreach ($financials->balancing($project)['line_items'] as $row) {
            foreach ($row['sources'] as $source => $values) {
                $this->assertGreaterThanOrEqual(-0.004, $values['available'], "{$row['name']} ({$source}) is over its allocation");
            }
            $this->assertLessThanOrEqual($row['allocated'] + 0.004, LibCategory::find($row['id'])->spentAmount(), $row['name']);
        }
        $this->assertLessThanOrEqual(ProjectFinancialService::releasedTotal($project) + 0.004, $financials->funderCommitted($project));
    }

    /** Every table the seeder may write, plus the release rows. */
    private function snapshot(): array
    {
        $counts = [];
        foreach (['expenses', 'purchase_requests', 'purchase_request_items', 'payroll_batches', 'payrolls', 'documents', 'document_contents', 'audit_trails', 'approval_requests', 'notifications', 'users', 'project_user', 'project_personnel', 'lib_categories', 'projects'] as $table) {
            $counts[$table] = DB::table($table)->count();
        }
        $counts['tranches'] = DB::table('project_tranches')->orderBy('id')->get()->map(fn ($row) => (array) $row)->all();
        $counts['lines'] = DB::table('lib_categories')->orderBy('id')->get()->map(fn ($row) => (array) $row)->all();

        return $counts;
    }

    private function line(string $type, string $name, float $amount): LibCategory
    {
        return LibCategory::create([
            'project_id' => $this->project->id, 'category_type' => $type,
            'line_item_name' => $name, 'allocated_amount' => $amount,
        ]);
    }

    private function release(int $number, float $amount, string $planned): void
    {
        ProjectTranche::create([
            'project_id' => $this->project->id, 'sequence' => $number, 'release_number' => $number,
            'name' => 'Release ' . $number, 'amount' => $amount, 'status' => 'upcoming',
            'planned_release_date' => $planned,
        ]);
    }

    private function person(string $slug): User
    {
        return User::create([
            'name' => ucwords(str_replace('-', ' ', $slug)) . ' ' . substr(uniqid(), -5),
            'email' => $slug . '.' . uniqid() . '@msumain.edu.ph',
            'password' => Hash::make('password123'),
            'role_id' => Role::where('slug', $slug)->value('id'),
            'is_active' => true,
            'email_verified_at' => now(),
        ]);
    }

    private function member(string $slug): User
    {
        $user = $this->person($slug);
        ProjectUser::create([
            'project_id' => $this->project->id, 'user_id' => $user->id,
            'role_id' => Role::where('slug', $slug)->value('id'), 'assigned_at' => now(),
        ]);

        return $user;
    }
}
