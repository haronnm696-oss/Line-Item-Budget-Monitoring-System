<?php

namespace App\Http\Controllers;

use App\Models\LibCategory;
use App\Models\Project;
use App\Services\LibApprovalService;
use App\Services\ProjectFinancialService;
use App\Services\ProjectSetupService;
use App\Support\LineItemComputation;
use App\Support\MoneyInput;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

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

    /** POST /api/projects/{project}/lib/submit (JSON, or multipart with file: the signed Form B). */
    public function submit(Request $request, Project $project)
    {
        $request->validate([
            'note' => ['nullable', 'string', 'max:2000'],
            'file' => array_merge(['nullable'], array_slice(DocumentController::fileRules(), 1)),
        ], DocumentController::fileMessages('file'));

        $this->lib->submit($project, $request->input('note'), $request->file('file'), $request->user());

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

    private function lineItemRules(bool $creating): array
    {
        $required = $creating ? ['required'] : ['sometimes', 'required'];

        $optionalMoney = array_merge(['sometimes', 'nullable'], self::MONEY);

        return [
            'category_type' => array_merge($required, [Rule::in(['PS', 'MOOE'])]),
            'cost_type' => ['sometimes', 'nullable', Rule::in(LibCategory::COST_TYPES)],
            'expense_group' => ['sometimes', 'nullable', 'string', 'max:255'],
            'expense_subgroup' => ['sometimes', 'nullable', 'string', 'max:255'],
            'line_item_name' => array_merge($required, ['string', 'max:255']),
            // Optional computation: quantity x rate [per month|quarter] x periods.
            'quantity' => ['sometimes', 'nullable', 'integer', 'min:1', 'max:1000000', 'required_with:rate'],
            'unit_description' => ['sometimes', 'nullable', 'string', 'max:255'],
            'rate' => array_merge($optionalMoney, ['required_with:quantity']),
            'rate_period' => ['sometimes', 'nullable', Rule::in(LineItemComputation::PERIODS)],
            'periods' => ['sometimes', 'nullable', 'integer', 'min:1', 'max:1000'],
            // The two sources; allocated = their sum. allocated_amount alone
            // (older clients) sets the funder share.
            'implementing_agency_amount' => $optionalMoney,
            'funder_amount' => $optionalMoney,
            'allocated_amount' => $optionalMoney,
        ];
    }

    private function messages(): array
    {
        return [
            '*.regex' => 'Use at most two decimals.',
            'allocated_amount.min' => 'The allocated amount cannot be negative.',
            'funder_amount.min' => 'The amount cannot be negative.',
            'implementing_agency_amount.min' => 'The amount cannot be negative.',
            'quantity.required_with' => 'Enter the quantity for the computation.',
            'rate.required_with' => 'Enter the rate for the computation.',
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
