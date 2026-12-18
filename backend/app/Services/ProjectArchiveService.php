<?php

namespace App\Services;

use App\Models\Project;
use App\Models\User;
use Illuminate\Validation\ValidationException;

/**
 * Archive and restore a project (Program Leader only).
 *
 * Only a Completed or Terminated project can be archived (never Ongoing or
 * any other running status), and only when nothing is still pending on it,
 * because an archived project is read-only: nothing could be decided.
 * An archived project leaves the active lists, the workspace switcher and
 * the dashboards, but stays in the Program Leader's "Archived" filter, the
 * reports, its List of disbursements and the audit log. Every write to it
 * is refused (EnsureProjectWritable) until it is restored.
 *
 * Projects are never deleted (Project::booted refuses a project with any
 * financial record). Archive and restore each write one audit entry.
 */
class ProjectArchiveService
{
    public function __construct(private ProjectLifecycleService $lifecycle)
    {
    }

    /** The project page's Archive / Restore actions. */
    public function state(Project $project): array
    {
        $project->loadMissing('archivedBy:id,name');

        return [
            'archived' => $project->isArchived(),
            'archived_at' => $project->archived_at?->toIso8601String(),
            'archived_by' => $project->archivedBy?->name,
            'can_archive' => $this->archiveBlocker($project) === null,
            // Why Archive is not offered (null when it is, or when already archived).
            'archive_blocker' => $project->isArchived() ? null : $this->archiveBlocker($project),
            'can_restore' => $project->isArchived(),
            // What the Archive / Restore confirmation summarises ("how many records").
            'records' => $this->recordCounts($project),
        ];
    }

    /**
     * The project's records by kind (none is deleted by archiving; they all
     * become read-only), plus their total.
     *
     * @return array{line_items: int, releases: int, expenses: int, payroll: int, purchase_requests: int, budget_requests: int, liquidations: int, documents: int, total: int}
     */
    public function recordCounts(Project $project): array
    {
        $counts = [
            'line_items' => $project->libCategories()->count(),
            'releases' => $project->tranches()->count(),
            'expenses' => $project->expenses()->count(),
            'payroll' => $project->payrollBatches()->count(),
            'purchase_requests' => $project->purchaseRequests()->count(),
            'budget_requests' => $project->approvalRequests()->count(),
            'liquidations' => $project->liquidations()->count(),
            'documents' => $project->documents()->count(),
        ];

        return $counts + ['total' => array_sum($counts)];
    }

    /** Null when the project can be archived, else the reason it cannot. */
    public function archiveBlocker(Project $project): ?string
    {
        if ($project->isArchived()) {
            return 'This project is already archived.';
        }
        $status = $project->lifecycleStatus();
        if (! in_array($status, Project::CLOSED_STATUSES, true)) {
            return 'Only a completed or terminated project can be archived. This project is '
                . strtolower(Project::statusLabel($status)) . '.';
        }
        $pending = array_sum($this->lifecycle->pendingCounts($project));
        if ($pending > 0) {
            return 'This project still has ' . $pending . ' pending request' . ($pending === 1 ? '' : 's')
                . '. Decide or cancel ' . ($pending === 1 ? 'it' : 'them') . ' before archiving: an archived project is read-only.';
        }

        return null;
    }

    public function archive(Project $project, string $reason, User $actor): Project
    {
        return AuditLogger::transaction(function () use ($project, $reason, $actor) {
            $locked = Project::query()->whereKey($project->id)->lockForUpdate()->firstOrFail();
            $blocker = $this->archiveBlocker($locked);
            if ($blocker !== null) {
                throw ValidationException::withMessages(['project' => [$blocker]]);
            }

            $locked->archived_at = now();
            $locked->archived_by = $actor->id;
            $locked->save();
            $locked->refresh();

            AuditLogger::write('project_archived', $locked, ['archived' => 'No'], [
                'archived' => 'Yes',
                'status' => Project::statusLabel($locked->lifecycleStatus()),
            ], $actor, trim($reason) === '' ? null : trim($reason));

            return $locked;
        });
    }

    public function restore(Project $project, string $reason, User $actor): Project
    {
        return AuditLogger::transaction(function () use ($project, $reason, $actor) {
            $locked = Project::query()->whereKey($project->id)->lockForUpdate()->firstOrFail();
            if (! $locked->isArchived()) {
                throw ValidationException::withMessages(['project' => ['This project is not archived.']]);
            }

            $archivedAt = $locked->archived_at?->toDateTimeString();
            $locked->archived_at = null;
            $locked->archived_by = null;
            $locked->save();
            $locked->refresh();

            AuditLogger::write('project_restored', $locked, ['archived' => 'Yes', 'archived_at' => $archivedAt], [
                'archived' => 'No',
                'status' => Project::statusLabel($locked->lifecycleStatus()),
            ], $actor, trim($reason) === '' ? null : trim($reason));

            return $locked;
        });
    }
}
