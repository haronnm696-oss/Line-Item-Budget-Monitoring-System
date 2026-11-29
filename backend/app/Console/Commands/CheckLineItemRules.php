<?php

namespace App\Console\Commands;

use App\Models\LibCategory;
use App\Rules\PlainText;
use App\Support\ExpenseGroups;
use App\Support\LineItemComputation;
use Illuminate\Console\Command;

/**
 * Read-only check: line items saved before the line item dialog's rules
 * (funder share = quantity x rate x periods, ranges, Paid vs periods, a
 * funder share or a counterpart above zero, text limits). Counterpart-only
 * items (rate ₱0, counterpart above ₱0) fit and are not listed. They still display and print; the dialog opens them as an equal
 * computation where it can (lib/lineItemForm.js initialLineItemForm), and
 * the next save that changes an amount must fit. Changes nothing.
 */
class CheckLineItemRules extends Command
{
    protected $signature = 'lib:check-line-item-rules';

    protected $description = 'List line items whose saved data does not fit the line item dialog rules (read-only)';

    public function handle(): int
    {
        $rows = self::problems();
        $this->info('Line items checked: ' . LibCategory::count() . '; not fitting the rules: ' . count($rows));
        if ($rows) {
            $this->table(['Project', 'ID', 'Cat.', 'Item', 'Problems'], array_map(fn ($row) => [
                $row['project'], $row['id'], $row['category'], mb_strimwidth($row['name'], 0, 40, '…'), implode('; ', $row['problems']),
            ], $rows));
        }

        return self::SUCCESS;
    }

    /** @return array<int, array{project: string, id: int, category: ?string, name: string, problems: string[]}> */
    public static function problems(): array
    {
        $out = [];
        LibCategory::with('project:id,code')->orderBy('project_id')->orderBy('id')->each(function (LibCategory $item) use (&$out) {
            $problems = self::check($item);
            if ($problems) {
                $out[] = [
                    'project' => (string) ($item->project->code ?? $item->project_id),
                    'id' => $item->id,
                    'category' => $item->category_type,
                    'name' => (string) $item->line_item_name,
                    'problems' => $problems,
                ];
            }
        });

        return $out;
    }

    /** @return string[] */
    public static function check(LibCategory $item): array
    {
        $problems = [];
        $funder = (float) $item->funder_amount;
        $counterpart = (float) $item->implementing_agency_amount;
        if (! LineItemComputation::present($item->attributesToArray())) {
            // A counterpart-only row with no computation is the same as 1 x ₱0.00 (the dialog opens it so).
            if (! ($funder <= 0 && $counterpart > 0)) {
                $problems[] = 'no computation (amount was typed)';
            }
        } else {
            try {
                $computation = LineItemComputation::checked($item->only(['quantity', 'rate', 'rate_period', 'periods']));
                if (abs(LineItemComputation::amount($computation) - (float) $item->funder_amount) > 0.004) {
                    $problems[] = 'funder share ₱' . number_format((float) $item->funder_amount, 2)
                        . ' differs from quantity x rate x periods (₱' . number_format(LineItemComputation::amount($computation), 2) . ')';
                }
            } catch (\Illuminate\Validation\ValidationException $e) {
                foreach ($e->errors() as $field => $messages) {
                    $problems[] = "{$field}: {$messages[0]}";
                }
            }
        }
        // Counterpart-only rows (funder ₱0, counterpart above ₱0) fit; both at zero do not.
        if ($funder <= 0 && $counterpart <= 0) {
            $problems[] = 'funder share and counterpart are both ₱0';
        }
        foreach (['line_item_name' => 150, 'expense_group' => ExpenseGroups::OTHER_MAX, 'expense_subgroup' => ExpenseGroups::OTHER_MAX] as $column => $max) {
            $value = (string) $item->{$column};
            if (mb_strlen($value) > $max) {
                $problems[] = "{$column} is longer than {$max} characters";
            }
            if (preg_match(PlainText::PATTERN, $value)) {
                $problems[] = "{$column} has line breaks or control characters";
            }
        }

        return $problems;
    }
}
