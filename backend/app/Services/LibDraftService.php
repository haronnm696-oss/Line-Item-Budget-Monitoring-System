<?php

namespace App\Services;

use App\Models\ApprovalRequest;
use App\Models\Expense;
use App\Models\LibCategory;
use App\Models\Payroll;
use App\Models\Project;
use App\Models\ProjectPersonnel;
use App\Models\PurchaseRequest;
use App\Models\PurchaseRequestItem;
use App\Models\User;
use Illuminate\Validation\ValidationException;

/**
 * Removing every line item of a Draft or Returned LIB at once: "Replace the
 * current draft" in the Form B import (FormBImportService) and "Delete all
 * line items" (deleteAll()). Both are possible only while nothing points at
 * the draft's line items or at the project's money: inUse() is that single
 * check, each caller words its own message.
 */
class LibDraftService
{
    /** Why the line items cannot all be removed (inUse()). */
    public const LOCKED = 'locked';
    public const SPENDING = 'spending';
    public const PERSONNEL = 'personnel';
    public const MONEY = 'money';

    public const DELETE_MESSAGES = [
        self::LOCKED => 'The LIB is approved or waiting for approval, so its line items cannot be deleted.',
        self::SPENDING => 'Some line items already have expenses (including deleted ones), payroll or purchase requests, so they cannot all be deleted. Remove line items one by one instead.',
        self::PERSONNEL => 'Personnel are linked to some line items, so they cannot all be deleted. Unlink the personnel first.',
        self::MONEY => 'This project already has fund releases or requests, so its line items cannot all be deleted.',
    ];

    public function __construct(private LibApprovalService $lib, private ProjectFinancialService $financials)
    {
    }

    /**
     * Null when every line item can be removed, else why not (a constant
     * above): the LIB is not Draft / Returned, or something already points
     * at the draft's line items (expenses, deleted ones included, payroll,
     * purchase requests, personnel) or at the project's money (a fund
     * release or other request, a released tranche). Removing the line
     * items would orphan or delete it.
     */
    public function inUse(Project $project): ?string
    {
        if (! $project->libEditable()) {
            return self::LOCKED;
        }
        $ids = $project->libCategories()->pluck('id');
        if ($ids->isNotEmpty() && (
            Expense::withTrashed()->whereIn('lib_category_id', $ids)->exists()
            || Payroll::query()->whereIn('lib_category_id', $ids)->exists()
            || PurchaseRequest::query()->whereIn('lib_category_id', $ids)->exists()
            || PurchaseRequestItem::query()->whereIn('lib_category_id', $ids)->exists()
        )) {
            return self::SPENDING;
        }
        if ($ids->isNotEmpty() && ProjectPersonnel::query()->whereIn('lib_category_id', $ids)->exists()) {
            return self::PERSONNEL;
        }
        $requests = ApprovalRequest::query()->where('project_id', $project->id)->where('type', '!=', LibApprovalService::TYPE)->exists();
        if ($requests || $project->tranches()->get()->contains(fn ($tranche) => $tranche->isReleased())) {
            return self::MONEY;
        }

        return null;
    }

    /** Why "Delete all line items" is not possible, or null when it is. */
    public function deleteBlocker(Project $project): ?string
    {
        $reason = $this->inUse($project);

        return $reason === null ? null : self::DELETE_MESSAGES[$reason];
    }

    /**
     * The "Delete all line items" button for this viewer (GET /lib): shown to
     * the project's Project Leader while the LIB is Draft or Returned and has
     * line items; disabled with the reason when inUse().
     *
     * @return array{shown: bool, allowed: bool, reason: ?string, count: int, total: float}
     */
    public function deleteState(Project $project, ?User $viewer): array
    {
        $count = (int) $project->libCategories()->count();
        $shown = $viewer !== null && $viewer->hasRoleOn($project, ['project-leader'])
            && $project->libEditable() && $count > 0;
        $reason = $shown ? $this->deleteBlocker($project) : null;

        return [
            'shown' => $shown,
            'allowed' => $shown && $reason === null,
            'reason' => $reason,
            'count' => $count,
            'total' => round((float) $project->libCategories()->sum('allocated_amount'), 2),
        ];
    }

    /**
     * Delete every line item of the draft (e.g. the wrong file was
     * imported): the project's Project Leader (403), the LIB Draft or
     * Returned and nothing linked (422 on `lib`), in one transaction with one
     * audit entry listing what was deleted. The LIB is an empty Draft again.
     * Rows only: no table or column changes.
     *
     * @return array{deleted: int, total: float}
     */
    public function deleteAll(Project $project, User $actor): array
    {
        $this->lib->requireEditor($project, $actor);

        return AuditLogger::transaction(function () use ($project, $actor) {
            $locked = Project::whereKey($project->id)->lockForUpdate()->firstOrFail();
            $this->lib->requireEditable($locked);
            if ($blocker = $this->deleteBlocker($locked)) {
                throw ValidationException::withMessages(['lib' => [$blocker]]);
            }
            $items = $locked->libCategories()->orderBy('id')->lockForUpdate()->get();
            if ($items->isEmpty()) {
                throw ValidationException::withMessages(['lib' => ['The LIB has no line items to delete.']]);
            }

            $removed = $items->map(fn (LibCategory $item) => [
                'id' => $item->id,
                'category_type' => $item->category_type,
                'expense_group' => $item->expense_group,
                'line_item_name' => $item->line_item_name,
                'allocated_amount' => round((float) $item->allocated_amount, 2),
            ])->all();
            $total = round((float) $items->sum('allocated_amount'), 2);
            $status = $locked->libStatus();

            LibCategory::query()->whereIn('id', $items->pluck('id'))->delete();
            // An empty Draft again (a Returned LIB is resubmitted through its returned request).
            $locked->update(['lib_status' => Project::LIB_DRAFT]);

            $count = count($removed);
            AuditLogger::write('line_items_cleared', $locked, [
                'lib_status' => $status,
                'line_items' => $removed,
            ], [
                'lib_status' => Project::LIB_DRAFT,
                'line_items_deleted' => $count,
                'allocated_amount' => $total,
            ], $actor, "All {$count} line " . ($count === 1 ? 'item' : 'items') . ' deleted (₱' . number_format($total, 2) . ')');

            return ['deleted' => $count, 'total' => $total];
        });
    }
}
