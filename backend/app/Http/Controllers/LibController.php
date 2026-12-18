<?php

namespace App\Http\Controllers;

use App\Models\LibCategory;
use App\Models\Project;
use App\Services\LibApprovalService;
use App\Services\LibDraftService;
use App\Services\ProjectFinancialService;
use App\Services\ProjectSetupService;
use App\Support\LineItemRules;
use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;

/**
 * The Line-Item Budget (Form B) of a project: the Project Leader adds, edits
 * and removes line items while the LIB is Draft or Returned, then submits it
 * to the Program Leader (LibApprovalService). Rules and audit entries:
 * ProjectSetupService (line items) and LibApprovalService (status).
 */
class LibController extends Controller
{
    public function __construct(
        private ProjectSetupService $setup,
        private LibApprovalService $lib,
        private ProjectFinancialService $financials,
        private LibDraftService $drafts,
    ) {
    }

    /**
     * GET /api/projects/{project}/lib: status, Form B and the editor state
     * (lib.delete_all: the "Delete all line items" button).
     */
    public function show(Request $request, Project $project)
    {
        return response()->json([
            'lib' => $this->lib->state($project, $request->user()) + [
                'delete_all' => $this->drafts->deleteState($project, $request->user()),
            ],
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
        // The dialog's rules (App\Support\LineItemRules), shared with the Form B import.
        $data = $request->validate(LineItemRules::rules(true), LineItemRules::messages());
        $item = $this->setup->addLineItem($project, $data, $request->user());

        return response()->json(['message' => 'Line item added.', 'line_item' => $this->lineItem($item)], 201);
    }

    /** PATCH /api/line-items/{libCategory} */
    public function updateLineItem(Request $request, LibCategory $libCategory)
    {
        $data = $request->validate(LineItemRules::rules(false), LineItemRules::messages());
        $item = $this->setup->updateLineItem($libCategory, $data, $request->user());

        return response()->json(['message' => 'Line item saved.', 'line_item' => $this->lineItem($item)]);
    }

    /** DELETE /api/line-items/{libCategory} */
    public function destroyLineItem(Request $request, LibCategory $libCategory)
    {
        $this->setup->removeLineItem($libCategory, $request->user());

        return response()->json(['message' => 'Line item removed.']);
    }

    /**
     * DELETE /api/projects/{project}/line-items: every line item of a Draft
     * or Returned LIB with nothing linked (LibDraftService::deleteAll; 422
     * otherwise). The LIB is an empty Draft again.
     */
    public function destroyAllLineItems(Request $request, Project $project)
    {
        $result = $this->drafts->deleteAll($project, $request->user());
        $count = $result['deleted'];

        return response()->json($result + [
            'message' => "Deleted {$count} line " . ($count === 1 ? 'item' : 'items') . '. The LIB is an empty draft again.',
        ]);
    }

    // ---------------------------------------------------------------- helpers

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
