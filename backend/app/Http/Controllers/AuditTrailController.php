<?php

namespace App\Http\Controllers;

use App\Rules\DateInRange;
use App\Models\AuditTrail;
use App\Models\Project;
use App\Models\ProjectTranche;
use App\Support\AuditSearch;
use App\Support\ReleaseWording;
use Illuminate\Http\Request;

/**
 * Read-only feed for the Audit log page (/audit). Entries are written by
 * the application and seeders; this controller never mutates them.
 * `q` searches all entries in the user's scope (AuditSearch).
 */
class AuditTrailController extends Controller
{
    public function index(Request $request)
    {
        $user = $request->user();
        // Per project role: the Program Leader sees every entry; otherwise
        // only the projects where the user is Project Leader or Finance/Admin
        // (a Researcher on another project does not see that project's log).
        $auditProjectIds = $user->isProgramLeader()
            ? null
            : array_values(array_unique(array_merge($user->projectIdsAs('project-leader'), $user->projectIdsAs('finance-admin'))));

        abort_if(
            $auditProjectIds === [],
            403,
            'You do not have permission to view the audit log.'
        );

        $validated = $request->validate([
            'q' => ['nullable', 'string', 'max:100'],
            'action' => ['nullable', 'string', 'max:50'],
            'date' => ['bail', 'nullable', new DateInRange(), 'date'],
            'record_type' => ['nullable', 'string', 'max:100'],
            'from' => ['bail', 'nullable', new DateInRange(), 'date'],
            'to' => ['bail', 'nullable', new DateInRange(), 'date'],
            'flagged' => ['nullable', 'boolean'],
            'project_id' => ['nullable', 'integer'],
        ]);

        // Project scoping: outside the Program Leader, only entries of the
        // projects where the user holds Project Leader or Finance/Admin.
        $projectIds = $auditProjectIds;
        if (($validated['project_id'] ?? null) && $projectIds !== null && ! in_array((int) $validated['project_id'], $projectIds, true)) {
            abort(403, 'You are not assigned to this project.');
        }

        $query = AuditTrail::with('user')
            ->when($projectIds !== null, fn ($q) => $q->whereIn('project_id', $projectIds));
        AuditSearch::apply($query, $validated['q'] ?? null);
        $from = $validated['from'] ?? null;
        $to = $validated['to'] ?? null;

        if ($validated['action'] ?? null) {
            $query->where('action', $validated['action']);
        }
        if ($validated['date'] ?? null) {
            $query->whereDate('created_at', $validated['date']);
        }
        if ($from && $to) {
            $query->whereBetween('created_at', [$from . ' 00:00:00', $to . ' 23:59:59']);
        } elseif ($from) {
            $query->where('created_at', '>=', $from . ' 00:00:00');
        } elseif ($to) {
            $query->where('created_at', '<=', $to . ' 23:59:59');
        }
        if ($validated['record_type'] ?? null) {
            $query->where('model_type', $validated['record_type']);
        }
        if ($validated['project_id'] ?? null) {
            // The project record itself, plus any record whose logged values
            // carry its project_id (same rule as the project detail activity).
            $projectId = (int) $validated['project_id'];
            $query->where(function ($query) use ($projectId) {
                $query->where(function ($own) use ($projectId) {
                    $own->where('model_type', 'Project')->where('model_id', $projectId);
                })
                    ->orWhere('new_values->project_id', $projectId)
                    ->orWhere('old_values->project_id', $projectId);
            });
        }
        if (! empty($validated['flagged'])) {
            $query->where(function ($query) {
                $query->whereIn('action', ['rejected', 'budget_changed'])
                    ->orWhereNotNull('reason');
            });
        }

        $rows = $query
            ->orderByDesc('created_at')
            ->orderByDesc('id')
            ->limit(1000)
            ->get()
            ->map(fn (AuditTrail $entry) => $this->row($entry))
            ->values();

        return response()->json($rows);
    }

    private function row(AuditTrail $entry): array
    {
        $new = $entry->new_values ?? [];
        $old = $entry->old_values ?? [];
        $projectId = $new['project_id'] ?? $old['project_id'] ?? null;
        $project = $projectId !== null ? Project::find($projectId) : null;

        return [
            'id' => $entry->id,
            'user' => $entry->user?->name ?? 'System',
            'action' => $entry->action,
            'record' => $this->recordLabel($entry, $new, $old),
            'recordType' => $entry->model_type,
            'change' => $this->changeSummary($entry->action, $old, $new, $entry->reason),
            'ip' => $entry->ip_address ?: '—',
            'date' => $entry->created_at?->toDateString(),
            'ts' => $entry->created_at?->format('M j, Y g:i A'),
            // ISO time for the short "Nov 26, 10:55 AM" display (Philippine time on screen).
            'created_at' => $entry->created_at?->toIso8601String(),
            'project' => $projectId === null ? null : ($project?->title ?? 'Project #' . $projectId),
            'project_code' => $project?->code,
        ];
    }

    private function recordLabel(AuditTrail $entry, array $new, array $old): string
    {
        $type = $entry->model_type;
        $label = $new['title']
            ?? $new['name']
            ?? $new['line_item_name']
            ?? $new['description']
            ?? $new['reference_no']
            ?? null;

        if ($type === 'LibCategory') {
            $label = 'Line item: ' . ($new['line_item_name'] ?? $old['line_item_name'] ?? 'Uncategorized');
        } elseif ($type === 'ApprovalRequest') {
            $label = 'Approval: ' . ($new['title'] ?? 'Request');
        } elseif ($type === 'Expense') {
            $label = 'Expense: ' . ($new['description'] ?? 'Expense');
        } elseif ($type === 'ProjectTranche') {
            // Users read "Release N" (its stored number), not the stored name.
            $label = ProjectTranche::find($entry->model_id)?->releaseLabel() ?? 'Deleted release';
        } elseif ($type === 'User') {
            $label = $new['name'] ?? $old['name'] ?? 'User';
        } elseif ($type === 'Project') {
            $label = $new['title'] ?? $old['title'] ?? 'Project';
        }

        $noun = $type === 'ProjectTranche' ? 'Release' : $type;
        // Old titles name a release by an old number; show its stored one.
        $trancheId = $new['project_tranche_id'] ?? $old['project_tranche_id'] ?? null;
        $release = is_numeric($trancheId) ? ProjectTranche::find((int) $trancheId) : null;

        return $noun . ' #' . $entry->model_id
            . ($label ? ' — ' . ReleaseWording::apply($label, $release) : '');
    }

    private function changeSummary(string $action, array $old, array $new, ?string $reason = null): string
    {
        if ($action === 'created') {
            return 'Record created';
        }

        if ($action === 'requested') {
            return $new['title'] ?? 'Request submitted';
        }

        if ($action === 'budget_changed') {
            $summary = $reason ?? $new['reason'] ?? 'Budget allocation changed';

            return isset($old['total_approved_budget'], $new['total_approved_budget'])
                ? $summary . ' (' . $old['total_approved_budget'] . ' → ' . $new['total_approved_budget'] . ')'
                : $summary;
        }

        $changes = [];
        foreach ($new as $key => $value) {
            if (in_array($key, ['updated_at', 'created_at', 'password', 'remember_token'], true)) {
                continue;
            }
            if (! array_key_exists($key, $old) || $old[$key] !== $value) {
                $changes[] = $key . ': ' . $this->stringify($value);
            }
        }

        if ($reason) {
            $changes[] = 'reason: ' . $reason;
        }

        return $changes ? implode('; ', array_slice($changes, 0, 4)) : ucfirst($action) . ' recorded';
    }

    private function stringify(mixed $value): string
    {
        if (is_array($value) || is_object($value)) {
            return json_encode($value, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) ?: '—';
        }

        if (is_bool($value)) {
            return $value ? 'true' : 'false';
        }

        return (string) ($value ?? '—');
    }
}
