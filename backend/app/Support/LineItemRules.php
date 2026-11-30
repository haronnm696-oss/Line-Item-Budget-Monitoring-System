<?php

namespace App\Support;

use App\Models\LibCategory;
use App\Rules\PlainText;
use Illuminate\Validation\Rule;

/**
 * The validation of the line item dialog's fields, the one list used by the
 * single Add / Edit requests (LibController) and by each row of a Form B
 * import (FormBImportService), so both accept exactly the same values.
 *
 * The funder share is always quantity x rate x periods, computed by the
 * server (ProjectSetupService), so funder_amount / allocated_amount are not
 * accepted: validate() drops them. unit_description is set by the server
 * from the item name.
 */
final class LineItemRules
{
    public static function rules(bool $creating): array
    {
        $required = $creating ? ['required'] : ['sometimes', 'required'];
        $text = fn (int $max) => ['string', 'max:' . $max, new PlainText()];

        return [
            'category_type' => array_merge($required, [Rule::in(array_keys(ExpenseGroups::GROUPS))]),
            'cost_type' => ['sometimes', 'nullable', Rule::in(LibCategory::COST_TYPES)],
            // A standard group (App\Support\ExpenseGroups) or "Other" text.
            'expense_group' => array_merge($required, $text(ExpenseGroups::OTHER_MAX)),
            'expense_subgroup' => array_merge(['sometimes', 'nullable'], $text(ExpenseGroups::OTHER_MAX)),
            'line_item_name' => array_merge($required, $text(150)),
            // quantity x rate [per month|quarter] x periods = the funder share.
            'quantity' => array_merge($required, ['integer', 'min:1', 'max:' . LineItemComputation::QUANTITY_MAX]),
            // ₱0 only on a counterpart-only item (ProjectSetupService checks the pair).
            'rate' => array_merge($required, MoneyInput::RULES, ['max:' . LineItemComputation::RATE_MAX]),
            'rate_period' => ['sometimes', 'nullable', Rule::in(LineItemComputation::PERIODS)],
            'periods' => ['sometimes', 'nullable', 'integer', 'min:1', 'max:' . LineItemComputation::PERIODS_MAX],
            // The implementing agency's own share (optional, 0 when blank).
            'implementing_agency_amount' => array_merge(['sometimes', 'nullable'], MoneyInput::RULES),
        ];
    }

    public static function messages(): array
    {
        return [
            '*.regex' => 'Use at most two decimals.',
            'implementing_agency_amount.min' => 'The amount cannot be negative.',
            'line_item_name.required' => 'Enter the item.',
            'line_item_name.max' => 'Use 150 characters or fewer.',
            'expense_group.required' => 'Choose the expense group.',
            'expense_group.max' => 'Use 80 characters or fewer.',
            'expense_subgroup.max' => 'Use 80 characters or fewer.',
            'quantity.required' => 'Enter the quantity.',
            'quantity.integer' => 'Enter a whole number from 1 to 9,999.',
            'quantity.min' => 'Enter a whole number from 1 to 9,999.',
            'quantity.max' => 'Enter a whole number from 1 to 9,999.',
            'rate.required' => 'Enter the rate.',
            'rate.min' => 'The rate cannot be negative.',
            'rate.max' => 'The rate cannot be more than ₱99,999,999.99.',
            'periods.integer' => 'Enter a whole number from 1 to 120.',
            'periods.min' => 'Enter a whole number from 1 to 120.',
            'periods.max' => 'Enter a whole number from 1 to 120.',
        ];
    }
}
