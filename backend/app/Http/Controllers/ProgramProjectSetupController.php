<?php

namespace App\Http\Controllers;

use App\Support\MoneyInput;
use App\Rules\DateInRange;
use App\Rules\UniqueProjectCode;
use App\Models\Project;
use App\Models\ProjectTranche;
use App\Services\ProjectSetupService;
use Illuminate\Http\Request;

/**
 * Program Leader only (routes under the role.program-leader middleware):
 * create a project and set up its details, Project Leader and planned
 * releases (tranches in the data model). The Line-Item Budget is prepared
 * by the Project Leader (LibController). Rules and audit entries: ProjectSetupService.
 */
class ProgramProjectSetupController extends Controller
{
    private const MONEY = MoneyInput::RULES;

    public function __construct(private ProjectSetupService $setup)
    {
    }

    /** GET /api/program/project-options: funders and Project Leader accounts. */
    public function options()
    {
        return response()->json($this->setup->options());
    }

    /**
     * GET /api/program/projects/code-check?code=…: whether a new project may
     * use this code, checked against every project with the same comparison
     * as the create rule (UniqueProjectCode). An early hint for the New
     * project dialog; POST /program/projects still decides.
     */
    public function codeCheck(Request $request)
    {
        $data = $request->validate(['code' => ['nullable', 'string', 'max:50']]);
        $existing = UniqueProjectCode::findExisting($data['code'] ?? null);

        return response()->json([
            'available' => $existing === null,
            'project' => $existing ? ['code' => trim((string) $existing->code), 'title' => $existing->title] : null,
        ]);
    }

    /** POST /api/program/projects */
    public function store(Request $request)
    {
        $data = $request->validate([
            'title' => ['required', 'string', 'max:255'],
            // Case-insensitive and trimmed: "rp-2026-101 " matches "RP-2026-101".
            'code' => ['bail', 'required', 'string', 'max:50', new UniqueProjectCode()],
            'funding_agency_id' => ['required', 'integer', 'exists:funding_agencies,id'],
            'funder_reference' => ['nullable', 'string', 'max:100'],
            'total_approved_budget' => array_merge(['required', 'gt:0'], self::MONEY),
            // "Grant from the funder (per MOA)": required on a new project.
            'funding_agency_amount' => array_merge(['required', 'gt:0'], self::MONEY),
            'start_date' => ['bail', 'required', new DateInRange(), 'date'],
            'end_date' => ['bail', 'required', new DateInRange(), 'date', 'after:start_date'],
            'project_leader_id' => ['required', 'integer'],
        ] + $this->moaRules(), $this->messages());

        $project = $this->setup->createProject($data, $request->user());

        return response()->json(['message' => 'Project created.', 'project' => ['id' => $project->id, 'code' => $project->code, 'title' => $project->title]], 201);
    }

    /** PATCH /api/program/projects/{project} */
    public function update(Request $request, Project $project)
    {
        $data = $request->validate([
            'funding_agency_id' => ['sometimes', 'required', 'integer', 'exists:funding_agencies,id'],
            'funder_reference' => ['sometimes', 'nullable', 'string', 'max:100'],
            'total_approved_budget' => array_merge(['sometimes', 'required', 'gt:0'], self::MONEY),
            // Required when sent (left out only while the LIB locks the money fields,
            // or by a partial update); never cleared back to "not entered".
            'funding_agency_amount' => array_merge(['sometimes', 'required', 'gt:0'], self::MONEY),
            'start_date' => ['bail', 'sometimes', 'required', new DateInRange(), 'date'],
            'end_date' => ['bail', 'sometimes', 'required', new DateInRange(), 'date', 'after:' . ($request->input('start_date') ?? $project->start_date?->toDateString())],
            'project_leader_id' => ['sometimes', 'required', 'integer'],
        ] + $this->moaRules() + $this->formBPrintRules(), $this->messages());

        $this->setup->updateProject($project, $data, $request->user());

        return response()->json(['message' => 'Project details saved.']);
    }

    /** Optional fields from the Memorandum of Agreement (the grant is required: see store/update). */
    private function moaRules(): array
    {
        return [
            'moa_number' => ['sometimes', 'nullable', 'string', 'max:100'],
            'moa_date' => ['bail', 'sometimes', 'nullable', new DateInRange(), 'date_format:Y-m-d'],
            'rd_committee_approved_date' => ['bail', 'sometimes', 'nullable', new DateInRange(), 'date_format:Y-m-d'],
            'fund_source' => ['sometimes', 'nullable', 'string', 'max:255'],
        ];
    }

    /** Optional printed Form B and purchase request fields: Monitoring Agency and signatory names and positions. */
    private function formBPrintRules(): array
    {
        return collect(array_merge(Project::formBPrintFields(), Project::purchaseRequestPrintFields()))
            ->mapWithKeys(fn ($field) => [$field => ['sometimes', 'nullable', 'string', 'max:255']])
            ->all();
    }

    // Line items are prepared by the Project Leader (LibController); the
    // Program Leader approves or returns the LIB on the Approvals page.

    /** POST /api/program/projects/{project}/tranches */
    public function storeTranche(Request $request, Project $project)
    {
        $data = $request->validate($this->trancheRules(true), $this->messages());
        $tranche = $this->setup->addTranche($project, $data, $request->user());

        return response()->json(['message' => 'Release added.', 'tranche' => $this->tranche($tranche)], 201);
    }

    /** POST /api/program/projects/{project}/tranches/split: the first two releases, 70% and 30%. */
    public function splitTranches(Request $request, Project $project)
    {
        $tranches = $this->setup->splitTranches($project, $request->user());

        return response()->json([
            'message' => 'The 70% and 30% releases were added.',
            'tranches' => array_map(fn (ProjectTranche $t) => $this->tranche($t), $tranches),
        ], 201);
    }

    /**
     * POST /api/program/projects/{project}/tranches/renumber: one click,
     * only while every release is scheduled and was never requested.
     */
    public function renumberTranches(Request $request, Project $project)
    {
        $tranches = $this->setup->renumberTranches($project, $request->user());

        return response()->json([
            'message' => 'Planned releases renumbered by planned date.',
            'tranches' => array_map(fn (ProjectTranche $t) => $this->tranche($t), $tranches),
        ]);
    }

    /** PATCH /api/program/tranches/{projectTranche} */
    public function updateTranche(Request $request, ProjectTranche $projectTranche)
    {
        $data = $request->validate($this->trancheRules(false), $this->messages());
        $tranche = $this->setup->updateTranche($projectTranche, $data, $request->user());

        return response()->json(['message' => 'Release saved.', 'tranche' => $this->tranche($tranche)]);
    }

    /** DELETE /api/program/tranches/{projectTranche} */
    public function destroyTranche(Request $request, ProjectTranche $projectTranche)
    {
        $this->setup->removeTranche($projectTranche, $request->user());

        return response()->json(['message' => 'Release removed.']);
    }

    // ---------------------------------------------------------------- helpers

    private function trancheRules(bool $creating): array
    {
        $required = $creating ? ['required'] : ['sometimes', 'required'];

        return [
            'name' => ['sometimes', 'nullable', 'string', 'max:255'],
            'amount' => array_merge($required, ['gt:0'], self::MONEY),
            'planned_release_date' => array_merge(['bail'], $required, [new DateInRange(), 'date']),
        ];
    }

    private function messages(): array
    {
        return [
            'end_date.after' => 'The end date must be after the start date.',
            'moa_date.date_format' => 'Enter the MOA date as a date.',
            'rd_committee_approved_date.date_format' => 'Enter the approval date as a date.',
            '*.regex' => 'Use at most two decimals.',
            'allocated_amount.min' => 'The allocated amount cannot be negative.',
            'funder_amount.min' => 'The amount cannot be negative.',
            'implementing_agency_amount.min' => 'The amount cannot be negative.',
            'quantity.required_with' => 'Enter the quantity for the computation.',
            'rate.required_with' => 'Enter the rate for the computation.',
            'total_approved_budget.gt' => 'The total budget must be more than zero.',
            'funding_agency_amount.required' => 'Enter the grant from the funder (per MOA).',
            'funding_agency_amount.gt' => 'The grant from the funder must be more than zero.',
            'amount.gt' => 'The release amount must be more than zero.',
        ];
    }

    private function tranche(ProjectTranche $tranche): array
    {
        return [
            'id' => $tranche->id, 'sequence' => (int) $tranche->sequence, 'name' => $tranche->releaseLabel(),
            'amount' => round((float) $tranche->amount, 2), 'planned_release_date' => $tranche->planned_release_date?->toDateString(),
        ];
    }
}
