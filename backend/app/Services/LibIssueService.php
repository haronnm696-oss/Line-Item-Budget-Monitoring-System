<?php

namespace App\Services;

use App\Models\LibCategory;
use App\Models\Project;
use App\Support\LineItemComputation;
use Illuminate\Support\Collection;
use Illuminate\Validation\ValidationException;

/**
 * What still needs fixing in a Draft / Returned LIB, worked out live from
 * the saved line items (no flag is stored). The one list used by Form B
 * (rows shown red), the LIB state (Submit disabled), submit (422) and the
 * Form B import (rows saved "need fixing").
 *
 * Line item checks (each row gets [{code, field, message}]):
 *  - duplicate_name: the same name as another line item of the same class,
 *    cost type, expense group and sub-group (both rows get it; the single
 *    add refuses it, ProjectSetupService::requireUniqueName);
 *  - no_amount: no funder share and no counterpart (the single add refuses
 *    it: "Enter a rate or a counterpart");
 *  - computation: quantity, rate or periods outside the dialog's limits
 *    (LineItemComputation::checked), e.g. quantity 0, periods that do not
 *    match "Paid". Rows without a computation (older data) are not checked.
 *
 * LIB checks (the submit rules): the allocated total against the total
 * budget, the MOA grant entered, and the funder total against it.
 */
class LibIssueService
{
    public const DUPLICATE_NAME = 'duplicate_name';
    public const NO_AMOUNT = 'no_amount';
    public const COMPUTATION = 'computation';

    public const BUDGET_MISMATCH = 'budget_mismatch';
    public const GRANT_MISSING = 'grant_missing';
    public const GRANT_MISMATCH = 'grant_mismatch';

    /** Field => the word before a computation message. */
    private const FIELD_WORDS = [
        'quantity' => 'Quantity',
        'rate' => 'Rate',
        'rate_period' => 'Paid',
        'periods' => 'Periods',
    ];

    /**
     * The issues of a project's line items and of the LIB as a whole.
     * `$items` are its line items when already loaded.
     *
     * @return array{items: array<int, array>, issue_count: int, lib: array<int, array{code: string, message: string}>}
     */
    public function check(Project $project, ?Collection $items = null): array
    {
        $project->loadMissing('fundingAgency');
        $items ??= $project->libCategories()->orderBy('id')->get();
        $agency = ProjectFinancialService::sourceLabels($project)['implementing_agency'];

        $byItem = [];
        foreach ($items as $item) {
            $byItem[$item->id] = self::rowIssues(self::attributes($item), $agency);
        }
        foreach ($items->groupBy(fn (LibCategory $item) => self::duplicateKey(self::attributes($item))) as $same) {
            if ($same->count() < 2) {
                continue;
            }
            foreach ($same as $item) {
                array_unshift($byItem[$item->id], self::duplicateIssue($item->category_type));
            }
        }

        return [
            'items' => $byItem,
            'issue_count' => count(array_filter($byItem)),
            'lib' => $items->isEmpty() ? [] : $this->libIssues($project, $items),
        ];
    }

    /** The issues of one Draft / Returned LIB as Form B shows them; nothing for any other status. */
    public function forFormB(Project $project, Collection $items): array
    {
        if (! $project->libEditable()) {
            return ['items' => [], 'issue_count' => 0, 'lib' => []];
        }

        return $this->check($project, $items);
    }

    /**
     * The messages of every issue, for a 422: one line per line item that
     * needs fixing ("Bond paper: …"), then the LIB checks.
     *
     * @return array<int, string>
     */
    public function messages(Project $project): array
    {
        $items = $project->libCategories()->orderBy('id')->get();
        $result = $this->check($project, $items);
        $lines = [];
        if ($result['issue_count'] > 0) {
            $lines[] = self::countText($result['issue_count']) . ' before you can submit the LIB for approval.';
            foreach ($items as $item) {
                foreach ($result['items'][$item->id] ?? [] as $issue) {
                    $lines[] = "{$item->line_item_name}: {$issue['message']}";
                }
            }
        }

        return array_merge($lines, array_column($result['lib'], 'message'));
    }

    /** "1 line item needs fixing" / "3 line items need fixing". */
    public static function countText(int $count): string
    {
        return $count === 1 ? '1 line item needs fixing' : "{$count} line items need fixing";
    }

    // ---------------------------------------------------------------- one row

    /**
     * The checks of one line item on its own (no duplicate check): the
     * computation within the dialog's limits and an amount above zero.
     * `$item` holds the saved columns (quantity, rate, rate_period, periods,
     * funder_amount, implementing_agency_amount).
     *
     * @return array<int, array{code: string, field: string, message: string}>
     */
    public static function rowIssues(array $item, string $agency): array
    {
        $issues = [];
        if (LineItemComputation::present($item)) {
            try {
                LineItemComputation::checked($item);
            } catch (ValidationException $failure) {
                foreach ($failure->errors() as $field => $messages) {
                    $issues[] = [
                        'code' => self::COMPUTATION,
                        'field' => $field,
                        'message' => (self::FIELD_WORDS[$field] ?? ucfirst($field)) . ': ' . $messages[0],
                    ];
                }
            }
        }
        if (round((float) ($item['funder_amount'] ?? 0), 2) <= 0 && round((float) ($item['implementing_agency_amount'] ?? 0), 2) <= 0) {
            $issues[] = [
                'code' => self::NO_AMOUNT,
                'field' => 'rate',
                'message' => "No amount: enter a rate or an {$agency} counterpart funding amount.",
            ];
        }

        return $issues;
    }

    /**
     * The duplicate issue (on every row that shares the name). `$inDraft`:
     * the import preview's wording when the other one is a line item already
     * in the draft (that draft item is marked too once the row is imported).
     */
    public static function duplicateIssue(string $category, bool $inDraft = false): array
    {
        return [
            'code' => self::DUPLICATE_NAME,
            'field' => 'line_item_name',
            'message' => $inDraft
                ? "Same name as a {$category} line item already in the draft, in this group. Rename or remove one."
                : "Same name as another {$category} line item in this group. Rename or remove one.",
        ];
    }

    /**
     * One name per place, as ProjectSetupService::requireUniqueName compares
     * it: class, cost type (blank = Direct), group (blank = the name),
     * sub-group and name, trimmed and in any case.
     */
    public static function duplicateKey(array $item): string
    {
        $lower = fn ($value) => mb_strtolower(trim((string) $value));

        return implode('|', [
            $item['category_type'],
            $item['cost_type'] ?: 'Direct',
            $lower($item['expense_group'] ?: $item['line_item_name']),
            $lower($item['expense_subgroup']),
            $lower($item['line_item_name']),
        ]);
    }

    private static function attributes(LibCategory $item): array
    {
        return [
            'category_type' => $item->category_type,
            'cost_type' => $item->cost_type,
            'expense_group' => $item->expense_group,
            'expense_subgroup' => $item->expense_subgroup,
            'line_item_name' => $item->line_item_name,
            'quantity' => $item->quantity,
            'rate' => $item->rate,
            'rate_period' => $item->rate_period,
            'periods' => $item->periods,
            'funder_amount' => $item->funder_amount,
            'implementing_agency_amount' => $item->implementing_agency_amount,
        ];
    }

    // ---------------------------------------------------------------- the LIB

    /**
     * The submit rules on the totals: allocated equal to the total budget,
     * the MOA grant entered, and the funder total equal to it.
     *
     * @return array<int, array{code: string, message: string}>
     */
    public function libIssues(Project $project, ?Collection $items = null): array
    {
        $items ??= $project->libCategories()->get();
        $funder = round((float) $items->sum(fn (LibCategory $item) => (float) $item->funder_amount), 2);
        $counterpart = round((float) $items->sum(fn (LibCategory $item) => (float) $item->implementing_agency_amount), 2);
        $allocated = round($funder + $counterpart, 2);

        $issues = [];
        if ($message = self::budgetMismatch($allocated, (float) $project->total_approved_budget)) {
            $issues[] = ['code' => self::BUDGET_MISMATCH, 'message' => $message];
        }
        $grant = round((float) $project->funding_agency_amount, 2);
        if ($grant <= 0) {
            $issues[] = ['code' => self::GRANT_MISSING, 'message' => 'The MOA grant amount is not entered yet. Ask the Program Leader to enter it in the project details.'];
        } else {
            $difference = round($funder - $grant, 2);
            if (abs($difference) >= 0.005) {
                $label = ProjectFinancialService::sourceLabels($project)['funder'];
                $issues[] = ['code' => self::GRANT_MISMATCH, 'message' => "The {$label} total (₱" . number_format($funder, 2) . ') must equal the MOA grant amount (₱'
                    . number_format($grant, 2) . '). It is ₱' . number_format(abs($difference), 2) . ($difference > 0 ? ' over.' : ' short.')];
            }
        }

        return $issues;
    }

    /** The allocated total against the total budget, or null when they match. */
    public static function budgetMismatch(float $allocated, float $budget): ?string
    {
        $allocated = round($allocated, 2);
        $budget = round($budget, 2);
        $difference = round($allocated - $budget, 2);
        if (abs($difference) < 0.005) {
            return null;
        }

        return 'The allocated total (₱' . number_format($allocated, 2) . ') must equal the total budget (₱' . number_format($budget, 2) . '). It is ₱'
            . number_format(abs($difference), 2) . ($difference > 0 ? ' over.' : ' short.');
    }
}
