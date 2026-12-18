<?php

namespace App\Services;

use App\Http\Controllers\DocumentController;
use App\Models\ApprovalRequest;
use App\Models\LibCategory;
use App\Models\Liquidation;
use App\Models\Project;
use App\Models\ProjectTranche;
use App\Models\User;
use App\Notifications\WorkflowNotification;
use App\Services\Concerns\RunsWorkflow;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

/**
 * Budget requests from a project's Project Leader to the Program Leader:
 * fund release (a tranche), realignment (from one line item to another) and
 * liquidation (with documents). Each becomes a pending ApprovalRequest on
 * the Program Leader Approvals page. The Program Leader is notified on
 * create; the requester on the decision (see notifyDecision()).
 *
 * The Program Leader approves or returns (with a reason). A returned
 * request goes back to its maker, who edits and resubmits it (pending
 * again, same row) or withdraws it. A returned or withdrawn fund release no
 * longer holds its tranche (only pending requests do).
 */
class BudgetRequestService
{
    use RunsWorkflow;

    /** API type -> stored approval_requests.type */
    public const TYPES = [
        'fund_release' => 'disbursement',
        'realignment' => 'budget_realignment',
        'liquidation' => 'liquidation',
    ];

    public const LIQUIDATION_RELEASE_REQUIRED = 'Choose the release this liquidation is for.';

    public const NOTHING_RELEASED = 'Nothing has been released yet, so there is nothing to liquidate.';

    public function __construct(private ProjectFinancialService $financials)
    {
    }

    /** @param UploadedFile[] $files */
    public function create(Project $project, array $data, array $files, User $actor): ApprovalRequest
    {
        $this->requireRole($project, $actor, ['project-leader'], 'Only the Project Leader of this project can create budget requests.');

        $type = self::TYPES[$data['type']];
        // Fund releases and realignments act on the approved LIB.
        if ($type === 'disbursement') {
            app(LibApprovalService::class)->requireApproved($project, 'Fund release requests');
        } elseif ($type === 'budget_realignment') {
            app(LibApprovalService::class)->requireApproved($project, 'Realignment requests');
        }
        $this->requireLifecycleAllows($project, $type);
        $attributes = match ($type) {
            'disbursement' => $this->fundRelease($project, $data),
            'budget_realignment' => $this->realignment($project, $data),
            'liquidation' => $this->liquidation($project, $data, $files),
        };

        $approval = AuditLogger::transaction(function () use ($project, $data, $files, $actor, $type, $attributes) {
            $approval = ApprovalRequest::create(array_merge([
                'project_id' => $project->id,
                'type' => $type,
                'description' => $data['description'] ?? null,
                'justification' => trim((string) ($data['justification'] ?? '')),
                'requested_by' => $actor->id,
                'status' => 'pending',
            ], $attributes));

            AuditLogger::write('requested', $approval, [], $approval->only([
                'project_id', 'type', 'title', 'amount', 'payload', 'project_tranche_id', 'justification', 'status',
            ]), $actor);

            foreach ($files as $file) {
                DocumentController::attach($approval, $file, $data['document_type'] ?? 'receipt', $actor);
            }

            return $approval;
        });

        $this->notifyProgramLeaders($approval->fresh(['project']), $actor);

        return $approval->fresh(['requestedBy', 'documents']);
    }

    /** Tell the requester the Program Leader's decision (after it is committed). */
    public function notifyDecision(ApprovalRequest $approval, User $actor): void
    {
        // Only budget requests (payroll escalations notify through PayrollService).
        if (! in_array($approval->type, self::TYPES, true)) {
            return;
        }
        $approval->loadMissing('project');
        $approved = $approval->status === 'approved';
        $because = $approval->review_notes ? ($approved ? ' Remarks: ' : ' Reason: ') . $approval->review_notes : '';

        $this->notifyUsers($this->activeUser($approval->requested_by), new WorkflowNotification([
            'kind' => 'budget_request',
            'event' => $approved ? 'approved' : 'returned',
            'title' => $approved ? 'Budget request approved' : 'Budget request returned',
            'message' => $approved
                ? "{$actor->name} approved your {$approval->typeLabel()} request: {$approval->displayTitle()}.{$because}"
                : "{$actor->name} returned your {$approval->typeLabel()} request for changes: {$approval->displayTitle()}.{$because} Edit and resubmit it, or withdraw it, from Project requests.",
            'approval_id' => $approval->id,
            'project_id' => $approval->project_id,
            'project' => $approval->project?->title,
            'actor' => $actor->name,
            'reason' => $approval->review_notes,
            'link' => '/my-requests?project=' . $approval->project_id . '&request=' . $approval->id,
            'email' => true,
        ]), $actor);
    }

    /**
     * Edit a returned request and send it back to the Program Leader (same
     * row, pending again). The type stays; the other fields are checked as
     * on create. $removeDocumentIds are the maker's documents to delete;
     * $files are added. One audit entry ("resubmitted") on the request, one
     * notification per Program Leader.
     *
     * @param UploadedFile[] $files
     * @param int[] $removeDocumentIds
     */
    public function resubmit(ApprovalRequest $approval, array $data, array $files, array $removeDocumentIds, User $actor): ApprovalRequest
    {
        $this->requireBudgetRequest($approval);
        $this->requireMaker($approval, $actor, 'Only the person who made this request can edit and resubmit it.');
        $this->requireRole($approval->project, $actor, ['project-leader'], 'Only the Project Leader of this project can resubmit budget requests.');
        $this->requireReturned($approval, 'resubmitted');

        $project = $approval->project;
        $this->requireLifecycleAllows($project, $approval->type);
        $removeDocumentIds = array_values(array_unique(array_map('intval', $removeDocumentIds)));
        $remove = $approval->documents()->whereIn('id', $removeDocumentIds)->get();
        if ($remove->count() !== count($removeDocumentIds)) {
            throw ValidationException::withMessages(['remove_document_ids' => ['Choose documents of this request.']]);
        }
        if ($remove->contains(fn ($doc) => (int) $doc->uploaded_by !== (int) $actor->id)) {
            throw ValidationException::withMessages(['remove_document_ids' => ['You can only remove documents you uploaded.']]);
        }
        $kept = $approval->documents()->count() - $remove->count();

        $attributes = match ($approval->type) {
            'disbursement' => $this->fundRelease($project, $data),
            'budget_realignment' => $this->realignment($project, $data, $approval->id),
            'liquidation' => $this->liquidation($project, $data, $files, $kept, $approval),
        };

        $removed = AuditLogger::transaction(function () use ($approval, $data, $files, $remove, $actor, $attributes) {
            $locked = $this->lockRecord($approval);
            $this->requireReturned($locked, 'resubmitted');
            $fields = ['title', 'amount', 'payload', 'project_tranche_id', 'description', 'justification', 'status', 'review_notes', 'last_return_reason'];
            $old = $locked->only($fields);

            $locked->update(array_merge([
                'payload' => null,
                'project_tranche_id' => null,
            ], $attributes, [
                'description' => array_key_exists('description', $data) ? $data['description'] : $locked->description,
                'justification' => trim((string) ($data['justification'] ?? '')),
                'status' => 'pending',
                'last_return_reason' => $locked->review_notes,
                'review_notes' => null,
                'reviewed_by' => null,
                'reviewed_by_name' => null,
                'reviewed_by_role' => null,
                'reviewed_at' => null,
                'resubmitted_at' => now(),
            ]));
            $locked->liquidation?->update(['status' => 'pending', 'reviewed_by' => null, 'reviewed_at' => null, 'remarks' => null]);

            foreach ($remove as $document) {
                DocumentController::detach($document, $locked, $actor);
            }
            foreach ($files as $file) {
                DocumentController::attach($locked, $file, $data['document_type'] ?? ($locked->type === 'liquidation' ? 'receipt' : 'other'), $actor);
            }

            AuditLogger::write('resubmitted', $locked, $old, $locked->fresh()->only($fields), $actor);

            return $remove;
        });
        DocumentController::deleteFiles($removed);

        $this->notifyProgramLeaders($approval->fresh(['project']), $actor, true);

        return $approval->fresh(['requestedBy', 'documents']);
    }

    /** The maker closes a returned request without resubmitting it. One audit entry. */
    public function withdraw(ApprovalRequest $approval, ?string $reason, User $actor): ApprovalRequest
    {
        $this->requireBudgetRequest($approval);
        $this->requireMaker($approval, $actor, 'Only the person who made this request can withdraw it.');
        $this->requireReturned($approval, 'withdrawn');

        return AuditLogger::transaction(function () use ($approval, $reason, $actor) {
            $locked = $this->lockRecord($approval);
            $this->requireReturned($locked, 'withdrawn');
            $locked->update(['withdrawn_at' => now(), 'withdrawn_by' => $actor->id]);
            AuditLogger::write('withdrawn', $locked, ['withdrawn_at' => null, 'withdrawn_by' => null], $locked->fresh()->only(['withdrawn_at', 'withdrawn_by']), $actor, trim((string) $reason) ?: null);

            return $locked->fresh(['requestedBy', 'documents']);
        });
    }

    // ---------------------------------------------------------------- types

    private function fundRelease(Project $project, array $data): array
    {
        $tranche = ProjectTranche::query()->where('project_id', $project->id)->find($data['project_tranche_id'] ?? 0);
        if (! $tranche) {
            throw ValidationException::withMessages(['project_tranche_id' => ['Choose a release of this project.']]);
        }
        if ($tranche->status === 'released') {
            throw ValidationException::withMessages(['project_tranche_id' => ['The funds for this release have already been released.']]);
        }
        // Releases go out in order: only the next unreleased one.
        ProjectTranche::requireNextToRelease($tranche);
        $pending = ApprovalRequest::query()
            ->where('project_tranche_id', $tranche->id)->where('type', 'disbursement')->where('status', 'pending')
            ->exists();
        if ($pending) {
            throw ValidationException::withMessages(['project_tranche_id' => ['This release already has a pending fund release request.']]);
        }

        return [
            'project_tranche_id' => $tranche->id,
            // Stored for the record; users read displayTitle() ("Release 2").
            'title' => 'Fund release: ' . $tranche->releaseLabel(),
            'amount' => $tranche->amount,
        ];
    }

    /** $exceptId: the request being resubmitted (its own amount is not held twice). */
    private function realignment(Project $project, array $data, ?int $exceptId = null): array
    {
        $from = LibCategory::query()->where('project_id', $project->id)->find($data['from_lib_category_id'] ?? 0);
        $to = LibCategory::query()->where('project_id', $project->id)->find($data['to_lib_category_id'] ?? 0);
        if (! $from || ! $to) {
            throw ValidationException::withMessages(['from_lib_category_id' => ['Choose two line items of this project.']]);
        }
        if ($from->id === $to->id) {
            throw ValidationException::withMessages(['to_lib_category_id' => ['The source and destination line items must be different.']]);
        }

        $amount = round((float) $data['amount'], 2);
        // Money moves within one funding source: funder share to funder
        // share, or counterpart to counterpart.
        $source = ProjectFinancialService::source($data['funding_source'] ?? null);
        $balance = $this->financials->sourceBalance($project, $from->id, $source);
        // Other pending realignments out of the same line item and source
        // already claim part of it.
        $held = self::pendingRealignmentTotal($project, $from->id, $source, $exceptId);
        $available = round(($balance['available'] ?? 0.0) - $held, 2);
        if ($amount > $available) {
            $labels = ProjectFinancialService::sourceLabels($project);
            $share = ! ($balance['has_counterpart'] ?? false) ? '' : ' (' . ($source === LibCategory::SOURCE_COUNTERPART ? $labels['implementing_agency'] . ' counterpart' : $labels['funder'] . ' share') . ')';
            $pending = $held > 0 ? ', after ₱' . number_format($held, 2) . ' held by other pending realignment requests' : '';
            throw ValidationException::withMessages([
                'amount' => ['The source line item has only ₱' . number_format(max($available, 0), 2) . ' available' . $share . $pending . '.'],
            ]);
        }

        return [
            'title' => 'Realignment: ' . $from->line_item_name . ' → ' . $to->line_item_name,
            'amount' => $amount,
            'payload' => [
                'from_lib_category_id' => $from->id,
                'to_lib_category_id' => $to->id,
                'amount' => $amount,
                'funding_source' => $source,
            ],
        ];
    }

    /**
     * $current: the request being resubmitted (it does not count as another
     * liquidation of its own release).
     */
    private function liquidation(Project $project, array $data, array $files, int $keptDocuments = 0, ?ApprovalRequest $current = null): array
    {
        if ($files === [] && $keptDocuments === 0) {
            throw ValidationException::withMessages(['files' => ['Attach at least one supporting document.']]);
        }

        $trancheId = $data['project_tranche_id'] ?? null;
        // A liquidation accounts for released money: nothing released, nothing to liquidate.
        if (! ProjectTranche::query()->where('project_id', $project->id)->where('status', 'released')->exists()) {
            throw ValidationException::withMessages(['project_tranche_id' => [self::NOTHING_RELEASED]]);
        }
        // So a liquidation always names the release it liquidates.
        if (! $trancheId) {
            throw ValidationException::withMessages(['project_tranche_id' => [self::LIQUIDATION_RELEASE_REQUIRED]]);
        }
        $amount = round((float) $data['amount'], 2);

        $tranche = ProjectTranche::query()->where('project_id', $project->id)->find($trancheId);
        if (! $tranche) {
            throw ValidationException::withMessages(['project_tranche_id' => ['Choose a release of this project.']]);
        }
        // Only money that was actually released can be liquidated.
        if ($tranche->status !== 'released') {
            throw ValidationException::withMessages(['project_tranche_id' => [
                $tranche->releaseLabel() . ' has not been released yet; only a released release can be liquidated.',
            ]]);
        }
        if ($this->hasOpenLiquidation($tranche, $current)) {
            throw ValidationException::withMessages(['project_tranche_id' => [
                $tranche->releaseLabel() . ' already has a pending or approved liquidation.',
            ]]);
        }
        if ($amount > round((float) $tranche->amount, 2)) {
            throw ValidationException::withMessages(['amount' => [
                'The liquidation amount cannot be more than ' . $tranche->releaseLabel() . ' (₱' . number_format((float) $tranche->amount, 2) . ').',
            ]]);
        }

        return [
            'project_tranche_id' => $trancheId,
            'title' => trim((string) ($data['title'] ?? '')) ?: 'Liquidation',
            'amount' => $amount,
        ];
    }

    /**
     * A pending or approved liquidation of this release: a liquidation
     * request, or a liquidation record. Returned and withdrawn ones do not
     * count, nor does $current (and its own liquidation record).
     */
    private function hasOpenLiquidation(ProjectTranche $tranche, ?ApprovalRequest $current): bool
    {
        $request = ApprovalRequest::query()
            ->where('type', 'liquidation')
            ->where('project_tranche_id', $tranche->id)
            ->whereIn('status', ['pending', 'approved'])
            ->when($current, fn ($q) => $q->whereKeyNot($current->id))
            ->exists();
        if ($request) {
            return true;
        }

        return Liquidation::query()
            ->where('project_tranche_id', $tranche->id)
            ->whereIn('status', ['pending', 'approved'])
            ->when($current?->liquidation_id, fn ($q, $id) => $q->whereKeyNot($id))
            ->exists();
    }

    /**
     * Liquidation status per release of the project: "approved" or "pending"
     * from liquidation requests and older liquidation records with that
     * status (the same ones hasOpenLiquidation() counts); releases with
     * neither are left out. One query for every release (UNION ALL).
     *
     * @return array<int, string>  release id => "approved" | "pending"
     */
    public static function liquidationStatuses(Project $project): array
    {
        $requests = DB::table('approval_requests')
            ->select('project_tranche_id', 'status')
            ->where('project_id', $project->id)
            ->where('type', 'liquidation')
            ->whereNotNull('project_tranche_id')
            ->whereIn('status', ['pending', 'approved']);

        $rows = DB::table('liquidations')
            ->select('project_tranche_id', 'status')
            ->where('project_id', $project->id)
            ->whereNotNull('project_tranche_id')
            ->whereIn('status', ['pending', 'approved'])
            ->unionAll($requests)
            ->get();

        $statuses = [];
        foreach ($rows as $row) {
            $id = (int) $row->project_tranche_id;
            // Approved wins over pending.
            if (($statuses[$id] ?? null) !== 'approved') {
                $statuses[$id] = $row->status;
            }
        }

        return $statuses;
    }

    /**
     * Money held by pending realignment requests out of one line item and
     * funding source (older requests without a source moved funder money).
     * $exceptId is left out.
     */
    public static function pendingRealignmentTotal(Project $project, int $fromId, string $source, ?int $exceptId = null): float
    {
        return round((float) ApprovalRequest::query()
            ->where('project_id', $project->id)
            ->where('type', 'budget_realignment')
            ->where('status', 'pending')
            ->when($exceptId, fn ($q) => $q->whereKeyNot($exceptId))
            ->get(['id', 'payload', 'amount'])
            ->filter(function (ApprovalRequest $request) use ($fromId, $source) {
                $payload = $request->payload ?? [];

                return (int) ($payload['from_lib_category_id'] ?? 0) === $fromId
                    && ProjectFinancialService::source($payload['funding_source'] ?? null) === $source;
            })
            ->sum(fn (ApprovalRequest $request) => (float) (($request->payload ?? [])['amount'] ?? $request->amount ?? 0)), 2);
    }

    // ---------------------------------------------------------------- helpers

    /**
     * Fund releases and realignments are new spending: refused once the
     * project is For closeout, Completed or Terminated. Liquidation stays
     * allowed while For closeout or Terminated (ProjectLifecycleService).
     */
    private function requireLifecycleAllows(Project $project, string $type): void
    {
        $lifecycle = app(ProjectLifecycleService::class);
        if ($type === 'liquidation') {
            $lifecycle->requireOpenForLiquidation($project);
        } else {
            $lifecycle->requireOpenForSpending($project);
        }
    }

    private function requireBudgetRequest(ApprovalRequest $approval): void
    {
        abort_unless(in_array($approval->type, self::TYPES, true), 404, 'Budget request not found.');
    }

    private function requireMaker(ApprovalRequest $approval, User $actor, string $message): void
    {
        abort_unless((int) $approval->requested_by === (int) $actor->id, 403, $message);
    }

    private function requireReturned(ApprovalRequest $approval, string $verb): void
    {
        if (! $approval->isReturned()) {
            $label = strtolower($approval->statusLabel());
            throw ValidationException::withMessages([
                'status' => ["This budget request cannot be {$verb} while it is {$label}."],
            ]);
        }
    }

    private function notifyProgramLeaders(ApprovalRequest $approval, User $actor, bool $resubmitted = false): void
    {
        $leaders = User::query()
            ->where('is_active', true)
            ->whereHas('primaryRole', fn ($q) => $q->where('slug', 'program-leader'))
            ->get();
        $amount = $approval->amount !== null ? ' (₱' . number_format((float) $approval->amount, 2) . ')' : '';

        $this->notifyUsers($leaders, new WorkflowNotification([
            'kind' => 'budget_request',
            'event' => $resubmitted ? 'resubmitted' : 'requested',
            'title' => $resubmitted ? 'Budget request resubmitted' : 'New budget request',
            'message' => $resubmitted
                ? "{$actor->name} edited and resubmitted a returned {$approval->typeLabel()} for {$approval->project?->title}: {$approval->displayTitle()}{$amount}."
                : "{$actor->name} requested a {$approval->typeLabel()} for {$approval->project?->title}: {$approval->displayTitle()}{$amount}.",
            'approval_id' => $approval->id,
            'project_id' => $approval->project_id,
            'project' => $approval->project?->title,
            'actor' => $actor->name,
            'reason' => null,
            'link' => '/program-approvals?project=' . $approval->project_id,
            'email' => true,
        ]), $actor);
    }

    protected function stageLabels(): array
    {
        return [];
    }

    protected function noun(): string
    {
        return 'budget request';
    }
}
