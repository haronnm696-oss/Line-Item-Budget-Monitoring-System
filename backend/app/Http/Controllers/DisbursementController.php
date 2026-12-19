<?php

namespace App\Http\Controllers;

use App\Models\PayrollBatch;
use App\Models\Project;
use App\Models\PurchaseRequest;
use App\Models\RoutingStep;
use App\Rules\DateInRange;
use App\Services\DisbursementListService;
use App\Services\DisbursementRoutingService;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

/**
 * Document routing (purchase requests and payroll through the offices), the
 * Cashier's check, and the List of disbursements. Rules live in
 * DisbursementRoutingService / DisbursementListService; project scoping in
 * EnsureProjectAccess.
 */
class DisbursementController extends Controller
{
    public function __construct(private DisbursementRoutingService $routing, private DisbursementListService $list)
    {
    }

    /** GET /api/projects/{project}/disbursements?year=&month=&quarter=&line_item= — any member, the Program Leader. */
    public function index(Request $request, Project $project)
    {
        $filters = $request->validate([
            'year' => ['nullable', 'integer', 'between:2000,2100'],
            'month' => ['nullable', 'integer', 'between:1,12'],
            'quarter' => ['nullable', 'integer', 'between:1,4', 'prohibits:month'],
            'line_item' => ['nullable', 'integer', Rule::exists('lib_categories', 'id')->where('project_id', $project->id)],
        ]);

        return response()->json($this->list->list($project, $request->user(), $filters));
    }

    /**
     * GET /api/program/disbursements?project=&year=&month=&quarter= — the
     * Program Leader's List of disbursements of every project (read only).
     */
    public function programIndex(Request $request)
    {
        $filters = $request->validate([
            'project' => ['nullable', 'integer', Rule::exists('projects', 'id')],
            'year' => ['nullable', 'integer', 'between:2000,2100'],
            'month' => ['nullable', 'integer', 'between:1,12'],
            'quarter' => ['nullable', 'integer', 'between:1,4', 'prohibits:month'],
        ]);

        return response()->json($this->list->listForProgram($request->user(), $filters));
    }

    /**
     * GET /api/projects/{project}/routing — purchase requests and payroll in
     * routing, with their office. The Research Assistant, Project Leader,
     * Finance/Admin and the Program Leader.
     */
    public function routing(Request $request, Project $project)
    {
        $user = $request->user();
        abort_unless(
            $user->isProgramLeader() || $user->hasRoleOn($project, ['research-assistant', 'project-leader', 'finance-admin']),
            403,
            'Only the Research Assistant, Project Leader and Finance/Admin staff of this project, or the Program Leader, can see the routing.'
        );

        return response()->json(['routing' => $this->routing->inRouting($project)]);
    }

    /** POST /api/purchase-requests/{id}/routing-steps { office, received_at, remarks } */
    public function stepForRequest(Request $request, PurchaseRequest $purchaseRequest)
    {
        return $this->step($request, $purchaseRequest);
    }

    /** POST /api/payroll-batches/{id}/routing-steps { office, received_at, remarks } */
    public function stepForBatch(Request $request, PayrollBatch $payrollBatch)
    {
        return $this->step($request, $payrollBatch);
    }

    /** PATCH /api/routing-steps/{id} { received_at, remarks } — the last step of the current routing. */
    public function correctStep(Request $request, RoutingStep $routingStep)
    {
        $data = $request->validate([
            'received_at' => ['bail', 'required', new DateInRange(), 'date_format:Y-m-d'],
            'remarks' => ['sometimes', 'nullable', 'string', 'max:2000'],
        ]);
        $step = $this->routing->correctStep($routingStep, $data['received_at'], array_key_exists('remarks', $data) ? (string) $data['remarks'] : null, $request->user());

        return response()->json(['message' => 'Routing step corrected.', 'routing' => $this->routing->summary($step->routable->fresh())]);
    }

    /** DELETE /api/routing-steps/{id} — take back the last step (not the first). */
    public function undoStep(Request $request, RoutingStep $routingStep)
    {
        $record = $this->routing->undoStep($routingStep, $request->user());

        return response()->json(['message' => 'Routing step taken back.', 'routing' => $this->routing->summary($record)]);
    }

    /** POST /api/purchase-requests/{id}/back-to-draft { remarks } */
    public function requestBackToDraft(Request $request, PurchaseRequest $purchaseRequest)
    {
        return $this->backToDraft($request, $purchaseRequest);
    }

    /** POST /api/payroll-batches/{id}/back-to-draft { remarks } */
    public function batchBackToDraft(Request $request, PayrollBatch $payrollBatch)
    {
        return $this->backToDraft($request, $payrollBatch);
    }

    /** POST /api/purchase-requests/{id}/cancel-routing { reason } — draft or in routing; the maker. */
    public function cancelRequest(Request $request, PurchaseRequest $purchaseRequest)
    {
        return $this->cancel($request, $purchaseRequest);
    }

    /** POST /api/payroll-batches/{id}/cancel { reason } — draft or in routing; the maker. */
    public function cancelBatch(Request $request, PayrollBatch $payrollBatch)
    {
        return $this->cancel($request, $payrollBatch);
    }

    /** POST /api/purchase-requests/{id}/issue-check { check_no, date_issued } */
    public function issueForRequest(Request $request, PurchaseRequest $purchaseRequest)
    {
        return $this->issue($request, $purchaseRequest);
    }

    /** POST /api/payroll-batches/{id}/issue-check { check_no, date_issued } */
    public function issueForBatch(Request $request, PayrollBatch $payrollBatch)
    {
        return $this->issue($request, $payrollBatch);
    }

    private function step(Request $request, Model $record)
    {
        $data = $request->validate([
            'office' => ['required', 'string', Rule::in(array_keys(RoutingStep::OFFICE_LABELS))],
            'received_at' => ['bail', 'required', new DateInRange(), 'date_format:Y-m-d'],
            'remarks' => ['nullable', 'string', 'max:2000'],
        ]);
        $starting = $record->workflow_status === 'draft';
        $moved = $this->routing->recordStep($record, $data['office'], $data['received_at'], $data['remarks'] ?? null, $request->user());

        return response()->json([
            'message' => ($starting ? 'Routing started. ' : '') . RoutingStep::officeLabel($data['office']) . ' received it on ' . $data['received_at'] . '.',
            'routing' => $this->routing->summary($moved),
        ], $starting ? 201 : 200);
    }

    private function backToDraft(Request $request, Model $record)
    {
        // Who may act is checked before the remarks.
        $moved = $this->routing->returnToDraft($record, (string) $request->input('remarks', ''), $request->user());

        return response()->json(['message' => 'Sent back to draft. Correct it, then start the routing again.', 'routing' => $this->routing->summary($moved)]);
    }

    private function cancel(Request $request, Model $record)
    {
        $moved = $this->routing->cancel($record, (string) $request->input('reason', ''), $request->user());

        return response()->json(['message' => 'Cancelled.', 'routing' => $this->routing->summary($moved)]);
    }

    private function issue(Request $request, Model $record)
    {
        $data = $request->validate([
            'check_no' => ['required', 'string', 'max:50'],
            'date_issued' => ['bail', 'required', new DateInRange(), 'date_format:Y-m-d'],
        ]);
        $result = $this->routing->issueCheck($record, $data['check_no'], $data['date_issued'], $request->user());

        return response()->json([
            'message' => 'Check ' . $result['record']->check_no . ' recorded. It is now spent.',
            'routing' => $this->routing->summary($result['record']),
            'expenses' => $result['expenses']->map(fn ($expense) => [
                'id' => $expense->id,
                'lib_category_id' => (int) $expense->lib_category_id,
                'funding_source' => $expense->funding_source,
                'amount' => round((float) $expense->amount, 2),
                'check_no' => $expense->check_no,
                'date_issued' => $expense->date_issued?->toDateString(),
                'payee' => $expense->payee,
                'description' => $expense->description,
            ])->values()->all(),
        ]);
    }
}
