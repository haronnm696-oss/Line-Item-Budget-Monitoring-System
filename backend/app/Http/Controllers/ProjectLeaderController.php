<?php

namespace App\Http\Controllers;

use App\Rules\DateInRange;
use App\Models\LibCategory;
use App\Models\Project;
use App\Services\ProjectLeaderService;
use App\Services\ResearchAssistantService;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

/**
 * Read-only data for the Project Leader pages. Nothing waits for the
 * Project Leader's approval any more (purchase requests and payroll are
 * routed and paid by check); budget requests use
 * /projects/{project}/budget-requests.
 */
class ProjectLeaderController extends Controller
{
    public function __construct(private ProjectLeaderService $leader)
    {
    }

    /** GET /api/projects/{project}/leader-overview */
    public function overview(Request $request, Project $project)
    {
        $this->leader->requireLeader($project, $request->user());

        return response()->json($this->leader->overview($project, $request->user()) + [
            // "Recent activity from your Research Assistant": the latest 5, each with a link.
            'assistant_activity' => app(ResearchAssistantService::class)->activity($project, 5),
        ]);
    }

    /** GET /api/projects/{project}/leader-badges -> { requests } */
    public function badges(Request $request, Project $project)
    {
        $this->leader->requireLeader($project, $request->user());

        return response()->json($this->leader->badges($project, $request->user()));
    }

    /** POST /api/projects/{project}/budget-requests/seen — Project requests (/my-requests) was opened. */
    public function requestsSeen(Request $request, Project $project)
    {
        $this->leader->requireLeader($project, $request->user());
        $this->leader->markDecisionsSeen($project, $request->user());

        return response()->json($this->leader->badges($project, $request->user()));
    }

    /** GET /api/projects/{project}/transactions?from=&to=&line_item=&category=PS|MOOE&receipt=missing&page= (project members) */
    public function transactions(Request $request, Project $project)
    {
        $data = $request->validate([
            'from' => ['bail', 'nullable', new DateInRange(), 'date'],
            'to' => ['bail', 'nullable', new DateInRange(), 'date', 'after_or_equal:from'],
            'line_item' => ['nullable', 'integer', Rule::exists((new LibCategory())->getTable(), 'id')->where('project_id', $project->id)],
            'category' => ['nullable', Rule::in(['PS', 'MOOE'])],
            // Verified expenses without a receipt (ProjectFinancialService::missingReceipt); no payroll.
            'receipt' => ['nullable', Rule::in(['missing'])],
            'page' => ['nullable', 'integer', 'min:1'],
        ], [
            'to.after_or_equal' => 'The end date must be on or after the start date.',
            'line_item.exists' => 'Choose a line item of this project.',
        ]);

        return response()->json($this->leader->transactions($project, $data));
    }
}
