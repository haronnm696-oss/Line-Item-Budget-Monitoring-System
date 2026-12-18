<?php

namespace App\Services;

use App\Models\LibCategory;
use App\Models\Project;
use App\Support\ManilaClock;
use App\Support\Percent;
use Carbon\CarbonImmutable;
use Illuminate\Support\Collection;

/**
 * The Quarterly financial report of a project: per calendar quarter
 * (Q1 Jan–Mar, Q2 Apr–Jun, Q3 Jul–Sep, Q4 Oct–Dec) of one year, for PS,
 * MOOE, the total and every line item:
 *
 *   allocated      the approved Line-Item Budget
 *   spent_quarter  spent with a date inside the quarter
 *   cumulative     spent from January 1 to the end of the quarter
 *   remaining      allocated - everything spent up to the end of the quarter
 *                  (earlier years of a multi-year project included)
 *   used_percent   (allocated - remaining) / allocated
 *
 * "Spent" is ProjectFinancialService's: verified expenses of every source
 * (manual, purchase request check, payroll check) plus payroll verified
 * before routing (payrollEntries()), each counted once. Dates follow the
 * List of disbursements (DisbursementListService): the date issued, or the
 * expense date for older records; verified payroll rows use their
 * payrollEntries() date. So the four quarters of a year add up to the spent
 * of that year on every other page.
 */
class QuarterlyReportService
{
    public const TIMEZONE = ManilaClock::TIMEZONE;

    public const QUARTERS = [
        1 => ['label' => 'Q1', 'months' => 'Jan–Mar'],
        2 => ['label' => 'Q2', 'months' => 'Apr–Jun'],
        3 => ['label' => 'Q3', 'months' => 'Jul–Sep'],
        4 => ['label' => 'Q4', 'months' => 'Oct–Dec'],
    ];

    /** @return array<string, mixed> */
    public function build(Project $project, ?int $year = null, ?CarbonImmutable $today = null): array
    {
        $today ??= ManilaClock::now()->toImmutable();
        $entries = self::entries($project);
        $default = $this->defaultPeriod($project, $today);
        $year ??= $default['year'];
        $lineItems = $project->libCategories()->orderBy('category_type', 'desc')->orderBy('id')->get();

        $quarters = [];
        foreach (self::QUARTERS as $number => $names) {
            $start = CarbonImmutable::create($year, ($number - 1) * 3 + 1, 1)->startOfDay();
            $end = $start->addMonths(2)->endOfMonth();
            $quarters[] = [
                'quarter' => $number,
                'label' => $names['label'],
                'months' => $names['months'],
                'start' => $start->toDateString(),
                'end' => $end->toDateString(),
            ] + $this->figures($entries, $lineItems, $start->toDateString(), $end->toDateString(), $year . '-01-01');
        }

        return [
            'project' => ['id' => $project->id, 'code' => $project->code, 'title' => $project->title],
            'year' => $year,
            'years' => $this->years($project, $entries, $today, $year),
            'default' => $default,
            'basis' => 'Counted by date issued. Cumulative adds every earlier quarter of the year.',
            'quarters' => $quarters,
        ];
    }

    /**
     * Every spent amount of the project as [lib_category_id, amount, date]:
     * the records DisbursementListService lists, with the same dates.
     *
     * @return Collection<int, array{lib_category_id: int|null, amount: float, date: string}>
     */
    public static function entries(Project $project): Collection
    {
        $expenses = ProjectFinancialService::onlySpent($project->expenses())
            ->get(['id', 'lib_category_id', 'amount', 'date_issued', 'expense_date', 'verified_at'])
            ->map(fn ($expense) => [
                'lib_category_id' => $expense->lib_category_id ? (int) $expense->lib_category_id : null,
                'amount' => round((float) $expense->amount, 2),
                'date' => ($expense->date_issued ?? $expense->expense_date ?? $expense->verified_at)?->toDateString(),
            ]);

        $payroll = ProjectFinancialService::payrollEntries([(int) $project->id])
            ->map(fn (array $entry) => [
                'lib_category_id' => $entry['lib_category_id'],
                'amount' => $entry['amount'],
                'date' => $entry['date'],
            ]);

        return $expenses->concat($payroll)->filter(fn (array $entry) => $entry['date'] !== null)->values();
    }

    /**
     * The figures of one quarter.
     *
     * @return array<string, mixed>
     */
    private function figures(Collection $entries, Collection $lineItems, string $start, string $end, string $yearStart): array
    {
        $sum = fn (Collection $rows, string $from, ?string $to) => round((float) $rows
            ->filter(fn (array $e) => ($from === '' || $e['date'] >= $from) && ($to === null || $e['date'] <= $to))
            ->sum('amount'), 2);

        $rowFor = function (float $allocated, Collection $rows) use ($sum, $start, $end, $yearStart) {
            $upToEnd = $sum($rows, '', $end);
            $remaining = round($allocated - $upToEnd, 2);

            return [
                'allocated' => round($allocated, 2),
                'spent_quarter' => $sum($rows, $start, $end),
                'cumulative' => $sum($rows, $yearStart, $end),
                'remaining' => $remaining,
                'used_percent' => Percent::of($allocated - $remaining, $allocated),
            ];
        };

        $byLine = $entries->groupBy(fn (array $e) => (string) ($e['lib_category_id'] ?? ''));
        $typeOf = $lineItems->mapWithKeys(fn (LibCategory $item) => [(string) $item->id => $item->category_type]);
        $ofType = fn (string $type) => $entries->filter(fn (array $e) => ($typeOf[(string) $e['lib_category_id']] ?? null) === $type);
        $allocatedOf = fn (string $type) => (float) $lineItems->where('category_type', $type)->sum('allocated_amount');

        return [
            'ps' => $rowFor($allocatedOf('PS'), $ofType('PS')),
            'mooe' => $rowFor($allocatedOf('MOOE'), $ofType('MOOE')),
            // Every spent amount, also one without a line item, so the total is "spent".
            'total' => $rowFor($allocatedOf('PS') + $allocatedOf('MOOE'), $entries),
            'line_items' => $lineItems->map(fn (LibCategory $item) => [
                'id' => $item->id,
                'category' => $item->category_type,
                'line_item' => $item->line_item_name,
            ] + $rowFor((float) $item->allocated_amount, $byLine[(string) $item->id] ?? collect()))->values()->all(),
        ];
    }

    /**
     * The current quarter (Philippine time) while the project runs; otherwise
     * the last quarter of the project (its end date in force).
     *
     * @return array{year: int, quarter: int}
     */
    public function defaultPeriod(Project $project, CarbonImmutable $today): array
    {
        $start = $project->start_date;
        $end = $project->currentEndDate();
        $inside = (! $start || $start->toDateString() <= $today->toDateString())
            && (! $end || $end->toDateString() >= $today->toDateString());
        $date = $inside || ! $end ? $today : CarbonImmutable::parse($end->toDateString());

        return ['year' => (int) $date->year, 'quarter' => (int) ceil($date->month / 3)];
    }

    /**
     * The years the project covers (start to the end date in force), plus any
     * year with spending outside that span and the year asked for, newest first.
     *
     * @return array<int, int>
     */
    private function years(Project $project, Collection $entries, CarbonImmutable $today, int $year): array
    {
        $from = $project->start_date ? (int) $project->start_date->year : (int) $today->year;
        $to = $project->currentEndDate() ? (int) $project->currentEndDate()->year : (int) $today->year;
        $years = $from <= $to ? range($from, $to) : [$from];

        return collect($years)
            ->merge($entries->map(fn (array $e) => (int) substr($e['date'], 0, 4)))
            ->push($year)
            ->unique()->sortDesc()->values()->all();
    }
}
