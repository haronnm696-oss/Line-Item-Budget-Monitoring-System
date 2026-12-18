<?php

namespace App\Http\Controllers;

use App\Models\Project;
use App\Models\User;
use Illuminate\Http\Request;
use Illuminate\Notifications\DatabaseNotification;
use Illuminate\Support\Collection;

/** In-app notifications of the signed-in user only. */
class NotificationController extends Controller
{
    public const PER_PAGE = 20;

    /** project id => code, and project id => the user's role slug there (filled per request). */
    private array $codes = [];
    private ?array $myRoles = null;

    /** GET /api/notifications?page= — latest first. */
    public function index(Request $request)
    {
        $page = $request->user()->notifications()->latest()->paginate(self::PER_PAGE);
        $this->loadProjects($request->user(), collect($page->items()));

        return response()->json([
            'notifications' => collect($page->items())->map(fn (DatabaseNotification $n) => $this->row($n))->values(),
            'meta' => [
                'total' => $page->total(),
                'page' => $page->currentPage(),
                'per_page' => $page->perPage(),
                'has_more' => $page->hasMorePages(),
                'unread' => $request->user()->unreadNotifications()->count(),
            ],
        ]);
    }

    public function unreadCount(Request $request)
    {
        return response()->json(['unread' => $request->user()->unreadNotifications()->count()]);
    }

    public function markRead(Request $request, string $id)
    {
        // Only the user's own notifications can be found here (404 otherwise).
        $notification = $request->user()->notifications()->whereKey($id)->firstOrFail();
        $notification->markAsRead();
        $this->loadProjects($request->user(), collect([$notification]));

        return response()->json(['notification' => $this->row($notification->fresh())]);
    }

    public function markAllRead(Request $request)
    {
        $request->user()->unreadNotifications()->update(['read_at' => now()]);

        return response()->json(['unread' => 0]);
    }

    /** Two queries: the codes of the projects named, and the user's roles on them. */
    private function loadProjects(User $user, Collection $notifications): void
    {
        $ids = $notifications
            ->map(fn (DatabaseNotification $n) => (int) (($n->data ?? [])['project_id'] ?? 0))
            ->filter()
            ->unique()
            ->values()
            ->all();

        $this->codes = $ids ? Project::withTrashed()->whereIn('id', $ids)->pluck('code', 'id')->all() : [];
        $this->myRoles = [];
        if ($ids) {
            $accountRole = $user->primaryRole?->slug;
            $user->projectUsers()->whereIn('project_id', $ids)->with('role')->orderBy('id')->get()
                ->groupBy('project_id')
                ->each(function ($rows, $projectId) use ($accountRole) {
                    $slugs = $rows->map(fn ($row) => $row->role?->slug)->filter()->unique()->values()->all();
                    $this->myRoles[(int) $projectId] = User::displayRole($slugs, $accountRole);
                });
        }
    }

    private function row(DatabaseNotification $notification): array
    {
        $data = $notification->data ?? [];
        $projectId = isset($data['project_id']) ? (int) $data['project_id'] : null;
        // The role the user was notified as (stored since multi-project
        // roles), else their current role on that project (older rows).
        $roleSlug = $projectId ? (($data['role'] ?? null) ?: ($this->myRoles[$projectId] ?? null)) : null;

        return [
            'id' => $notification->id,
            'kind' => $data['kind'] ?? null,
            'event' => $data['event'] ?? null,
            'title' => $data['title'] ?? 'Notification',
            'message' => $this->message($data),
            'link' => $data['link'] ?? null,
            // The record it is about, so the bell can open it ({type, id} or null).
            'project_id' => $projectId,
            // Where it comes from, and the workspace (project + role) to open.
            'project_code' => $projectId ? ($this->codes[$projectId] ?? null) : null,
            'role_slug' => $roleSlug,
            'role' => $roleSlug ? (AuthController::SLUG_TO_CODE[$roleSlug] ?? null) : null,
            'record' => $this->record($data),
            'read' => $notification->read_at !== null,
            'created_at' => $notification->created_at?->toIso8601String(),
        ];
    }

    /**
     * The body. Older "New account request" notifications were stored as
     * "New account request: {name}, {college}"; the title already says it,
     * so the prefix is dropped (stored data is unchanged).
     */
    private function message(array $data): string
    {
        $message = (string) ($data['message'] ?? '');
        $prefix = 'New account request: ';
        if (($data['kind'] ?? null) === 'registration' && str_starts_with($message, $prefix)) {
            return substr($message, strlen($prefix));
        }

        return $message;
    }

    private function record(array $data): ?array
    {
        foreach ([
            'expense_id' => 'expense',
            'payroll_batch_id' => 'payroll',
            'purchase_request_id' => 'purchase_request',
            'approval_id' => 'approval',
            // A file added with "Add document" (Documents page).
            'document_id' => 'document',
            // New account request: opens that applicant's Review panel.
            'registration_user_id' => 'registration',
        ] as $field => $type) {
            if (! empty($data[$field])) {
                return ['type' => $type, 'id' => (int) $data[$field]];
            }
        }

        return null;
    }
}
