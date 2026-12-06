<?php

namespace Database\Seeders;

use App\Models\ApprovalRequest;
use App\Models\AuditTrail;
use App\Models\Document;
use App\Models\Expense;
use App\Models\LibCategory;
use App\Models\Payroll;
use App\Models\PayrollBatch;
use App\Models\Project;
use App\Models\ProjectTranche;
use App\Models\ProjectUser;
use App\Models\PurchaseRequest;
use App\Models\PurchaseRequestItem;
use App\Models\User;
use App\Services\AuditLogger;
use App\Services\DocumentStorage;
use App\Services\PayrollService;
use App\Services\ProjectFinancialService;
use App\Services\PurchaseRequestService;
use Carbon\Carbon;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Seeder;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;
use RuntimeException;

/**
 * Production-safe sample data for the live project RP-2026-101 ("Smart Water
 * Quality Monitoring for Lake Lanao Coastal Barangays"), so the dashboards of
 * its Project Leader, Research Assistant, Finance/Admin and Researchers have
 * content. It is deliberately NOT called by DatabaseSeeder.
 *
 *   php artisan db:seed --class=LiveSampleDataSeeder --force
 *   DEMO_SAMPLE_DRY_RUN=1 php artisan db:seed --class=LiveSampleDataSeeder --force
 *
 * Rules:
 * - The project is found by code only and is never created; when it is
 *   missing the seeder warns and stops.
 * - People are found by their role on the project (project_user): the
 *   Project Leader, Research Assistant and Finance/Admin. No user is created
 *   or changed; no name or email is hard-coded.
 * - Only adds rows. The single exception: when nothing has been released,
 *   the project's next scheduled release (Release 1) is marked released on
 *   Feb 10, 2026 the way the system does it (an approved fund release
 *   request; ProgramDashboardService::applyDecision).
 * - Line items, the personnel (Special Order) and their honoraria come from
 *   the project. Each expense and purchase request goes only to a line item
 *   of its kind (KINDS), never to another one; when its kind has no line
 *   item with room, it is left out with a warning. Amounts are scaled down
 *   when the released funds or a line item's available balance would not
 *   cover them, so no line item goes over
 *   its allocation and funder spending stays within the released total
 *   (checked again after writing; a failure rolls everything back).
 * - No notification and no email: the workflow services are not called for
 *   their steps; records and audit entries are written directly, in the
 *   same format as the real workflow, with historical timestamps.
 * - Idempotent: every OR and reference number starts with "WQ-SMP-". If the
 *   project already has such a record, the whole seeder is skipped.
 * - DEMO_SAMPLE_DRY_RUN=1 prints the plan and writes nothing.
 * - Everything is written in one DB::transaction.
 */
class LiveSampleDataSeeder extends Seeder
{
    public const PROJECT_CODE = 'RP-2026-101';

    public const PREFIX = 'WQ-SMP-';

    private const FIRST_DAY = '2026-02-01';
    private const LAST_DAY = '2026-12-05';
    private const RELEASE_DAY = '2026-02-10';
    private const TIMEZONE = 'Asia/Manila';

    /**
     * Words (case-insensitive, in the line item's name, group or subgroup)
     * that point a kind to its line item, tried in this order. A record goes
     * only to a line item of its own kind, never to another one.
     */
    private const KINDS = [
        'laptop' => ['laptop'],
        'iot' => ['iot'],
        'cloud' => ['server', 'cloud'],
        'internet' => ['internet'],
        'supplies' => ['office suppl', 'suppl'],
        'travel' => ['local', 'travel'],
        'training' => ['training'],
        'rent' => ['rent'],
        'programmer' => ['programmer'],
        'operator' => ['operator'],
    ];

    /** Smallest amount a lowered record may keep. */
    private const MIN_LOWERED = 1000.0;

    /**
     * The expenses: key => [kind, final status, purchase date, payee,
     * description, amount, history]. History: 'pr' (paid through the approved
     * purchase request), 'returned_once' / 'rejected_once' (a return by the
     * Project Leader / a rejection by Finance/Admin before it was verified),
     * 'attached' (the document the encoder added after the return),
     * 'return' (why a returned expense was returned). Payees are fictitious.
     */
    private const EXPENSES = [
        'E01' => ['supplies', 'verified', '2026-02-16', 'Lanao Office and School Supplies', 'Field supplies for baseline sampling: waterproof labels, logbooks, markers and sample tags for Barangay Bubong', 18600.00, []],
        'E02' => ['iot', 'verified', '2026-02-24', 'Iligan Scientific Instruments Center', 'Multiparameter water quality sensor probes (pH, DO, turbidity; 4 units) for the coastal monitoring stations', 186400.00, ['pr' => 'A']],
        'E03' => ['iot', 'verified', '2026-03-12', 'Mindanao Electronics Depot', 'Solar-powered IoT data logger kits (6 sets) with GSM modules for the buoy stations', 142800.00, []],
        'E04' => ['cloud', 'verified', '2026-03-20', 'Lanao Digital Solutions', 'Cloud server subscription for the monitoring database and API, February to July 2026', 46750.00, []],
        'E05' => ['travel', 'verified', '2026-03-28', 'Marawi Lakeside Boat Services', 'Boat rental and fuel for the March sampling run across 6 coastal barangays of Lake Lanao', 24500.00, []],
        'E06' => ['laptop', 'verified', '2026-04-15', 'Iligan Computer Center', 'Laptop (Core i7, 16 GB RAM) for dashboard and firmware development', 58900.00, [
            'returned_once' => 'Attach the delivery receipt and the warranty card of the laptop.',
            'attached' => ['Delivery receipt and warranty card', 'Laptop (Core i7, 16 GB RAM), serial no. on file', 'Warranty: 1 year parts and service'],
        ]],
        'E07' => ['training', 'verified', '2026-05-09', 'Dansalan Function Hall and Catering', 'Community orientation on water quality monitoring for Barangays Bubong and Pagalamatan (venue and meals, 60 pax)', 32400.00, []],
        'E08' => ['internet', 'verified', '2026-05-20', 'Marawi Telecom Center', 'Prepaid data SIMs and load for sensor telemetry, May to July 2026', 14400.00, []],
        'E09' => ['travel', 'verified', '2026-06-18', 'Iligan Transport Cooperative', 'Van rental for the research team to bring June water samples to the Iligan laboratory', 12850.00, []],
        'E10' => ['rent', 'verified', '2026-07-22', 'Bubong Barangay Multi-Purpose Hall', 'Rental of a field room in Barangay Bubong for sample processing and equipment storage, July 2026', 38600.00, ['rejected_once' => 'The receipt is unreadable. Upload a clearer scan of the official receipt.']],
        'E11' => ['programmer', 'verified', '2026-08-14', 'Amir L. Pangandaman (Job Order)', 'Job order programmer services for the monitoring dashboard and SMS alert module, August 2026', 16500.00, []],
        'E12' => ['cloud', 'endorsed', '2026-10-30', 'Lanao Digital Solutions', 'Cloud server and SMS alert service for the monitoring stations, August to October 2026', 15600.00, []],
        'E13' => ['iot', 'endorsed', '2026-11-06', 'Mindanao Electronics Depot', 'Spare 12V batteries and solar charge controllers for 3 sensor stations', 23480.00, []],
        'E14' => ['training', 'returned', '2026-11-12', 'Dansalan Function Hall and Catering', 'Snacks and venue for the data validation meeting with barangay officials of Lumbac', 9750.00, ['return' => 'Attach the official receipt. The uploaded file is only a delivery receipt.']],
        'E15' => ['travel', 'submitted', '2026-11-20', 'Marawi Lakeside Boat Services', 'Boat rental and fuel for the November sampling run, Barangays Bubong, Lumbac and Pagalamatan', 21800.00, []],
        'E16' => ['operator', 'submitted', '2026-11-25', 'Sittie N. Macabando (Job Order)', 'Job order computer operator for encoding the October and November sampling results', 27350.00, []],
    ];

    /**
     * The purchase requests other than A (A is built from E02): key =>
     * [kind, final status, date, purpose, supplier, items, return reason].
     * Items: [quantity, unit, description, unit cost].
     */
    private const REQUESTS = [
        'B' => ['iot', 'submitted', '2026-11-27', 'Replacement sensor cables and waterproof connectors for monitoring stations 4 to 6', 'Mindanao Electronics Depot', [
            [6, 'set', 'Shielded sensor cable, 10 m', 2850.00],
            [12, 'pc', 'IP68 waterproof cable connector', 450.00],
        ], null],
        'C' => ['laptop', 'returned', '2026-11-18', 'Laptop for field data encoding and sensor calibration', 'Iligan Computer Center', [
            [1, 'unit', 'Laptop for field data encoding and sensor calibration', 68500.00],
        ], 'Attach a second quotation for comparison before resubmitting.'],
    ];

    private bool $dryRun = false;

    private Project $project;

    /** @var array{leader: User, assistant: User, finance: User, researchers: Collection} */
    private array $people;

    private string $earliest;
    private string $latest;

    public function run(): void
    {
        // Explicit audit entries only (the observers stay quiet).
        AuditLogger::muted(fn () => $this->seed());
    }

    private function seed(): void
    {
        $flag = getenv('DEMO_SAMPLE_DRY_RUN');
        $this->dryRun = filter_var($flag !== false ? $flag : env('DEMO_SAMPLE_DRY_RUN', false), FILTER_VALIDATE_BOOLEAN);
        $this->say('info', $this->dryRun ? 'DRY RUN: nothing will be written.' : 'Adding sample data to ' . self::PROJECT_CODE . '.');

        $project = Project::where('code', self::PROJECT_CODE)->first();
        if (! $project) {
            $this->stop('Project ' . self::PROJECT_CODE . ' not found; nothing was added.');

            return;
        }
        $this->project = $project;

        if ($this->alreadySeeded()) {
            $this->say('info', 'Sample data (' . self::PREFIX . '*) is already on ' . self::PROJECT_CODE . '; nothing to do.');

            return;
        }
        if (($project->lib_status ?: Project::LIB_APPROVED) !== Project::LIB_APPROVED) {
            $this->stop('The Line-Item Budget of ' . self::PROJECT_CODE . ' is not approved; expenses and payroll cannot be recorded yet.');

            return;
        }
        if (in_array($project->lifecycleStatus(), Project::NO_SPENDING_STATUSES, true)) {
            $this->stop(self::PROJECT_CODE . ' is ' . strtolower(Project::statusLabel($project->lifecycleStatus())) . '; no spending can be recorded.');

            return;
        }

        $people = $this->people();
        if (! $people) {
            return;
        }
        $this->people = $people;

        $release = $this->planRelease();
        if ($release === null) {
            return;
        }
        if (! $this->planWindow($release)) {
            return;
        }

        $payroll = $this->planPayroll();
        $plan = $this->planSpending($release['released'], $payroll);
        if ($plan === null) {
            return;
        }

        $this->printPlan($release, $payroll, $plan);

        if ($this->dryRun) {
            $this->say('info', 'DRY RUN finished: nothing was written.');

            return;
        }

        DB::transaction(function () use ($release, $payroll, $plan) {
            if ($release['tranche']) {
                $this->writeRelease($release['tranche'], $release['program_leader']);
            }
            $requests = $this->writePurchaseRequests($plan['requests']);
            foreach ($plan['expenses'] as $expense) {
                $this->writeExpense($expense, $requests);
            }
            foreach ($payroll['batches'] as $batch) {
                $this->writePayroll($batch);
            }
            $this->requireWithinLimits(array_merge(
                array_column($plan['expenses'], 'line_id'),
                array_keys($payroll['by_line'])
            ));
        });

        $this->printSummary();
    }

    // ---------------------------------------------------------------- checks and planning

    private function alreadySeeded(): bool
    {
        return Expense::withTrashed()->where('project_id', $this->project->id)->where('reference_no', 'like', self::PREFIX . '%')->exists()
            || PurchaseRequest::withTrashed()->where('project_id', $this->project->id)->where('pr_no', 'like', self::PREFIX . '%')->exists();
    }

    /** One active person per role on the project, three different people. */
    private function people(): ?array
    {
        $members = ProjectUser::query()
            ->where('project_id', $this->project->id)
            ->with(['role', 'user'])
            ->orderBy('id')
            ->get()
            ->filter(fn (ProjectUser $row) => $row->user && $row->user->is_active && $row->role);

        $first = fn (string $slug) => $members->first(fn (ProjectUser $row) => $row->role->slug === $slug)?->user;
        $people = [
            'leader' => $first('project-leader'),
            'assistant' => $first('research-assistant'),
            'finance' => $first('finance-admin'),
        ];

        $labels = ['leader' => 'Project Leader', 'assistant' => 'Research Assistant', 'finance' => 'Finance/Admin Staff'];
        foreach ($people as $key => $user) {
            if (! $user) {
                $this->stop(self::PROJECT_CODE . ' has no active ' . $labels[$key] . '; nothing was added.');

                return null;
            }
        }
        $ids = array_map(fn (User $user) => (int) $user->id, $people);
        if (count(array_unique($ids)) !== 3) {
            $this->stop('The Project Leader, Research Assistant and Finance/Admin of ' . self::PROJECT_CODE . ' must be three different people (maker-checker); nothing was added.');

            return null;
        }

        $people['researchers'] = $members->filter(fn (ProjectUser $row) => $row->role->slug === 'researcher')->pluck('user')->unique('id')->values();

        return $people;
    }

    /**
     * Released funds after this run. When nothing has been released yet, the
     * next scheduled release is released on Feb 10, 2026 (approved by a
     * Program Leader, requested by the Project Leader).
     *
     * @return array{tranche: ?ProjectTranche, program_leader: ?User, released: float, first_release: string}|null
     */
    private function planRelease(): ?array
    {
        $released = ProjectFinancialService::releasedTotal($this->project);
        if ($released > 0) {
            $first = ProjectTranche::query()->where('project_id', $this->project->id)->where('status', 'released')->min('released_at');

            return ['tranche' => null, 'program_leader' => null, 'released' => $released, 'first_release' => $first ? Carbon::parse($first)->toDateString() : self::RELEASE_DAY];
        }

        $tranche = ProjectTranche::nextToRelease($this->project->id);
        if (! $tranche || (float) $tranche->amount <= 0) {
            $this->stop(self::PROJECT_CODE . ' has no scheduled release to release; add the release plan first. Nothing was added.');

            return null;
        }
        $pending = ApprovalRequest::query()->where('project_tranche_id', $tranche->id)->where('type', 'disbursement')->where('status', 'pending')->exists();
        if ($pending) {
            $this->stop($tranche->releaseLabel() . ' of ' . self::PROJECT_CODE . ' has a pending fund release request; decide it in the app first. Nothing was added.');

            return null;
        }
        $programLeader = User::query()->where('is_active', true)
            ->whereHas('primaryRole', fn ($q) => $q->where('slug', 'program-leader'))
            ->where('id', '!=', $this->people['leader']->id)
            ->orderBy('id')->first();
        if (! $programLeader) {
            $this->stop('No active Program Leader to approve ' . $tranche->releaseLabel() . '; nothing was added.');

            return null;
        }

        return ['tranche' => $tranche, 'program_leader' => $programLeader, 'released' => round((float) $tranche->amount, 2), 'first_release' => self::RELEASE_DAY];
    }

    /** Dates stay within Feb 1 to Dec 5, 2026, the project period and after the first release. */
    private function planWindow(array $release): bool
    {
        $start = $this->project->start_date?->toDateString();
        $end = $this->project->currentEndDate()?->toDateString();
        $this->earliest = max(array_filter([self::FIRST_DAY, $start, $release['first_release']]));
        $this->latest = min(array_filter([self::LAST_DAY, $end]));

        if ($this->earliest > $this->latest) {
            $this->stop(sprintf('No usable dates: the window is %s to %s. Nothing was added.', $this->earliest, $this->latest));

            return false;
        }

        return true;
    }

    /**
     * Monthly payroll batches for the project's personnel (Special Orders),
     * computed by PayrollService::payees() (PayrollCalculator): February to
     * October verified, November submitted (waiting for the Project Leader).
     * Skipped, with a warning, when the people or balances do not allow it.
     *
     * @return array{batches: array<int, array>, total: float, by_line: array<int, float>}
     */
    private function planPayroll(): array
    {
        $none = ['batches' => [], 'total' => 0.0, 'by_line' => []];
        $service = app(PayrollService::class);
        $fallbackLine = LibCategory::query()->where('project_id', $this->project->id)->where('category_type', 'PS')
            ->whereIn('id', ProjectFinancialService::honorariaLineIds($this->project->id))->orderBy('id')->first()
            ?? LibCategory::query()->where('project_id', $this->project->id)->where('category_type', 'PS')->orderBy('id')->first();

        $batches = [];
        for ($month = 2; $month <= 11; $month++) {
            $from = Carbon::create(2026, $month, 1)->startOfDay();
            if ($from->toDateString() > $this->latest) {
                break;
            }
            if ($service->batchFor($this->project, 2026, $month)) {
                $this->say('warn', 'Payroll for ' . $from->format('F Y') . ' already exists; that month is skipped.');
                continue;
            }
            $payees = $service->payees($this->project, $from, $from->copy());
            if ($payees->isEmpty()) {
                continue;
            }

            $rows = $payees->map(function (array $payee) use ($fallbackLine) {
                $lineId = $payee['record']->lib_category_id ?: $fallbackLine?->id;

                return $lineId ? ['user_id' => (int) $payee['user_id'], 'name' => $payee['name'], 'line_id' => (int) $lineId, 'result' => $payee['result'], 'record' => $payee['record']] : null;
            })->filter()->values()->all();
            if ($rows === []) {
                continue;
            }

            $batches[] = ['year' => 2026, 'month' => $month, 'status' => $month <= 10 ? 'verified' : 'submitted', 'rows' => $rows];
        }

        if ($batches === []) {
            $this->say('warn', 'No personnel with an effective Special Order and honorarium in February to November 2026; no payroll is added.');

            return $none;
        }

        // Maker-checker: the Project Leader approves and Finance/Admin verifies,
        // so neither may be paid in a batch.
        $paid = collect($batches)->flatMap(fn ($b) => array_column($b['rows'], 'user_id'))->unique()->all();
        foreach (['leader' => 'Project Leader', 'finance' => 'Finance/Admin'] as $key => $label) {
            if (in_array((int) $this->people[$key]->id, $paid, true)) {
                $this->say('warn', "The {$label} is paid in the payroll, so another person must approve or verify it; no payroll is added.");

                return $none;
            }
        }

        $byLine = [];
        foreach ($batches as $batch) {
            foreach ($batch['rows'] as $row) {
                $byLine[$row['line_id']] = round(($byLine[$row['line_id']] ?? 0) + (float) $row['result']['gross'], 2);
            }
        }
        $balances = collect(app(ProjectFinancialService::class)->balancing($this->project)['line_items'])->keyBy('id');
        foreach ($byLine as $lineId => $amount) {
            $available = (float) ($balances[$lineId]['sources'][ProjectFinancialService::PAYROLL_SOURCE]['available'] ?? 0);
            if ($amount > $available + 0.004) {
                $this->say('warn', sprintf('Payroll would charge ₱%s to %s, more than the ₱%s available; no payroll is added.', number_format($amount, 2), $balances[$lineId]['name'] ?? 'its line item', number_format($available, 2)));

                return $none;
            }
        }

        return ['batches' => $batches, 'total' => round(array_sum($byLine), 2), 'by_line' => $byLine];
    }

    /**
     * Expenses and purchase requests, each on a MOOE line item of the LIB
     * (never an honoraria line), scaled down when needed so that every line
     * item and the released total still cover them.
     */
    private function planSpending(float $released, array $payroll): ?array
    {
        $financials = app(ProjectFinancialService::class);
        $honoraria = ProjectFinancialService::honorariaLineIds($this->project->id);
        $lines = collect($financials->balancing($this->project)['line_items'])
            ->filter(fn (array $row) => $row['type'] === 'MOOE' && ! in_array((int) $row['id'], $honoraria, true))
            ->filter(fn (array $row) => $row['sources'][LibCategory::SOURCE_FUNDER]['allocated'] > 0)
            ->values();
        if ($lines->isEmpty()) {
            $this->stop(self::PROJECT_CODE . ' has no MOOE line item with a funder amount; nothing was added.');

            return null;
        }
        $room = $lines->mapWithKeys(fn (array $row) => [(int) $row['id'] => max(0.0, (float) $row['sources'][LibCategory::SOURCE_FUNDER]['available'])])->all();
        $names = $lines->mapWithKeys(fn (array $row) => [(int) $row['id'] => $row['name']])->all();
        $texts = $lines->mapWithKeys(fn (array $row) => [(int) $row['id'] => strtolower($row['name'] . ' ' . $row['group'] . ' ' . $row['subgroup'])])->all();

        // Funder money left in the release (1% kept free), after the payroll.
        $releaseRoom = round(($released - $financials->funderCommitted($this->project)) * 0.99 - $payroll['total'], 2);
        $counted = array_sum(array_map(fn ($e) => in_array($e[1], ['verified', 'endorsed', 'submitted'], true) ? $e[5] : 0, self::EXPENSES));
        if ($releaseRoom < 10000) {
            $this->stop(sprintf('Only ₱%s of the released funds is left for sample expenses; nothing was added.', number_format(max(0, $releaseRoom), 2)));

            return null;
        }
        $scale = min(1.0, $releaseRoom / $counted);
        if ($scale < 1) {
            $this->say('warn', sprintf('The released funds cover only %.0f%% of the planned expenses; amounts are scaled down.', $scale * 100));
        }

        $roomBefore = $room;
        $scaled = fn (float $amount) => $scale < 1 ? floor($amount * $scale / 10) * 10 : $amount;

        // Each line item's own room: when the expenses of its kind need more
        // than it has, they are all scaled down by the same share.
        $demand = [];
        foreach (self::EXPENSES as [$kind, , , , , $amount]) {
            $lineId = $this->matchingLines($kind, $texts, $room)[0] ?? null;
            if ($lineId !== null) {
                $demand[$lineId] = ($demand[$lineId] ?? 0) + $scaled($amount);
            }
        }
        $lineScale = [];
        foreach ($demand as $lineId => $needed) {
            $lineScale[$lineId] = $needed > 0 ? min(1.0, $room[$lineId] / $needed) : 1.0;
            if ($lineScale[$lineId] < 1) {
                $this->say('warn', sprintf('%s has room for only %.0f%% of its planned expenses; they are scaled down.', $names[$lineId], $lineScale[$lineId] * 100));
            }
        }

        // Biggest amounts first: they are placed before the smaller ones.
        $keys = array_keys(self::EXPENSES);
        usort($keys, fn ($a, $b) => self::EXPENSES[$b][5] <=> self::EXPENSES[$a][5]);
        $expenses = [];
        $number = array_flip(array_keys(self::EXPENSES));
        foreach ($keys as $key) {
            [$kind, $status, $date, $payee, $description, $amount, $history] = self::EXPENSES[$key];
            $amount = $scaled($amount);
            $first = $this->matchingLines($kind, $texts, $room)[0] ?? null;
            if ($first !== null && $lineScale[$first] < 1) {
                $amount = floor($amount * $lineScale[$first] / 10) * 10;
            }
            [$lineId, $amount] = $this->pickLine($kind, $amount, $room, $texts);
            if ($lineId === null) {
                $this->say('warn', "No \"{$kind}\" line item has room for \"{$description}\"; it is left out.");
                continue;
            }
            $room[$lineId] = round($room[$lineId] - $amount, 2);
            $expenses[$key] = [
                'key' => $key,
                'kind' => $kind,
                'status' => $status,
                'date' => $this->clampDate($date),
                'payee' => $payee,
                'description' => $description,
                'amount' => round($amount, 2),
                'history' => $history,
                'line_id' => $lineId,
                'line' => $names[$lineId],
                'reference_no' => sprintf('%sOR-2026-%03d', self::PREFIX, $number[$key] + 1),
            ];
        }
        ksort($expenses);

        // Request A is paid by expense E02 (its one item costs the expense amount).
        $requests = [];
        if (isset($expenses['E02'])) {
            $e02 = $expenses['E02'];
            // Rounded down, so the items never cost more than the line item room taken.
            $unit = floor($e02['amount'] / 4 * 100) / 100;
            $expenses['E02']['amount'] = PurchaseRequestService::cost(4, $unit);
            $requestDate = $this->workday($this->clampDate('2026-02-11'), 0);
            // Bought after the request was approved and numbered.
            $expenses['E02']['date'] = max($e02['date'], $this->workday($requestDate, 3));
            $requests['A'] = [
                'key' => 'A', 'status' => 'fulfilled', 'date' => $requestDate,
                'description' => 'Purchase of multiparameter water quality sensor probes for the coastal monitoring stations',
                'supplier' => 'Iligan Scientific Instruments Center',
                'items' => [['line_id' => $e02['line_id'], 'quantity' => 4, 'unit' => 'unit', 'description' => 'Multiparameter sensor probe (pH, DO, turbidity)', 'unit_cost' => $unit]],
                'pr_no' => self::PREFIX . 'PR-2026-001',
            ];
        }
        // The other requests come after the expenses: one that no longer fits
        // its line item is left out (never lowered, and never at the cost of
        // the expenses).
        foreach (self::REQUESTS as $key => [$kind, $status, $date, $description, $supplier, $items, $returnReason]) {
            $total = array_sum(array_map(fn ($i) => PurchaseRequestService::cost($i[0], $scale < 1 ? floor($i[3] * $scale) : $i[3]), $items));
            [$lineId] = $this->pickLine($kind, $total, $room, $texts, false);
            if ($lineId === null) {
                $this->say('warn', "No \"{$kind}\" line item has room for \"{$description}\"; it is left out.");
                continue;
            }
            if ($status === 'submitted') {
                // Held once the Project Leader approves it: keep room for it.
                $room[$lineId] = round($room[$lineId] - $total, 2);
            }
            $requests[$key] = [
                'key' => $key, 'status' => $status, 'date' => $this->workday($this->clampDate($date), 0),
                'description' => $description, 'supplier' => $supplier,
                'items' => array_map(fn ($i) => ['line_id' => $lineId, 'quantity' => $i[0], 'unit' => $i[1], 'description' => $i[2], 'unit_cost' => $scale < 1 ? floor($i[3] * $scale) : $i[3]], $items),
                'pr_no' => null,
                'return_reason' => $returnReason,
            ];
        }

        return ['expenses' => array_values($expenses), 'requests' => $requests, 'names' => $names, 'room_before' => $roomBefore, 'room_after' => $room];
    }

    /**
     * The line items of a kind: those whose name, group or subgroup contains
     * one of its words, in the order of the words, then most room first.
     *
     * @return array<int, int>
     */
    private function matchingLines(string $kind, array $texts, array $room): array
    {
        $ids = [];
        foreach (self::KINDS[$kind] ?? [] as $word) {
            $matches = array_filter($room, fn ($free, $id) => ! in_array($id, $ids, true) && str_contains($texts[$id], $word), ARRAY_FILTER_USE_BOTH);
            arsort($matches);
            $ids = array_merge($ids, array_keys($matches));
        }

        return $ids;
    }

    /**
     * The line item of the record's kind, never another one: the first
     * matching line item with room for the full amount; otherwise (when
     * $mayLower) the amount is lowered to 90% of the room of the matching
     * line item with the most room, rounded down to 10, at least ₱1,000.
     * [null, 0] when no line item of the kind exists or has room.
     *
     * @return array{0: ?int, 1: float}
     */
    private function pickLine(string $kind, float $amount, array $room, array $texts, bool $mayLower = true): array
    {
        $matching = $this->matchingLines($kind, $texts, $room);
        if ($matching === [] || $amount < self::MIN_LOWERED) {
            return [null, 0.0];
        }
        foreach ($matching as $id) {
            if ($room[$id] >= $amount) {
                return [$id, $amount];
            }
        }
        if (! $mayLower) {
            return [null, 0.0];
        }
        $id = collect($matching)->sortByDesc(fn ($id) => $room[$id])->first();
        $lower = floor($room[$id] * 0.9 / 10) * 10;

        return $lower >= self::MIN_LOWERED ? [$id, $lower] : [null, 0.0];
    }

    private function clampDate(string $date): string
    {
        return max($this->earliest, min($this->latest, $date));
    }

    // ---------------------------------------------------------------- writing

    /** The release the way an approved fund release request does it. */
    private function writeRelease(ProjectTranche $tranche, User $programLeader): void
    {
        $leader = $this->people['leader'];
        $requested = $this->at('2026-02-05', '10:00');
        $approved = $this->at(self::RELEASE_DAY, '09:30');

        $approval = $this->insert(new ApprovalRequest(), [
            'project_id' => $this->project->id,
            'project_tranche_id' => $tranche->id,
            'type' => 'disbursement',
            'title' => 'Fund release: ' . $tranche->releaseLabel(),
            'amount' => $tranche->amount,
            'justification' => 'Mobilization: sampling materials, sensor stations and the first sampling runs in the coastal barangays.',
            'requested_by' => $leader->id,
            'status' => 'pending',
        ], $requested);
        $this->audit('requested', $approval, [], $approval->only([
            'project_id', 'type', 'title', 'amount', 'payload', 'project_tranche_id', 'justification', 'status',
        ]), $leader, $requested);

        $old = $approval->toArray();
        $approval->forceFill(['status' => 'approved', 'reviewed_by' => $programLeader->id, 'reviewed_at' => $approved, 'review_notes' => null, 'updated_at' => $approved])->save();
        $tranche->timestamps = false;
        $tranche->forceFill(['status' => 'released', 'released_at' => self::RELEASE_DAY])->save();
        $this->audit('approved', $approval, $old, $approval->fresh()->toArray(), $programLeader, $approved);
    }

    /** @return array<string, PurchaseRequest> */
    private function writePurchaseRequests(array $plans): array
    {
        $ra = $this->people['assistant'];
        $pl = $this->people['leader'];
        $fin = $this->people['finance'];
        $made = [];

        foreach ($plans as $key => $plan) {
            $date = $plan['date'];
            $created = $this->at($date, '09:10');
            $items = array_map(fn ($item) => $item + ['cost' => PurchaseRequestService::cost($item['quantity'], $item['unit_cost'])], $plan['items']);

            $request = $this->insert(new PurchaseRequest(), [
                'project_id' => $this->project->id,
                'lib_category_id' => $items[0]['line_id'],
                'funding_source' => LibCategory::SOURCE_FUNDER,
                'requested_by' => $ra->id,
                'description' => $plan['description'],
                'supplier' => $plan['supplier'],
                'quantity' => max(1, array_sum(array_column($items, 'quantity'))),
                'estimated_amount' => round(array_sum(array_column($items, 'cost')), 2),
                'workflow_status' => 'draft',
            ], $created);
            foreach ($items as $index => $item) {
                $this->insert(new PurchaseRequestItem(), [
                    'purchase_request_id' => $request->id,
                    'lib_category_id' => $item['line_id'],
                    'funding_source' => LibCategory::SOURCE_FUNDER,
                    'quantity' => $item['quantity'],
                    'unit' => $item['unit'],
                    'description' => $item['description'],
                    'unit_cost' => $item['unit_cost'],
                    'estimated_cost' => $item['cost'],
                    'sort_order' => $index,
                ], $created);
            }
            $this->audit('created', $request, [], $this->requestSnapshot($request->fresh()), $ra, $created);
            $this->attach($request, 'purchase-requests', 'quotation', 'quotation-' . Str::slug($plan['supplier']) . '.pdf', [
                'QUOTATION - SAMPLE DATA (not an official document)',
                $plan['supplier'],
                'For: ' . $plan['description'],
                'Total: PHP ' . number_format((float) $request->estimated_amount, 2),
            ], $ra, $this->at($date, '09:15'));

            $this->step($request, ['submitted_at' => $this->at($date, '09:30'), 'return_reason' => null, 'pl_reviewed_by' => null, 'pl_reviewed_at' => null], 'submitted', $ra, 'submitted', $this->at($date, '09:30'));

            if ($plan['status'] === 'returned') {
                $at = $this->at($this->workday($date, 2), '15:20');
                $reason = $plan['return_reason'];
                $this->step($request, ['return_reason' => $reason, 'pl_reviewed_by' => $pl->id, 'pl_reviewed_at' => $at], 'returned', $pl, 'returned', $at, $reason);
            } elseif ($plan['status'] === 'fulfilled') {
                $at = $this->at($this->workday($date, 1), '14:05');
                $this->step($request, ['pl_reviewed_by' => $pl->id, 'pl_reviewed_at' => $at], PurchaseRequest::OPEN_APPROVED, $pl, 'endorsed', $at);

                $numbered = $this->at($this->workday($date, 2), '10:15');
                $request->forceFill(['pr_no' => $plan['pr_no'], 'pr_date' => $this->workday($date, 2), 'updated_at' => $numbered])->save();
                $this->audit('updated', $request, ['pr_no' => null, 'pr_date' => null], ['pr_no' => $plan['pr_no'], 'pr_date' => $this->workday($date, 2)], $fin, $numbered);
            }

            $made[$key] = $request->fresh();
        }

        return $made;
    }

    /** One expense through its workflow, with the same audit entries as the real steps. */
    private function writeExpense(array $plan, array $requests): void
    {
        $ra = $this->people['assistant'];
        $pl = $this->people['leader'];
        $fin = $this->people['finance'];
        $date = $plan['date'];
        $request = ($plan['history']['pr'] ?? null) ? ($requests[$plan['history']['pr']] ?? null) : null;

        $recorded = $this->at($this->workday($date, 1), '09:20');
        $expense = $this->insert(new Expense(), [
            'project_id' => $this->project->id,
            'lib_category_id' => $plan['line_id'],
            'funding_source' => LibCategory::SOURCE_FUNDER,
            'purchase_request_id' => $request?->id,
            'recorded_by' => $ra->id,
            'reference_no' => $plan['reference_no'],
            'payee' => $plan['payee'],
            'description' => $plan['description'],
            'amount' => $plan['amount'],
            'expense_date' => $date,
            'workflow_status' => 'draft',
            'status' => Expense::STATUS_FOR_WORKFLOW['draft'],
        ], $recorded);
        $this->audit('created', $expense, [], $expense->fresh()->only([
            'project_id', 'lib_category_id', 'funding_source', 'purchase_request_id', 'reference_no', 'payee', 'description', 'amount', 'expense_date', 'workflow_status',
        ]), $ra, $recorded);
        if ($request) {
            $this->fulfil($request, $expense, $ra, $recorded);
        }
        $this->receipt($expense, $plan, $this->at($this->workday($date, 1), '09:25'));

        $day = 1;
        $submit = function () use ($expense, $ra, $date, &$day) {
            $at = $this->at($this->workday($date, $day), '09:40');
            $this->step($expense, ['submitted_at' => $at, 'return_reason' => null, 'pl_reviewed_by' => null, 'pl_reviewed_at' => null], 'submitted', $ra, 'submitted', $at, null, Expense::STATUS_FOR_WORKFLOW);
        };
        $endorse = function () use ($expense, $pl, $date, &$day) {
            $day++;
            $at = $this->at($this->workday($date, $day), '14:10');
            $this->step($expense, ['pl_reviewed_by' => $pl->id, 'pl_reviewed_at' => $at], 'endorsed', $pl, 'endorsed', $at, null, Expense::STATUS_FOR_WORKFLOW);
        };

        $submit();
        if ($plan['status'] === 'submitted') {
            return;
        }
        if ($plan['status'] === 'returned') {
            $at = $this->at($this->workday($date, ++$day), '15:30');
            $reason = $plan['history']['return'];
            $this->step($expense, ['return_reason' => $reason, 'pl_reviewed_by' => $pl->id, 'pl_reviewed_at' => $at], 'returned', $pl, 'returned', $at, $reason, Expense::STATUS_FOR_WORKFLOW);

            return;
        }

        if ($reason = $plan['history']['returned_once'] ?? null) {
            $at = $this->at($this->workday($date, ++$day), '15:30');
            $this->step($expense, ['return_reason' => $reason, 'pl_reviewed_by' => $pl->id, 'pl_reviewed_at' => $at], 'returned', $pl, 'returned', $at, $reason, Expense::STATUS_FOR_WORKFLOW);
            $day++;
            // What the return asked for (E06: the laptop's delivery receipt and warranty card).
            $attached = $plan['history']['attached'] ?? ['Delivery receipt'];
            $title = array_shift($attached);
            $details = $attached;
            $this->attach($expense, 'expenses', 'other', Str::slug($title) . '-' . Str::lower($plan['reference_no']) . '.pdf', array_merge([
                Str::upper($title) . ' - SAMPLE DATA (not an official document)',
                $plan['payee'],
                $plan['description'],
            ], $details), $ra, $this->at($this->workday($date, $day), '09:30'));
            $submit();
        }
        $endorse();
        if ($plan['status'] === 'endorsed') {
            return;
        }

        if ($reason = $plan['history']['rejected_once'] ?? null) {
            $at = $this->at($this->workday($date, ++$day), '10:45');
            $this->step($expense, ['return_reason' => $reason, 'remarks' => $reason, 'verified_by' => $fin->id, 'verified_at' => $at], 'returned', $fin, 'rejected', $at, $reason, Expense::STATUS_FOR_WORKFLOW);
            $day++;
            $this->receipt($expense, $plan, $this->at($this->workday($date, $day), '09:30'), 'clear-scan-');
            $submit();
            $endorse();
        }

        $at = $this->at($this->workday($date, $day + 2), '10:30');
        $this->step($expense, ['verified_by' => $fin->id, 'verified_at' => $at, 'remarks' => 'Verified by ' . $fin->name . '.'], 'verified', $fin, 'verified', $at, null, Expense::STATUS_FOR_WORKFLOW);
    }

    /** PurchaseRequestService::fulfil(): the expense pays every item, so the request is fulfilled. */
    private function fulfil(PurchaseRequest $request, Expense $expense, User $actor, Carbon $at): void
    {
        $items = $request->items()->get();
        PurchaseRequestItem::query()->whereKey($items->modelKeys())->update(['expense_id' => $expense->id, 'updated_at' => $at]);
        $old = $request->only(['workflow_status', 'fulfilled_at', 'fulfilled_by']);
        $request->forceFill(['workflow_status' => 'fulfilled', 'fulfilled_at' => $at, 'fulfilled_by' => $actor->id, 'updated_at' => $at])->save();
        $this->audit('fulfilled', $request, $old + ['expense_id' => null], $request->fresh()->only(array_keys($old)) + [
            'expense_id' => $expense->id,
            'items' => $items->pluck('description')->implode('; '),
        ], $actor, $at);
    }

    /** One month of payroll: rows computed by PayrollCalculator, then submit / approve / verify. */
    private function writePayroll(array $plan): void
    {
        $ra = $this->people['assistant'];
        $pl = $this->people['leader'];
        $fin = $this->people['finance'];
        $period = Carbon::create($plan['year'], $plan['month'], 1);
        $prepareDay = $this->workday($period->copy()->addMonthNoOverflow()->toDateString(), 0);
        $prepared = $this->at($prepareDay, '09:00');

        $batch = $this->insert(new PayrollBatch(), [
            'project_id' => $this->project->id,
            'pay_year' => $plan['year'],
            'pay_month' => $plan['month'],
            'period_end_year' => null,
            'period_end_month' => null,
            'prepared_by' => $ra->id,
            'workflow_status' => 'draft',
        ], $prepared);

        foreach ($plan['rows'] as $row) {
            $result = $row['result'];
            $payroll = $this->insert(new Payroll(), [
                'project_id' => $this->project->id,
                'payroll_batch_id' => $batch->id,
                'lib_category_id' => $row['line_id'],
                'personnel_id' => $row['user_id'],
                'computed_by' => $ra->id,
                'pay_month' => $plan['month'],
                'pay_year' => $plan['year'],
                'basic_rate' => $result['basic'],
                'months' => $result['months'],
                'computation' => $result['segments'],
                'allowance' => 0,
                'gross_pay' => $result['gross'],
                'total_deductions' => 0,
                'net_pay' => $result['net'],
                'workflow_status' => 'draft',
                'status' => Payroll::STATUS_FOR_WORKFLOW['draft'],
            ], $prepared);
            $this->audit('created', $payroll, [], [
                'project_id' => $payroll->project_id,
                'personnel_id' => $payroll->personnel_id,
                'pay_month' => $payroll->pay_month,
                'pay_year' => $payroll->pay_year,
                'lib_category_id' => $payroll->lib_category_id,
                'basic_rate' => (float) $payroll->basic_rate,
                'months' => $payroll->monthsPaid(),
                'allowance' => (float) $payroll->allowance,
                'gross_pay' => (float) $payroll->gross_pay,
                'total_deductions' => (float) $payroll->total_deductions,
                'net_pay' => (float) $payroll->net_pay,
            ], $ra, $prepared);
        }

        $label = $batch->monthLabel();
        $this->attach($batch, 'payroll-batches', 'payroll_file', 'payroll-' . $batch->monthKey() . '.pdf', array_merge(
            ['PAYROLL - SAMPLE DATA (not an official document)', 'Period: ' . $label],
            array_map(fn ($row) => sprintf('%s, %s: PHP %s', $row['name'], $row['record']->special_order_no ?: 'Special Order', number_format((float) $row['result']['gross'], 2)), $plan['rows'])
        ), $ra, $this->at($prepareDay, '09:20'));

        $submitted = $this->at($this->workday($prepareDay, $plan['status'] === 'submitted' ? 1 : 0), '10:00');
        $this->moveBatch($batch, ['submitted_at' => $submitted, 'submitted_by' => $ra->id, 'return_reason' => null, 'pl_reviewed_by' => null, 'pl_reviewed_at' => null, 'approval_request_id' => null], 'submitted', $ra, 'submitted', $submitted);
        if ($plan['status'] === 'submitted') {
            return;
        }

        $approved = $this->at($this->workday($prepareDay, 1), '14:00');
        $this->moveBatch($batch, ['pl_reviewed_by' => $pl->id, 'pl_reviewed_at' => $approved], 'endorsed', $pl, 'endorsed', $approved);
        $verified = $this->at($this->workday($prepareDay, 3), '10:00');
        $this->moveBatch($batch, ['verified_by' => $fin->id, 'verified_at' => $verified], 'verified', $fin, 'verified', $verified);
    }

    /** PayrollService::move(): the batch moves with one audit entry; its rows follow. */
    private function moveBatch(PayrollBatch $batch, array $extra, string $to, User $actor, string $action, Carbon $at): void
    {
        $this->step($batch, $extra, $to, $actor, $action, $at);
        $batch->refresh();
        Payroll::query()->where('payroll_batch_id', $batch->id)->update([
            'workflow_status' => $to,
            'status' => Payroll::STATUS_FOR_WORKFLOW[$to],
            'submitted_at' => $batch->submitted_at,
            'pl_reviewed_by' => $batch->pl_reviewed_by,
            'pl_reviewed_at' => $batch->pl_reviewed_at,
            'verified_by' => $batch->verified_by,
            'verified_at' => $batch->verified_at,
            'return_reason' => $batch->return_reason,
            'updated_at' => $at,
        ]);
    }

    /**
     * RunsWorkflow::moveRecord(): change the stage (and the legacy status
     * when $sync is given) with one audit entry of the changed fields.
     */
    private function step(Model $model, array $extra, string $to, User $actor, string $action, Carbon $at, ?string $reason = null, ?array $sync = null): void
    {
        $changes = array_merge($extra, ['workflow_status' => $to]);
        if ($sync !== null) {
            $changes['status'] = $sync[$to];
        }
        $old = $model->only(array_keys($changes));
        $model->forceFill($changes + ['updated_at' => $at])->save();
        $new = $model->fresh()->only(array_keys($old));
        $this->audit($action, $model, $old, $new, $actor, $at, $reason);
    }

    /** A receipt on the expense (a small PDF marked as sample data). */
    private function receipt(Expense $expense, array $plan, Carbon $at, string $prefix = ''): void
    {
        $this->attach($expense, 'expenses', Document::TYPE_RECEIPT, $prefix . 'receipt-' . Str::lower($plan['reference_no']) . '.pdf', [
            'OFFICIAL RECEIPT - SAMPLE DATA (not an official receipt)',
            'OR No. ' . $plan['reference_no'] . '   Date: ' . $plan['date'],
            'Payee: ' . $plan['payee'],
            $plan['description'],
            'Amount: PHP ' . number_format((float) $plan['amount'], 2),
        ], $this->people['assistant'], $at);
    }

    /** DocumentController::attach(): the row, its bytes (database disk) and one "created" entry. */
    private function attach(Model $record, string $folder, string $type, string $fileName, array $lines, User $uploader, Carbon $at): Document
    {
        $contents = $this->samplePdf($lines);
        $document = $this->insert(new Document(), [
            'documentable_type' => $record->getMorphClass(),
            'documentable_id' => $record->getKey(),
            'uploaded_by' => $uploader->id,
            'document_type' => $type,
            'file_name' => $fileName,
            'file_path' => 'documents/' . $folder . '/' . $record->getKey() . '/' . Str::uuid() . '.pdf',
            'disk' => DocumentStorage::DATABASE,
            'size' => strlen($contents),
            'mime' => 'application/pdf',
            'uploaded_at' => $at,
        ], $at);
        app(DocumentStorage::class)->put($document, $contents);

        $this->audit('created', $document, [], [
            'project_id' => $this->project->id,
            'record' => class_basename($record),
            'record_id' => $record->getKey(),
            'document_type' => $type,
            'file_name' => $fileName,
        ], $uploader, $at);

        return $document;
    }

    /** Save a new row with the given created_at / updated_at. */
    private function insert(Model $model, array $attributes, Carbon $at): Model
    {
        $model->forceFill($attributes);
        if ($model->usesTimestamps()) {
            $model->forceFill(['created_at' => $at, 'updated_at' => $at]);
        }
        $model->save();

        return $model;
    }

    private function audit(string $action, Model $model, array $old, array $new, ?User $actor, Carbon $at, ?string $reason = null): void
    {
        AuditTrail::create([
            'user_id' => $actor?->id,
            'action' => $action,
            'model_type' => class_basename($model),
            'model_id' => $model->getKey(),
            'project_id' => $this->project->id,
            'old_values' => $old ?: null,
            'new_values' => $new ?: null,
            'reason' => $reason,
            'ip_address' => null,
            'created_at' => $at,
        ]);
    }

    private function requestSnapshot(PurchaseRequest $request): array
    {
        return $request->only(['project_id', 'lib_category_id', 'funding_source', 'description', 'quantity', 'estimated_amount', 'supplier', 'workflow_status'])
            + ['items' => $request->lineItems()->map(fn (PurchaseRequestItem $item) => sprintf(
                '%d %s %s @ %s = %s',
                $item->quantity, $item->unit, $item->description,
                number_format((float) $item->unit_cost, 2), number_format((float) $item->estimated_cost, 2)
            ))->implode('; ')];
    }

    /**
     * After writing: no line item this run charged is over its allocation,
     * and funder spending is within the released total. Otherwise the
     * transaction rolls back.
     */
    private function requireWithinLimits(array $lineIds): void
    {
        $financials = app(ProjectFinancialService::class);
        $project = $this->project->fresh();
        $rows = collect($financials->balancing($project)['line_items'])->keyBy('id');
        foreach (array_unique(array_map('intval', $lineIds)) as $id) {
            foreach ($rows[$id]['sources'] ?? [] as $source => $row) {
                if ($row['available'] < -0.004) {
                    throw new RuntimeException("LiveSampleDataSeeder: {$rows[$id]['name']} ({$source}) would go over its allocation; nothing was written.");
                }
            }
        }
        $released = ProjectFinancialService::releasedTotal($project);
        if ($financials->funderCommitted($project) > $released + 0.004) {
            throw new RuntimeException('LiveSampleDataSeeder: funder spending would pass the released total; nothing was written.');
        }
    }

    // ---------------------------------------------------------------- dates

    /** A Philippine local time, stored in the application time zone. */
    private function at(string $date, string $time): Carbon
    {
        return Carbon::parse($date . ' ' . $time, self::TIMEZONE)->setTimezone(config('app.timezone'));
    }

    /** $days working days after $date (a weekend date moves to Monday first), never after Dec 5, 2026. */
    private function workday(string $date, int $days): string
    {
        $day = Carbon::parse($date);
        while ($day->isWeekend()) {
            $day->addDay();
        }
        for ($added = 0; $added < $days;) {
            $day->addDay();
            if (! $day->isWeekend()) {
                $added++;
            }
        }

        return min($day->toDateString(), self::LAST_DAY);
    }

    // ---------------------------------------------------------------- output

    private function printPlan(array $release, array $payroll, array $plan): void
    {
        $this->say('info', sprintf('People: Project Leader %s, Research Assistant %s, Finance/Admin %s, %d researcher(s).',
            $this->people['leader']->name, $this->people['assistant']->name, $this->people['finance']->name, $this->people['researchers']->count()));
        if ($release['tranche']) {
            $this->say('line', sprintf('Release: %s (₱%s) marked released on %s, approved by %s.',
                $release['tranche']->releaseLabel(), number_format((float) $release['tranche']->amount, 2), self::RELEASE_DAY, $release['program_leader']->name));
        } else {
            $this->say('line', sprintf('Release: ₱%s already released; no release is changed.', number_format($release['released'], 2)));
        }

        foreach ($plan['requests'] as $request) {
            $total = array_sum(array_map(fn ($i) => PurchaseRequestService::cost($i['quantity'], $i['unit_cost']), $request['items']));
            $this->say('line', sprintf('Purchase request [%s] %s ₱%s %s -> %s', $request['status'], $request['date'], number_format($total, 2), $request['description'], $plan['names'][$request['items'][0]['line_id']]));
        }
        foreach ($plan['expenses'] as $expense) {
            $this->say('line', sprintf('Expense [%s] %s %s ₱%s %s -> %s', $expense['status'], $expense['reference_no'], $expense['date'], number_format($expense['amount'], 2), $expense['payee'], $expense['line']));
        }
        foreach ($payroll['batches'] as $batch) {
            $gross = array_sum(array_map(fn ($row) => (float) $row['result']['gross'], $batch['rows']));
            $this->say('line', sprintf('Payroll [%s] %s ₱%s (%s)', $batch['status'], Carbon::create($batch['year'], $batch['month'], 1)->format('F Y'), number_format($gross, 2), implode(', ', array_column($batch['rows'], 'name'))));
        }

        $byStatus = collect($plan['expenses'])->groupBy('status')->map(fn ($rows) => sprintf('%d (₱%s)', $rows->count(), number_format($rows->sum('amount'), 2)));
        $this->say('info', 'Expenses by status: ' . $byStatus->map(fn ($v, $k) => "{$k} {$v}")->implode(', '));

        foreach ($plan['room_before'] as $lineId => $before) {
            $this->say('line', sprintf('Line item room: %s ₱%s → ₱%s after the plan', $plan['names'][$lineId], number_format($before, 2), number_format($plan['room_after'][$lineId], 2)));
        }
    }

    private function printSummary(): void
    {
        $project = $this->project->fresh();
        $expenses = Expense::query()->where('project_id', $project->id)->where('reference_no', 'like', self::PREFIX . '%')->get();
        foreach ($expenses->groupBy('workflow_status') as $status => $rows) {
            $this->say('line', sprintf('Expenses %s: %d, ₱%s', $status, $rows->count(), number_format((float) $rows->sum('amount'), 2)));
        }
        $financials = app(ProjectFinancialService::class)->financials($project);
        $this->say('info', sprintf(
            'Done. %s now shows spent ₱%s (expenses ₱%s + payroll ₱%s), remaining ₱%s of ₱%s, released ₱%s.',
            self::PROJECT_CODE,
            number_format($financials['spent'], 2),
            number_format($financials['spent_expenses'], 2),
            number_format($financials['spent_payroll'], 2),
            number_format($financials['remaining'], 2),
            number_format($financials['budget'], 2),
            number_format(ProjectFinancialService::releasedTotal($project), 2)
        ));
    }

    private function stop(string $message): void
    {
        $this->say('warn', $message);
        Log::warning('LiveSampleDataSeeder: ' . $message);
    }

    private function say(string $level, string $message): void
    {
        if ($this->command) {
            $this->command->{$level}($message);
        }
    }

    // ---------------------------------------------------------------- sample files

    /** A one-page PDF with the given lines (ASCII), marked as sample data. */
    private function samplePdf(array $lines): string
    {
        $text = "BT /F1 11 Tf 50 780 Td 16 TL\n";
        foreach (array_values($lines) as $index => $line) {
            $safe = str_replace(['\\', '(', ')'], ['\\\\', '\\(', '\\)'], Str::ascii((string) $line));
            $text .= ($index === 0 ? '' : "T*\n") . "({$safe}) Tj\n";
        }
        $text .= 'ET';

        $objects = [
            '<< /Type /Catalog /Pages 2 0 R >>',
            '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
            '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
            '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
            '<< /Length ' . strlen($text) . " >>\nstream\n{$text}\nendstream",
        ];
        $pdf = "%PDF-1.4\n";
        $offsets = [];
        foreach ($objects as $index => $body) {
            $offsets[] = strlen($pdf);
            $pdf .= ($index + 1) . " 0 obj\n{$body}\nendobj\n";
        }
        $xref = strlen($pdf);
        $pdf .= 'xref' . "\n0 " . (count($objects) + 1) . "\n0000000000 65535 f \n";
        foreach ($offsets as $offset) {
            $pdf .= sprintf("%010d 00000 n \n", $offset);
        }

        return $pdf . 'trailer' . "\n<< /Size " . (count($objects) + 1) . " /Root 1 0 R >>\nstartxref\n{$xref}\n%%EOF\n";
    }
}
