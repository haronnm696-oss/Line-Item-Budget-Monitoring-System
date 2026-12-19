<?php

namespace App\Services;

use App\Models\Expense;
use App\Models\Payroll;
use App\Models\Project;
use App\Models\User;
use Carbon\Carbon;
use Illuminate\Support\Collection;

/**
 * The List of disbursements of a project: every spent amount, newest first.
 *
 *   - verified expenses: those a check created (purchase request or payroll,
 *     with check number and date issued) and older ones recorded by hand
 *     (no check number: "—")
 *   - payroll verified before routing (ProjectFinancialService::payrollEntries)
 *
 * The same records "Spent" adds up (ProjectFinancialService), so the list
 * total never drifts from the dashboards. Dated by the date issued, or the
 * expense date / payroll date for older records. Filters: year, month (1-12)
 * or calendar quarter (1-4), line item.
 *
 * Payroll rows name the people paid only for viewers who may see personnel
 * pay (User::canSeePersonnelPay); a Researcher sees the totals only.
 */
class DisbursementListService
{
    /**
     * @param array{year?: int|null, month?: int|null, quarter?: int|null, line_item?: int|null} $filters
     * @return array<string, mixed>
     */
    public function list(Project $project, User $viewer, array $filters = []): array
    {
        $withPeople = $viewer->canSeePersonnelPay($project);
        $all = $this->rowsOf([(int) $project->id]);
        [$rows, $years] = $this->filtered($all, $filters, $withPeople);

        return [
            'disbursements' => $rows,
            'meta' => $this->meta($rows, $filters, $years, $withPeople),
            'line_items' => $project->libCategories()->orderBy('category_type')->orderBy('id')->get()
                ->map(fn ($item) => ['id' => $item->id, 'name' => $item->line_item_name, 'type' => $item->category_type])->values()->all(),
        ];
    }

    /**
     * The Program Leader's List of disbursements: every project in one list
     * (read only), each row with its project (code and title). Filters:
     * project, year, month or quarter. Archived projects are left out
     * unless a year is chosen (their rows of that year show) or the project
     * itself is chosen. The years offered include the archived projects'.
     *
     * @param array{project?: int|null, year?: int|null, month?: int|null, quarter?: int|null} $filters
     * @return array<string, mixed>
     */
    public function listForProgram(User $viewer, array $filters = []): array
    {
        $projects = Project::query()->orderBy('code')->orderBy('id')->get(['id', 'code', 'title', 'archived_at']);
        $all = $this->rowsOf($projects->pluck('id')->map(fn ($id) => (int) $id)->all());

        $chosen = ! empty($filters['project']) ? (int) $filters['project'] : null;
        $archived = $projects->filter(fn (Project $p) => $p->isArchived())->pluck('id')->map(fn ($id) => (int) $id)->all();
        $shown = $all->filter(fn (array $row) => $chosen
            ? $row['project_id'] === $chosen
            : (! in_array($row['project_id'], $archived, true) || ! empty($filters['year'])));

        [$rows, $years] = $this->filtered($shown, array_diff_key($filters, ['project' => true]), true);
        // Every year with a disbursement, archived projects too, so their year can be chosen.
        $years = $this->yearsOf($chosen ? $shown : $all);

        $byId = $projects->keyBy('id');
        $rows = array_map(function (array $row) use ($byId) {
            $project = $byId[$row['project_id']] ?? null;

            return $row + ['project' => $project ? [
                'id' => (int) $project->id,
                'code' => $project->code,
                'title' => $project->title,
                'archived' => $project->isArchived(),
            ] : null];
        }, $rows);

        return [
            'disbursements' => $rows,
            'meta' => $this->meta($rows, $filters, $years, true),
            'projects' => $projects->map(fn (Project $p) => [
                'id' => (int) $p->id,
                'code' => $p->code,
                'title' => $p->title,
                'archived' => $p->isArchived(),
            ])->values()->all(),
        ];
    }

    /** Every spent row of these projects (expenses, then payroll verified before routing). */
    private function rowsOf(array $projectIds): Collection
    {
        return $this->expenseRows($projectIds)->concat($this->legacyPayrollRows($projectIds));
    }

    /**
     * Rows matching the filters, newest first (with the people paid when
     * the viewer may see them), and the years of all the rows.
     *
     * @return array{0: array<int, array<string, mixed>>, 1: array<int, int>}
     */
    private function filtered(Collection $all, array $filters, bool $withPeople): array
    {
        $rows = $all->filter(fn (array $row) => $this->matches($row, $filters))
            ->sortBy([['date', 'desc'], ['sort_key', 'desc']])
            ->values();

        if ($withPeople) {
            $people = $this->peopleByBatchAndLine($rows->pluck('payroll_batch_id')->filter()->unique()->values()->all());
            $rows = $rows->map(fn (array $row) => $row + ['people' => $row['payroll_batch_id']
                ? ($people[$row['payroll_batch_id'] . ':' . $row['lib_category_id']] ?? [])
                : null]);
        }

        return [
            $rows->map(fn (array $row) => array_diff_key($row, ['sort_key' => true]))->values()->all(),
            $this->yearsOf($all),
        ];
    }

    private function yearsOf(Collection $rows): array
    {
        return $rows->pluck('date')->filter()->map(fn ($date) => (int) substr($date, 0, 4))->unique()->sortDesc()->values()->all();
    }

    private function meta(array $rows, array $filters, array $years, bool $withPeople): array
    {
        return [
            'count' => count($rows),
            'amount' => round((float) collect($rows)->sum('amount'), 2),
            'filters' => array_filter($filters, fn ($value) => $value !== null && $value !== ''),
            'years' => $years,
            'shows_people' => $withPeople,
        ];
    }

    /** Verified expenses (every source), one row each. */
    private function expenseRows(array $projectIds): Collection
    {
        return ProjectFinancialService::onlySpent(Expense::query()->whereIn('project_id', $projectIds))
            ->with(['libCategory', 'recordedBy', 'purchaseRequest.requestedBy', 'payrollBatch.preparedBy'])
            ->get()
            ->map(function (Expense $expense) {
                $source = $expense->source ?: Expense::SOURCE_MANUAL;
                $preparedBy = match ($source) {
                    Expense::SOURCE_PURCHASE_REQUEST => $expense->purchaseRequest?->requestedBy?->name,
                    Expense::SOURCE_PAYROLL => $expense->payrollBatch?->preparedBy?->name,
                    default => null,
                } ?? $expense->recordedBy?->name;
                $request = $expense->purchaseRequest;
                $batch = $expense->payrollBatch;

                return [
                    'kind' => $source === Expense::SOURCE_PAYROLL ? 'payroll' : 'expense',
                    'source' => $source,
                    'id' => 'expense-' . $expense->id,
                    'project_id' => (int) $expense->project_id,
                    'expense_id' => $expense->id,
                    'date' => ($expense->date_issued ?? $expense->expense_date)?->toDateString(),
                    'check_no' => $expense->check_no,
                    'payee' => $expense->payee,
                    'purpose' => $expense->description,
                    'lib_category_id' => $expense->lib_category_id ? (int) $expense->lib_category_id : null,
                    'line_item' => $expense->libCategory?->line_item_name,
                    'category' => $expense->libCategory?->category_type,
                    'amount' => round((float) $expense->amount, 2),
                    'prepared_by' => $preparedBy,
                    'purchase_request_id' => $request?->id,
                    'payroll_batch_id' => $batch?->id,
                    'reference' => $request ? ($request->pr_no ?: $request->reference()) : ($batch ? $batch->reference() : $expense->reference_no),
                    'sort_key' => 'e' . str_pad((string) $expense->id, 10, '0', STR_PAD_LEFT),
                ];
            });
    }

    /** Payroll verified before routing: one row per batch and line item, no check number. */
    private function legacyPayrollRows(array $projectIds): Collection
    {
        return ProjectFinancialService::payrollEntries($projectIds)
            ->map(fn (array $entry) => [
                'kind' => 'payroll',
                'source' => 'payroll_verified',
                'id' => $entry['key'],
                'project_id' => $entry['project_id'],
                'expense_id' => null,
                'date' => $entry['date'],
                'check_no' => null,
                'payee' => 'Personnel per payroll ' . $entry['reference_no'],
                'purpose' => $entry['description'],
                'lib_category_id' => $entry['lib_category_id'],
                'line_item' => $entry['line_item'],
                'category' => $entry['type'],
                'amount' => $entry['amount'],
                'prepared_by' => $entry['recorded_by'],
                'purchase_request_id' => null,
                'payroll_batch_id' => $entry['batch_id'],
                'reference' => $entry['reference_no'],
                'sort_key' => 'p' . $entry['key'],
            ]);
    }

    private function matches(array $row, array $filters): bool
    {
        if (! empty($filters['line_item']) && (int) $row['lib_category_id'] !== (int) $filters['line_item']) {
            return false;
        }
        if (! $row['date']) {
            return empty($filters['year']) && empty($filters['month']) && empty($filters['quarter']);
        }
        $date = Carbon::parse($row['date']);
        if (! empty($filters['year']) && $date->year !== (int) $filters['year']) {
            return false;
        }
        if (! empty($filters['month']) && $date->month !== (int) $filters['month']) {
            return false;
        }
        if (! empty($filters['quarter']) && (int) ceil($date->month / 3) !== (int) $filters['quarter']) {
            return false;
        }

        return true;
    }

    /**
     * Names of the people paid, per "batchId:lineItemId" (sorted by name).
     *
     * @param array<int, int> $batchIds
     * @return array<string, array<int, string>>
     */
    private function peopleByBatchAndLine(array $batchIds): array
    {
        if ($batchIds === []) {
            return [];
        }

        return Payroll::query()->whereIn('payroll_batch_id', $batchIds)->with('personnel')->get()
            ->groupBy(fn (Payroll $row) => $row->payroll_batch_id . ':' . $row->lib_category_id)
            ->map(fn (Collection $rows) => $rows->map(fn (Payroll $row) => $row->personnel?->name ?? ('User #' . $row->personnel_id))->unique()->sort()->values()->all())
            ->all();
    }
}
