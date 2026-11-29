<?php

namespace App\Services;

use App\Http\Controllers\DocumentController;
use App\Models\ApprovalRequest;
use App\Models\Document;
use App\Models\Project;
use App\Models\User;
use App\Notifications\WorkflowNotification;
use App\Services\Concerns\RunsWorkflow;
use Illuminate\Http\UploadedFile;
use Illuminate\Validation\ValidationException;

/**
 * LIB (Form B) approval. The Program Leader creates the project shell; the
 * project's Project Leader prepares the line items and submits them; the
 * Program Leader approves (the LIB is locked: later changes go through
 * budget realignment) or returns them with a reason (editable again).
 *
 *   draft -> submitted -> approved
 *                      -> returned -> submitted ...
 *
 * Submitting creates (or, after a return, resubmits) one approval request of
 * type "lib_approval", decided through the shared approvals workflow
 * (ProgramDashboardService::decide calls decide() here). Until the LIB is
 * Approved, expenses, purchase requests, payroll and fund release /
 * realignment requests of the project are refused (requireApproved()).
 */
class LibApprovalService
{
    use RunsWorkflow;

    public const TYPE = 'lib_approval';

    public const NOT_APPROVED = 'The LIB is not yet approved.';

    public function __construct(private ProjectFinancialService $financials)
    {
    }

    public static function isLibApproval(ApprovalRequest $approval): bool
    {
        return $approval->type === self::TYPE;
    }

    // ---------------------------------------------------------------- guards

    /** 422 unless the project's LIB is Approved. $what: "Expenses", "Payroll", ... */
    public function requireApproved(Project $project, string $what): void
    {
        $fresh = Project::query()->whereKey($project->id)->value('lib_status');
        if (($fresh ?: Project::LIB_APPROVED) !== Project::LIB_APPROVED) {
            throw ValidationException::withMessages(['lib' => [
                self::NOT_APPROVED . " {$what} can be recorded once the Program Leader approves the Line-Item Budget (Form B).",
            ]]);
        }
    }

    /**
     * The project's Project Leader only (403). The Program Leader never edits
     * the LIB they approve.
     */
    public function requireEditor(Project $project, User $actor): void
    {
        if (! $actor->hasRoleOn($project, ['project-leader'])) {
            abort(403, $actor->isProgramLeader()
                ? 'The Project Leader prepares the Line-Item Budget; the Program Leader approves it.'
                : 'Only the Project Leader of this project can change its Line-Item Budget.');
        }
    }

    /** 422 unless the LIB is Draft or Returned. */
    public function requireEditable(Project $project): void
    {
        if ($project->libEditable()) {
            return;
        }
        throw ValidationException::withMessages(['lib' => [$project->libStatus() === Project::LIB_SUBMITTED
            ? 'The LIB is waiting for the Program Leader\'s approval, so its line items cannot change.'
            : 'The LIB is approved and locked. Change allocations through a realignment request.']]);
    }

    /** Project fields the submitted / approved LIB is checked against. */
    public const LOCKED_PROJECT_FIELDS = [
        'funding_agency_amount' => 'grant amount',
        'total_approved_budget' => 'total budget',
    ];

    /**
     * 422 when $data changes the MOA grant amount or the total budget while
     * the LIB is Submitted or Approved (the LIB was checked against them).
     * Sending the current value again is allowed; other fields stay editable.
     */
    public function requireMoneyEditable(Project $project, array $data): void
    {
        if ($project->libEditable()) {
            return;
        }
        $errors = [];
        foreach (self::LOCKED_PROJECT_FIELDS as $field => $label) {
            if (! array_key_exists($field, $data)) {
                continue;
            }
            if (round((float) ($data[$field] ?? 0), 2) !== round((float) $project->{$field}, 2)) {
                $errors[$field] = [$project->libStatus() === Project::LIB_SUBMITTED
                    ? "The LIB is waiting for approval, so the {$label} cannot change. Return the LIB first."
                    : "The LIB is approved, so the {$label} cannot change."];
            }
        }
        if ($errors) {
            throw ValidationException::withMessages($errors);
        }
    }

    // ---------------------------------------------------------------- submit

    /**
     * The Project Leader sends the LIB to the Program Leader. Requires at
     * least one line item and the funder total equal to the MOA grant.
     * $file: optional signed Form B (PDF/JPG/PNG).
     */
    public function submit(Project $project, ?string $note, ?UploadedFile $file, User $actor): ApprovalRequest
    {
        $this->requireEditor($project, $actor);

        $approval = AuditLogger::transaction(function () use ($project, $note, $file, $actor) {
            $locked = Project::whereKey($project->id)->lockForUpdate()->firstOrFail();
            $this->requireEditable($locked);
            $this->requireSubmittable($locked);

            $totals = $this->financials->fundingTotals($locked);
            $justification = trim((string) $note) ?: 'Line-Item Budget (Form B) submitted for approval.';
            $attributes = [
                'title' => 'LIB approval: ' . $locked->code,
                'amount' => $totals['total'],
                'payload' => [
                    'funder_total' => $totals['funder'],
                    'counterpart_total' => $totals['implementing_agency'],
                    'grant' => round((float) $locked->funding_agency_amount, 2),
                    'line_items' => (int) $locked->libCategories()->count(),
                ],
                'justification' => $justification,
            ];

            $returned = ApprovalRequest::query()
                ->where('project_id', $locked->id)->where('type', self::TYPE)
                ->where('status', ApprovalRequest::STORED_RETURNED)->whereNull('withdrawn_at')
                ->orderByDesc('id')->lockForUpdate()->first();

            if ($returned) {
                $fields = ['title', 'amount', 'payload', 'justification', 'status', 'review_notes', 'last_return_reason'];
                $old = $returned->only($fields);
                $returned->update($attributes + [
                    'status' => 'pending',
                    'last_return_reason' => $returned->review_notes,
                    'review_notes' => null,
                    'reviewed_by' => null,
                    'reviewed_by_name' => null,
                    'reviewed_by_role' => null,
                    'reviewed_at' => null,
                    'resubmitted_at' => now(),
                ]);
                $approval = $returned->fresh();
                AuditLogger::write('resubmitted', $approval, $old, $approval->only($fields), $actor);
            } else {
                $approval = ApprovalRequest::create($attributes + [
                    'project_id' => $locked->id,
                    'type' => self::TYPE,
                    'requested_by' => $actor->id,
                    'status' => 'pending',
                ]);
                AuditLogger::write('requested', $approval, [], $approval->only([
                    'project_id', 'type', 'title', 'amount', 'payload', 'justification', 'status',
                ]), $actor);
            }

            $locked->update([
                'lib_status' => Project::LIB_SUBMITTED,
                'lib_submitted_at' => now(),
            ]);

            if ($file) {
                DocumentController::attach($approval, $file, 'other', $actor, 'Signed Form B');
            }

            return $approval;
        });

        $this->notifyProgramLeaders($approval->fresh(['project']), $actor, $approval->resubmitted_at !== null);

        return $approval->fresh(['documents']);
    }

    /**
     * At least one line item, the allocated total (funder + counterpart)
     * equal to the project's total budget, and the funder total equal to
     * the MOA grant.
     */
    private function requireSubmittable(Project $project): void
    {
        if (! $project->libCategories()->exists()) {
            throw ValidationException::withMessages(['lib' => ['Add at least one line item before submitting the LIB.']]);
        }
        if ($message = $this->budgetMismatch($project)) {
            throw ValidationException::withMessages(['lib' => [$message]]);
        }
        $grant = round((float) $project->funding_agency_amount, 2);
        if ($grant <= 0) {
            throw ValidationException::withMessages(['lib' => ['The MOA grant amount is not entered yet. Ask the Program Leader to enter it in the project details.']]);
        }
        $funder = $this->financials->fundingTotals($project)['funder'];
        $difference = round($funder - $grant, 2);
        if (abs($difference) >= 0.005) {
            $label = ProjectFinancialService::sourceLabels($project)['funder'];
            throw ValidationException::withMessages(['lib' => [
                "The {$label} total (₱" . number_format($funder, 2) . ') must equal the MOA grant amount (₱' . number_format($grant, 2) . '). It is ₱'
                . number_format(abs($difference), 2) . ($difference > 0 ? ' over.' : ' short.'),
            ]]);
        }
    }

    /** The allocated total against the total budget, or null when they match. */
    private function budgetMismatch(Project $project): ?string
    {
        $allocated = $this->financials->fundingTotals($project)['total'];
        $budget = round((float) $project->total_approved_budget, 2);
        $difference = round($allocated - $budget, 2);
        if (abs($difference) < 0.005) {
            return null;
        }

        return 'The allocated total (₱' . number_format($allocated, 2) . ') must equal the total budget (₱' . number_format($budget, 2) . '). It is ₱'
            . number_format(abs($difference), 2) . ($difference > 0 ? ' over.' : ' short.');
    }

    // ---------------------------------------------------------------- decide

    /**
     * Called by ProgramDashboardService::decide inside its transaction, after
     * the approval row is updated. Moves the project's LIB status.
     */
    public function decide(ApprovalRequest $approval, string $decision, ?string $remarks): void
    {
        $project = Project::whereKey($approval->project_id)->lockForUpdate()->first();
        if (! $project) {
            return;
        }
        if ($project->libStatus() !== Project::LIB_SUBMITTED) {
            throw ValidationException::withMessages(['lib' => ['This LIB is no longer waiting for approval.']]);
        }
        $approved = $decision === 'approved';
        $project->update([
            'lib_status' => $approved ? Project::LIB_APPROVED : Project::LIB_RETURNED,
            'lib_decided_at' => now(),
            'lib_return_reason' => $approved ? null : $remarks,
        ]);
    }

    /** Tell the Project Leader (the maker) after the decision is committed. */
    public function notifyDecision(ApprovalRequest $approval, User $actor): void
    {
        $approval->loadMissing('project');
        $approved = $approval->status === 'approved';
        $because = $approval->review_notes ? ($approved ? ' Remarks: ' : ' Reason: ') . $approval->review_notes : '';

        $this->notifyUsers($this->activeUser($approval->requested_by), new WorkflowNotification([
            'kind' => 'lib_approval',
            'event' => $approved ? 'approved' : 'returned',
            'title' => $approved ? 'LIB approved' : 'LIB returned',
            'message' => $approved
                ? "{$actor->name} approved the Line-Item Budget of {$approval->project?->title}. Expenses, purchase requests, payroll and release requests can now be recorded.{$because}"
                : "{$actor->name} returned the Line-Item Budget of {$approval->project?->title} for changes.{$because} Edit the line items and submit it again.",
            'approval_id' => $approval->id,
            'project_id' => $approval->project_id,
            'project' => $approval->project?->title,
            'actor' => $actor->name,
            'reason' => $approval->review_notes,
            'link' => '/budget?project=' . $approval->project_id,
        ]), $actor);
    }

    /** The Program Leader created the project: its Project Leader prepares the LIB. */
    public function notifyPrepare(Project $project, User $leader, User $actor): void
    {
        $this->notifyUsers(collect($leader->is_active ? [$leader] : []), new WorkflowNotification([
            'kind' => 'lib_approval',
            'event' => 'prepare',
            'title' => 'Prepare the LIB',
            'message' => "{$actor->name} created the project {$project->title} with you as Project Leader. Prepare the Line-Item Budget (Form B) and submit it for approval.",
            'approval_id' => null,
            'project_id' => $project->id,
            'project' => $project->title,
            'actor' => $actor->name,
            'reason' => null,
            'link' => '/budget?project=' . $project->id,
        ]), $actor);
    }

    private function notifyProgramLeaders(ApprovalRequest $approval, User $actor, bool $resubmitted): void
    {
        $leaders = User::query()
            ->where('is_active', true)
            ->whereHas('primaryRole', fn ($q) => $q->where('slug', 'program-leader'))
            ->get();

        $this->notifyUsers($leaders, new WorkflowNotification([
            'kind' => 'lib_approval',
            'event' => $resubmitted ? 'resubmitted' : 'requested',
            'title' => $resubmitted ? 'LIB resubmitted' : 'LIB submitted for approval',
            'message' => ($resubmitted
                ? "{$actor->name} edited and resubmitted the Line-Item Budget of {$approval->project?->title}"
                : "{$actor->name} submitted the Line-Item Budget of {$approval->project?->title} for approval")
                . ' (₱' . number_format((float) $approval->amount, 2) . ').',
            'approval_id' => $approval->id,
            'project_id' => $approval->project_id,
            'project' => $approval->project?->title,
            'actor' => $actor->name,
            'reason' => null,
            'link' => '/program-approvals?project=' . $approval->project_id . '&type=lib',
        ]), $actor);
    }

    // ---------------------------------------------------------------- state

    /** The LIB status block for the project pages and the dashboard card. */
    public function state(Project $project, ?User $viewer = null): array
    {
        $status = $project->libStatus();
        $latest = ApprovalRequest::query()
            ->where('project_id', $project->id)->where('type', self::TYPE)
            ->orderByDesc('id')->first();
        $totals = $this->financials->fundingTotals($project);
        $grant = round((float) $project->funding_agency_amount, 2);
        $count = (int) $project->libCategories()->count();
        $isEditor = $viewer ? $viewer->hasRoleOn($project, ['project-leader']) : false;
        $blocker = null;
        if ($count === 0) {
            $blocker = 'Add at least one line item before submitting the LIB.';
        } elseif ($mismatch = $this->budgetMismatch($project)) {
            $blocker = $mismatch;
        } elseif ($grant <= 0) {
            $blocker = 'The MOA grant amount is not entered yet. Ask the Program Leader to enter it in the project details.';
        } elseif (abs($totals['funder'] - $grant) >= 0.005) {
            $blocker = 'The funder total must equal the MOA grant amount.';
        }

        return [
            'status' => $status,
            'status_label' => Project::LIB_STATUS_LABELS[$status] ?? ucfirst($status),
            'approved' => $status === Project::LIB_APPROVED,
            'editable' => $project->libEditable(),
            'submitted_at' => $project->lib_submitted_at?->toIso8601String(),
            'decided_at' => $project->lib_decided_at?->toIso8601String(),
            'return_reason' => $status === Project::LIB_RETURNED ? $project->lib_return_reason : null,
            'line_items' => $count,
            'funder_total' => $totals['funder'],
            'counterpart_total' => $totals['implementing_agency'],
            'total' => $totals['total'],
            'grant' => $grant > 0 ? $grant : null,
            'difference' => $grant > 0 ? round($totals['funder'] - $grant, 2) : null,
            'total_budget' => round((float) $project->total_approved_budget, 2),
            'budget_difference' => round($totals['total'] - (float) $project->total_approved_budget, 2),
            // Submitted / Approved: the grant amount and total budget cannot change (requireMoneyEditable).
            'money_locked' => ! $project->libEditable(),
            'approval_id' => $latest?->id,
            // The viewer is this project's Project Leader and the LIB is Draft / Returned.
            'can_edit' => $isEditor && $project->libEditable(),
            'can_submit' => $isEditor && $project->libEditable() && $blocker === null,
            'submit_blocker' => $blocker,
        ];
    }

    protected function stageLabels(): array
    {
        return Project::LIB_STATUS_LABELS;
    }

    protected function noun(): string
    {
        return 'LIB';
    }
}
