<?php

namespace App\Http\Controllers;

use App\Models\LibCategory;
use App\Models\Project;
use App\Rules\PlainText;
use App\Services\LibApprovalService;
use App\Services\ProjectFinancialService;
use App\Services\ProjectSetupService;
use App\Support\ExpenseGroups;
use App\Support\LineItemComputation;
use App\Support\MoneyInput;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/**
 * The Line-Item Budget (Form B) of a project: the Project Leader adds, edits
 * and removes line items while the LIB is Draft or Returned, then submits it
 * to the Program Leader (LibApprovalService). Rules and audit entries:
 * ProjectSetupService (line items) and LibApprovalService (status).
 */
class LibController extends Controller
{
    private const MONEY = MoneyInput::RULES;

    public function __construct(private ProjectSetupService $setup, private LibApprovalService $lib, private ProjectFinancialService $financials)
    {
    }

    /** GET /api/projects/{project}/lib: status, Form B and the editor state. */
    public function show(Request $request, Project $project)
    {
        return response()->json([
            'lib' => $this->lib->state($project, $request->user()),
            'form_b' => $this->financials->formB($project),
            'setup' => $this->setup->state($project, $request->user()),
        ]);
    }

    public const NO_FILE_MESSAGE = 'The LIB no longer takes an uploaded file: the line items you entered are the Form B. Submit without a file.';

    /**
     * POST /api/projects/{project}/lib/submit: { note? }. The encoded line
     * items are the Form B, so a file is refused (older requests keep the
     * signed Form B they were sent with).
     */
    public function submit(Request $request, Project $project)
    {
        if ($request->hasFile('file') || $request->filled('file')) {
            throw ValidationException::withMessages(['file' => self::NO_FILE_MESSAGE]);
        }
        $request->validate([
            'note' => ['nullable', 'string', 'max:2000'],
        ]);

        $this->lib->submit($project, $request->input('note'), $request->user());

        return response()->json([
            'message' => 'LIB submitted to the Program Leader for approval.',
            'lib' => $this->lib->state($project->fresh(), $request->user()),
        ]);
    }

    /** POST /api/projects/{project}/line-items */
    public function storeLineItem(Request $request, Project $project)
    {
        $data = $request->validate($this->lineItemRules(true), $this->messages());
        $item = $this->setup->addLineItem($project, $data, $request->user());

        return response()->json(['message' => 'Line item added.', 'line_item' => $this->lineItem($item)], 201);
    }

    /** PATCH /api/line-items/{libCategory} */
    public function updateLineItem(Request $request, LibCategory $libCategory)
    {
        $data = $request->validate($this->lineItemRules(false), $this->messages());
        $item = $this->setup->updateLineItem($libCategory, $data, $request->user());

        return response()->json(['message' => 'Line item saved.', 'line_item' => $this->lineItem($item)]);
    }

    /** DELETE /api/line-items/{libCategory} */
    public function destroyLineItem(Request $request, LibCategory $libCategory)
    {
        $this->setup->removeLineItem($libCategory, $request->user());

        return response()->json(['message' => 'Line item removed.']);
    }

    // ---------------------------------------------------------------- helpers

    /**
     * The line item dialog's fields. The funder share is always quantity x
     * rate x periods, computed by the server (ProjectSetupService), so
     * funder_amount / allocated_amount are not accepted: validate() drops
     * them. unit_description is set by the server from the item name.
     */
    private function lineItemRules(bool $creating): array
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
            'rate' => array_merge($required, self::MONEY, ['max:' . LineItemComputation::RATE_MAX]),
            'rate_period' => ['sometimes', 'nullable', Rule::in(LineItemComputation::PERIODS)],
            'periods' => ['sometimes', 'nullable', 'integer', 'min:1', 'max:' . LineItemComputation::PERIODS_MAX],
            // The implementing agency's own share (optional, 0 when blank).
            'implementing_agency_amount' => array_merge(['sometimes', 'nullable'], self::MONEY),
        ];
    }

    private function messages(): array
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

    private function lineItem(LibCategory $item): array
    {
        return [
            'id' => $item->id,
            'type' => $item->category_type,
            'cost_type' => $item->cost_type,
            'group' => $item->expense_group,
            'subgroup' => $item->expense_subgroup,
            'name' => $item->line_item_name,
            'computation' => $item->computationText(),
            'implementing_agency_amount' => round((float) $item->implementing_agency_amount, 2),
            'funder_amount' => round((float) $item->funder_amount, 2),
            'allocated' => round((float) $item->allocated_amount, 2),
        ];
    }
}
