<?php

namespace App\Services;

use App\Http\Controllers\AuthController;
use App\Models\AuditTrail;
use App\Models\Project;
use App\Models\ProjectUser;
use App\Models\Role;
use App\Models\User;
use App\Notifications\AccountApprovedNotification;
use App\Notifications\AccountRejectedNotification;
use App\Notifications\AccountSetupNotification;
use App\Notifications\EmailChangedNotification;
use App\Notifications\ProgramLeaderTransferredNotification;
use App\Support\Paging;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Notification;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

class ProgramUserService
{
    /** Roles that can be assigned inside a project (one per person per project). */
    public const PROJECT_ROLES = [
        'project-leader',
        'research-assistant',
        'researcher',
        'finance-admin',
    ];

    /** Every account role (directory filter and labels). */
    public const ACCOUNT_ROLES = [
        'program-leader',
        'project-leader',
        'research-assistant',
        'researcher',
        'finance-admin',
    ];

    /**
     * Roles that can be given through registration approval, Add user or a
     * role change. The system has one Program Leader: that role moves only
     * through transferProgramLeader().
     */
    public const ASSIGNABLE_ROLES = [
        'project-leader',
        'research-assistant',
        'researcher',
        'finance-admin',
    ];

    public const PROGRAM_LEADER_NOT_ASSIGNABLE = 'The Program Leader role cannot be assigned. The current Program Leader hands it over with "Transfer Program Leader role".';

    public const ROLE_LABELS = [
        'program-leader' => 'Program Leader',
        'project-leader' => 'Project Leader',
        'research-assistant' => 'Research Assistant',
        'researcher' => 'Researcher',
        'finance-admin' => 'Finance/Admin Staff',
    ];

    public function pendingRegistrations(): Collection
    {
        return User::query()
            ->whereNull('role_id')
            ->whereNull('registration_rejected_at')
            ->with('requestedRole')
            ->orderBy('created_at')
            ->get()
            ->map(fn (User $user) => $this->pendingPayload($user))
            ->values();
    }

    /**
     * Approve (with the account role and, optionally, project assignments)
     * or reject a pending registration. Approval is ONE transaction: if any
     * assignment row breaks a rule, nothing is saved and the error names the
     * row (assignments.N.project_id). One audit entry either way; the
     * applicant is emailed after the commit (a mailer failure is only logged).
     *
     * @param array<int, array{project_id: int|string, role: string}> $assignments
     */
    public function decideRegistration(
        User $user,
        string $decision,
        ?string $roleSlug,
        ?string $remarks,
        User $actor,
        array $assignments = []
    ): User {
        if ($decision === 'rejected' && trim((string) $remarks) === '') {
            throw ValidationException::withMessages(['remarks' => 'A reason for rejection is required.']);
        }

        // The applicant chose their role on Create account: approval uses it
        // (the role can be changed later from Manage). Older requests have
        // none, so the Program Leader still chooses one ($roleSlug).
        if ($decision === 'approved') {
            $roleSlug = $this->approvalRole($user, $roleSlug);
        }

        if ($decision === 'approved' && $roleSlug === 'program-leader') {
            throw ValidationException::withMessages(['role' => self::PROGRAM_LEADER_NOT_ASSIGNABLE]);
        }

        if ($decision === 'approved' && ! in_array($roleSlug, self::ASSIGNABLE_ROLES, true)) {
            throw ValidationException::withMessages(['role' => 'Choose a valid role for this account.']);
        }

        $assignments = $decision === 'approved' ? array_values($assignments) : [];

        if ($roleSlug === 'program-leader' && $assignments !== []) {
            throw ValidationException::withMessages([
                'assignments' => 'A Program Leader oversees every project; remove the project rows.',
            ]);
        }

        // A Project Leader leads one project: one row at most. Each row is
        // still checked below (no other leader, one active project).
        ProjectLeaderRule::ensureOneProject((string) $roleSlug, $assignments);

        // Resolve every row up front; a second row for the same project is
        // named here (one person, one role per project).
        $rows = [];
        $seen = [];
        foreach ($assignments as $index => $row) {
            $project = Project::find($row['project_id'] ?? null);
            if (! $project) {
                throw ValidationException::withMessages(["assignments.$index.project_id" => 'Choose a project.']);
            }
            if (isset($seen[$project->id])) {
                throw ValidationException::withMessages([
                    "assignments.$index.project_id" => 'This project is already in another row. One person has one role per project.',
                ]);
            }
            // A new account joins active projects only (not completed or terminated).
            if (! ProjectLeaderRule::isActive($project)) {
                throw ValidationException::withMessages([
                    "assignments.$index.project_id" => $project->title . ' is ' . strtolower(Project::statusLabel($project->lifecycleStatus())) . '. Choose an active project.',
                ]);
            }
            $seen[$project->id] = true;
            // The role on a project is the account role; an older client may
            // still send one, which must match.
            $requested = $row['role'] ?? null;
            if ($requested !== null && $requested !== '' && $requested !== $roleSlug) {
                throw ValidationException::withMessages([
                    "assignments.$index.role" => "A person's role on a project is always their account role.",
                ]);
            }
            $rows[$index] = $project;
        }

        $role = $decision === 'approved'
            ? Role::where('slug', $roleSlug)->firstOrFail()
            : null;

        AuditLogger::transaction(function () use ($user, $decision, $role, $remarks, $actor, $rows) {
            $locked = User::whereKey($user->id)->lockForUpdate()->firstOrFail();

            // Already approved or rejected (a double-click, or another tab):
            // the row lock makes the second request wait and land here, so
            // no second account change, audit entry or email.
            if (! $locked->isPendingRegistration()) {
                abort(409, self::REGISTRATION_GONE);
            }

            $oldValues = $locked->only(['role_id', 'is_active', 'registration_rejected_at', 'registration_rejection_reason']);
            // Who was reviewed, by address (never a password or code).
            $extra = ['applicant_email' => $locked->email];

            if ($decision === 'approved') {
                $locked->update([
                    'role_id' => $role->id,
                    'is_active' => true,
                    'registration_reviewed_by' => $actor->id,
                    'registration_rejected_at' => null,
                    'registration_rejection_reason' => null,
                ]);

                // Same rules as "Assign to project"; a broken rule rolls
                // back the whole approval and names the row.
                $logged = [];
                foreach ($rows as $index => $project) {
                    try {
                        $assignmentRole = $this->createAssignmentRow($locked, $project)->role;
                    } catch (\Symfony\Component\HttpKernel\Exception\HttpException $e) {
                        throw ValidationException::withMessages(["assignments.$index.project_id" => $e->getMessage()]);
                    }
                    $logged[] = [
                        'project_id' => $project->id,
                        'project' => $project->title,
                        'role' => $assignmentRole->slug,
                        'role_label' => self::ROLE_LABELS[$assignmentRole->slug] ?? $assignmentRole->name,
                    ];
                }

                $extra += [
                    'role' => $role->slug,
                    'role_label' => self::ROLE_LABELS[$role->slug] ?? $role->name,
                    'assignments' => $logged,
                ];
            } else {
                $locked->update([
                    'role_id' => null,
                    'is_active' => false,
                    'registration_reviewed_by' => $actor->id,
                    'registration_rejected_at' => now(),
                    'registration_rejection_reason' => trim((string) $remarks),
                ]);
            }

            AuditTrail::record(
                $actor,
                $decision === 'approved' ? 'approved' : 'rejected',
                $locked,
                $oldValues,
                $locked->fresh()->only(['role_id', 'is_active', 'registration_rejected_at', 'registration_rejection_reason']) + $extra,
                $remarks
            );
        });

        $fresh = $user->fresh()->load('primaryRole', 'projectUsers.project', 'projectUsers.role');

        // The request is handled: its bell entry is done for every Program Leader.
        \App\Notifications\NewRegistrationPendingNotification::resolveFor($fresh);

        $this->sendDecisionEmail($fresh, $decision === 'approved'
            ? new AccountApprovedNotification(
                $fresh,
                self::ROLE_LABELS[$role->slug] ?? $role->name,
                array_map(
                    fn (Project $project) => $project->title . ' (' . (self::ROLE_LABELS[$role->slug] ?? $role->name) . ')',
                    array_values($rows)
                )
            )
            : new AccountRejectedNotification($fresh, trim((string) $remarks)));

        return $fresh;
    }

    /**
     * The account role an approval gives: the applicant's requested role when
     * there is one, else the role the Program Leader sent (older requests).
     * A different role sent with a requested one (an outdated page) is
     * refused rather than silently ignored.
     */
    protected function approvalRole(User $user, ?string $sentSlug): ?string
    {
        $requested = self::requestedRolePayload($user);
        if ($requested === null) {
            return $sentSlug;
        }

        if ($sentSlug !== null && $sentSlug !== '' && $sentSlug !== $requested['slug']) {
            throw ValidationException::withMessages([
                'role' => 'The applicant chose ' . $requested['label'] . '. Approve that role, or reject the request; you can change the role later from Manage.',
            ]);
        }

        return $requested['slug'];
    }

    /** The decision is saved already; a mailer failure is logged, never thrown. */
    protected function sendDecisionEmail(User $user, \Illuminate\Notifications\Notification $notification): void
    {
        try {
            Notification::send($user, $notification);
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::warning('Registration decision email could not be sent.', [
                'user_id' => $user->id,
                'notification' => class_basename($notification),
                'error' => $e->getMessage(),
            ]);
        }
    }

    public function addUser(array $data, User $actor): User
    {
        if (! in_array($data['role'] ?? null, self::ASSIGNABLE_ROLES, true)) {
            throw ValidationException::withMessages(['role' => ($data['role'] ?? null) === 'program-leader'
                ? self::PROGRAM_LEADER_NOT_ASSIGNABLE
                : 'Choose a valid role for this account.']);
        }

        $role = Role::where('slug', $data['role'])->firstOrFail();
        $email = strtolower(trim($data['email']));
        // Optional (Add user no longer asks for it): null when not sent.
        $employeeId = strtoupper(trim((string) ($data['employee_id'] ?? ''))) ?: null;

        $user = AuditLogger::transaction(function () use ($data, $role, $email, $employeeId, $actor) {
            $user = User::create([
                'name' => User::displayName($data['first_name'], $data['middle_name'] ?? null, $data['last_name']),
                'first_name' => $data['first_name'],
                'middle_name' => $data['middle_name'] ?? null,
                'last_name' => $data['last_name'],
                'email' => $email,
                'employee_id' => $employeeId,
                'position' => $data['position'],
                'college' => $data['college'] ?? null,
                'department' => $data['department'] ?? null,
                'contact_number' => $data['contact_number'] ?? null,
                // The initial password is random and never shown or emailed.
                // The account holder sets their own password via Forgot password.
                'password' => Hash::make(Str::random(40)),
                'role_id' => $role->id,
                'is_active' => true,
                'email_verified_at' => now(),
            ]);

            AuditTrail::record(
                $actor,
                'created',
                $user,
                [],
                $user->only(['name', 'email', 'employee_id', 'position', 'college', 'department', 'role_id', 'is_active'])
            );

            return $user;
        });

        // "Your account is ready": the person sets a password through Forgot
        // password with an emailed code (no token in this email).
        // The account is saved already; a mailer failure is logged, never thrown.
        $this->setupEmailSent = true;
        try {
            Notification::send($user, new AccountSetupNotification($user, $this->roleLabel($role)));
        } catch (\Throwable $e) {
            $this->setupEmailSent = false;
            \Illuminate\Support\Facades\Log::warning('Account setup email could not be sent.', [
                'user_id' => $user->id,
                'error' => $e->getMessage(),
            ]);
        }

        return $user->fresh()->load('primaryRole');
    }

    /** @var bool Whether the last addUser() call delivered the setup email. */
    protected $setupEmailSent = true;

    public function setupEmailSent(): bool
    {
        return $this->setupEmailSent;
    }

    /**
     * One row per person (approved accounts only), filtered and paged on the
     * server (?per_page=, see App\Support\Paging). Relations are eager-loaded,
     * so a page costs a fixed number of queries. With ?user= and no ?page=,
     * the page that contains that person is returned (meta.page says which),
     * so the list can highlight them.
     *
     * @param array{q?: ?string, role?: ?string, project?: ?int, status?: ?string, user?: ?int, page?: ?int, per_page?: ?int} $filters
     */
    public function directory(array $filters, User $actor): array
    {
        $status = $filters['status'] ?? (! empty($filters['user']) ? 'all' : 'active');
        $term = trim((string) ($filters['q'] ?? ''));

        $query = User::query()
            ->whereNotNull('role_id')
            ->when($term !== '', function ($query) use ($term) {
                $like = '%' . str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $term) . '%';
                // Name or email; employee ID still matches for older accounts (not advertised).
                // The full middle name matches too (`name` shows only its initial).
                $query->where(fn ($w) => $w->where('name', 'like', $like)
                    ->orWhere('middle_name', 'like', $like)
                    ->orWhere('email', 'like', strtolower($like))
                    ->orWhere('employee_id', 'like', $like));
            })
            ->when($filters['role'] ?? null, fn ($query, $slug) => $query->whereHas('primaryRole', fn ($r) => $r->where('slug', $slug)))
            // Program Leaders oversee every project, so they match any project.
            ->when($filters['project'] ?? null, fn ($query, $projectId) => $query->where(fn ($w) => $w
                ->whereHas('projectUsers', fn ($a) => $a->where('project_id', $projectId))
                ->orWhereHas('primaryRole', fn ($r) => $r->where('slug', 'program-leader'))))
            ->when($status === 'active', fn ($query) => $query->where('is_active', true))
            ->when($status === 'inactive', fn ($query) => $query->where('is_active', false));

        $total = (clone $query)->count();
        $perPage = Paging::perPage($filters['per_page'] ?? null);
        $page = max(1, (int) ($filters['page'] ?? 1));
        $focusFound = null;

        if (! empty($filters['user'])) {
            $ids = (clone $query)->orderBy('name')->orderBy('id')->pluck('id')->map(fn ($id) => (int) $id);
            $index = $ids->search((int) $filters['user'], true);
            $focusFound = $index !== false;
            // No page asked for: open the page that contains the person.
            if ($focusFound && empty($filters['page'])) {
                $page = intdiv($index, $perPage) + 1;
            }
        }

        $activeLeaders = $this->activeProgramLeaderCount();

        $users = $query
            ->with(['primaryRole', 'projectUsers.project', 'projectUsers.role'])
            ->orderBy('name')
            ->orderBy('id')
            ->forPage($page, $perPage)
            ->get();

        return [
            'users' => $users->map(fn (User $user) => $this->directoryRow($user, $actor, $activeLeaders))->values()->all(),
            // Project Leaders leading more than one active project (older data, never fixed automatically).
            'leader_conflicts' => ProjectLeaderRule::conflicts(),
            'meta' => Paging::meta($total, $page, $perPage) + [
                'status' => $status,
                'focus_found' => $focusFound,
            ],
        ];
    }

    /** Active, non-Program-Leader accounts for the "Assign to project" dialog. */
    public function assignableUsers(): array
    {
        return User::query()
            ->whereNotNull('role_id')
            ->where('is_active', true)
            ->whereDoesntHave('primaryRole', fn ($r) => $r->where('slug', 'program-leader'))
            ->orderBy('name')
            ->with(['primaryRole', 'projectUsers.role', 'projectUsers.project:id,code,title,status'])
            ->get(['id', 'name', 'email', 'is_active', 'role_id'])
            ->map(fn (User $user) => [
                'id' => $user->id,
                'name' => $user->name,
                'email' => $user->email,
                'is_active' => true,
                // The default "Role on this project" in the Assign dialog.
                'role_slug' => $user->primaryRole?->slug,
                'role_label' => self::ROLE_LABELS[$user->primaryRole?->slug] ?? $user->primaryRole?->name,
                // Projects they are already on: the Assign dialog leaves these out.
                'project_ids' => $user->projectUsers->pluck('project_id')->map(fn ($id) => (int) $id)->unique()->values()->all(),
                // "Already on: <CODE> as <Role> · …", and the Project Leader
                // check (one active project led at a time).
                'assignments' => $user->projectUsers
                    ->filter(fn (ProjectUser $row) => $row->project !== null)
                    ->unique('project_id')
                    ->sortBy(fn (ProjectUser $row) => (string) $row->project->code)
                    ->map(fn (ProjectUser $row) => [
                        'project_id' => (int) $row->project_id,
                        'project_code' => $row->project->code,
                        'project' => $row->project->title,
                        'role_slug' => $row->role?->slug,
                        'role_label' => self::ROLE_LABELS[$row->role?->slug] ?? $row->role?->name,
                        'active' => ! $row->project->isClosed(),
                    ])
                    ->values()
                    ->all(),
            ])
            ->values()
            ->all();
    }

    /**
     * Projects for the Assign to project dialog, each with its current Project
     * Leader (or null): a Project Leader cannot be added to a project that
     * already has one (ensureNoOtherLeader), so the dialog greys it out.
     * $only limits the list to one project (the project page's "Add member").
     *
     * @return array<int, array{id: int, title: string, code: ?string, status: string, leader: ?array{id: int, name: string}}>
     */
    public function assignableProjects(?Project $only = null): array
    {
        $leaders = ProjectUser::query()
            ->whereHas('role', fn ($query) => $query->where('slug', 'project-leader'))
            ->when($only, fn ($query) => $query->where('project_id', $only->id))
            ->with('user:id,name')
            ->orderBy('id')
            ->get()
            ->filter(fn (ProjectUser $row) => $row->user !== null)
            ->groupBy('project_id')
            ->map(fn ($rows) => ['id' => (int) $rows->first()->user->id, 'name' => $rows->first()->user->name]);

        return Project::query()
            ->when($only, fn ($query) => $query->whereKey($only->id))
            ->orderBy('title')
            ->get(['id', 'title', 'code', 'status', 'start_date', 'end_date', 'extended_end_date'])
            ->map(fn (Project $project) => [
                'id' => $project->id,
                'title' => $project->title,
                'code' => $project->code,
                'status' => Project::statusLabel($project->lifecycleStatus()),
                // Not completed or terminated. Registration approval offers
                // and accepts active projects only.
                'active' => ProjectLeaderRule::isActive($project),
                'leader' => $leaders->get($project->id),
            ])
            ->values()
            ->all();
    }

    protected function directoryRow(User $user, User $actor, int $activeLeaders): array
    {
        $slug = $user->primaryRole?->slug;
        $isLeader = $slug === 'program-leader';

        return [
            'id' => $user->id,
            'name' => $user->name,
            // Edit user opens with the name parts filled in (null on older
            // accounts: the form then splits `name`).
            'first_name' => $user->first_name,
            'middle_name' => $user->middle_name,
            'last_name' => $user->last_name,
            'email' => $user->email,
            'employee_id' => $user->employee_id,
            'position' => $user->position,
            // Edit details opens with these filled in.
            'college' => $user->college,
            'department' => $user->department,
            'contact_number' => $user->contact_number,
            'role' => $slug ? (AuthController::SLUG_TO_CODE[$slug] ?? null) : null,
            'role_slug' => $slug,
            'role_label' => self::ROLE_LABELS[$slug] ?? $user->primaryRole?->name,
            'status' => $user->is_active ? 'Active' : 'Inactive',
            'is_active' => (bool) $user->is_active,
            'avatar_url' => AvatarStorage::url($user),
            'is_self' => (int) $user->id === (int) $actor->id,
            'last_login_at' => $user->last_login_at?->toIso8601String(),
            // Program Leaders oversee all projects; any assignment rows they
            // still have are kept (and returned) but not shown as their scope.
            'program_wide' => $slug === 'program-leader',
            // One Program Leader: the last active one cannot be deactivated
            // or have their role changed, and an inactive one cannot come
            // back while another is active (see setActive()).
            'is_last_program_leader' => $isLeader && $user->is_active && $activeLeaders <= 1,
            'can_reactivate' => ! $user->is_active && (! $isLeader || $activeLeaders === 0),
            'assignments' => $user->projectUsers
                ->filter(fn (ProjectUser $assignment) => $assignment->project !== null)
                ->sortBy(fn (ProjectUser $assignment) => $assignment->project->title)
                ->map(fn (ProjectUser $assignment) => [
                    'project_id' => (int) $assignment->project_id,
                    'project' => $assignment->project->title,
                    'project_code' => $assignment->project->code,
                    'role_slug' => $assignment->role?->slug,
                    'role_label' => self::ROLE_LABELS[$assignment->role?->slug] ?? $assignment->role?->name,
                    // A role on a project may differ from the account role
                    // (one account, many projects), so nothing is flagged.
                    // Kept for older clients.
                    'role_mismatch' => false,
                ])
                ->values()
                ->all(),
        ];
    }

    public const EMAIL_CHANGED_NOTICE = 'Your LIB sign-in email was changed by the Program Leader.';

    /**
     * Edit name, position, email, contact number and college / unit (the
     * employee ID is not edited here). One audit entry with only the fields
     * that changed, plus an "email_changed" entry (old and new address) when
     * the email changed; then a notice to both addresses.
     */
    public function updateDetails(User $user, array $data, User $actor): User
    {
        $emailChange = null;

        $updated = AuditLogger::transaction(function () use ($user, $data, $actor, &$emailChange) {
            $locked = User::whereKey($user->id)->lockForUpdate()->firstOrFail();
            // Name parts only when sent (Edit user form); `name` is built from them.
            $fields = ['name', 'first_name', 'middle_name', 'last_name', 'position', 'email', 'contact_number', 'college', 'department'];
            if (array_key_exists('first_name', $data) || array_key_exists('last_name', $data)) {
                $data['middle_name'] = $data['middle_name'] ?? null;
            }
            $old = $locked->only($fields);

            $locked->update(array_intersect_key($data, array_flip($fields)));

            AuditLogger::write('updated', $locked, $old, $locked->fresh()->only($fields), $actor);

            $oldEmail = (string) $old['email'];
            $newEmail = (string) $locked->email;
            if (strtolower($oldEmail) !== strtolower($newEmail)) {
                AuditTrail::record($actor, 'email_changed', $locked, ['email' => $oldEmail], ['email' => $newEmail]);
                $emailChange = [$oldEmail, $newEmail];
            }

            return $locked->fresh()->load('primaryRole');
        });

        if ($emailChange !== null) {
            $this->sendEmailChangedNotices($updated, ...$emailChange);
        }

        return $updated;
    }

    /** "Your LIB sign-in email was changed" to the old and the new address; failures are logged. */
    protected function sendEmailChangedNotices(User $user, string $oldEmail, string $newEmail): void
    {
        foreach ([$oldEmail, $newEmail] as $address) {
            try {
                Notification::route('mail', $address)->notify(new EmailChangedNotification($user->name, $newEmail));
            } catch (\Throwable $e) {
                \Illuminate\Support\Facades\Log::warning('Email change notice could not be sent.', [
                    'user_id' => $user->id,
                    'error' => $e->getMessage(),
                ]);
            }
        }
    }

    /** Sign the person out everywhere (database sessions and API tokens). */
    protected function revokeSessions(User $user): void
    {
        if (Schema::hasTable('sessions')) {
            DB::table('sessions')->where('user_id', $user->id)->delete();
        }

        if (Schema::hasTable('personal_access_tokens')) {
            $user->tokens()->delete();
        }
    }

    /**
     * Assign the person to a project with a role there (Project Leader,
     * Researcher, Research Assistant or Finance/Admin). One person can hold
     * different roles on different projects, but one role per project.
     * Without $roleSlug (older clients) the account role is used. Only the
     * Program Leader calls this (role.program-leader), never on themselves.
     */
    public function assign(User $user, Project $project, ?string $roleSlug, User $actor): ProjectUser
    {
        if ((int) $user->id === (int) $actor->id) {
            abort(422, 'You cannot assign yourself to a project.');
        }

        return AuditLogger::transaction(function () use ($user, $project, $roleSlug, $actor) {
            $lockedUser = User::whereKey($user->id)->lockForUpdate()->firstOrFail();

            $role = $roleSlug !== null && $roleSlug !== ''
                ? $this->chosenProjectRole($roleSlug)
                : $this->projectRoleFor($lockedUser);

            $assignment = $this->createAssignmentRow($lockedUser, $project, $role);
            $label = $this->roleLabel($role);

            AuditTrail::record($actor, 'assignment_created', $lockedUser, [], [
                'project_id' => $project->id,
                'project' => $project->title,
                'role' => $role->slug,
                'role_label' => $label,
                'summary' => 'Assigned to ' . ($project->code ?: $project->title) . ' as ' . $label,
            ]);

            return $assignment;
        });
    }

    /** "<Name> is already on <CODE> as <Role>. A person has one role per project." */
    public static function oneRolePerProjectMessage(User $user, Project $project, ?Role $role): string
    {
        $label = $role ? (self::ROLE_LABELS[$role->slug] ?? $role->name) : 'a member';

        return "{$user->name} is already on " . ($project->code ?: $project->title) . " as {$label}. A person has one role per project.";
    }

    /** A role chosen in "Assign to project": one of PROJECT_ROLES (422 otherwise). */
    protected function chosenProjectRole(string $slug): Role
    {
        if ($slug === 'program-leader') {
            abort(422, 'Program Leaders oversee every project and are not assigned to one.');
        }
        $role = in_array($slug, self::PROJECT_ROLES, true) ? Role::where('slug', $slug)->first() : null;
        if (! $role) {
            abort(422, 'Choose a role on this project: Project Leader, Researcher, Research Assistant or Finance/Admin Staff.');
        }

        return $role;
    }

    /**
     * The assignment rules, shared by "Assign to project" and the one-step
     * registration approval: the account must be active and approved,
     * Program Leaders (program-wide) take no project rows, one person has
     * ONE role per project (so they never approve their own request), a
     * project has one Project Leader, and a Project Leader leads one active
     * project (ProjectLeaderRule). $role defaults to the account role
     * (registration approval). Call inside a transaction with the user row
     * locked; aborts 422.
     */
    protected function createAssignmentRow(User $lockedUser, Project $project, ?Role $role = null): ProjectUser
    {
        if (! $lockedUser->is_active) {
            abort(422, 'Deactivated users cannot be assigned to projects.');
        }

        // The account must be approved and not program-wide, whatever role is chosen.
        $accountRole = $this->projectRoleFor($lockedUser);
        $role = $role ?? $accountRole;

        $existing = ProjectUser::query()
            ->where('user_id', $lockedUser->id)
            ->where('project_id', $project->id)
            ->with('role')
            ->lockForUpdate()
            ->first();

        if ($existing) {
            abort(422, self::oneRolePerProjectMessage($lockedUser, $project, $existing->role));
        }

        if ($role->slug === 'project-leader') {
            $this->ensureNoOtherLeader($project, $lockedUser);
            // One active project per Project Leader (Assign to project and registration review).
            ProjectLeaderRule::ensureCanLead($lockedUser, $project, null);
        }

        return ProjectUser::create([
            'user_id' => $lockedUser->id,
            'project_id' => $project->id,
            'role_id' => $role->id,
            'assigned_at' => now(),
        ])->setRelation('role', $role);
    }

    /** The role the person holds on every project: their account role (422 when it cannot go on a project). */
    protected function projectRoleFor(User $user): Role
    {
        $role = $user->role_id ? Role::find($user->role_id) : null;

        if (! $role) {
            abort(422, 'Approve the account and give it a role before assigning it to a project.');
        }

        if ($role->slug === 'program-leader') {
            abort(422, 'Program Leaders oversee every project and are not assigned to one.');
        }

        if (! in_array($role->slug, self::PROJECT_ROLES, true)) {
            abort(422, 'This account role cannot be assigned to a project.');
        }

        return $role;
    }

    /** One Project Leader per project: block a second one, naming the project. */
    protected function ensureNoOtherLeader(Project $project, User $user): void
    {
        $other = ProjectUser::query()
            ->where('project_id', $project->id)
            ->where('user_id', '!=', $user->id)
            ->whereHas('role', fn ($query) => $query->where('slug', 'project-leader'))
            ->with('user:id,name')
            ->first();

        if ($other) {
            abort(422, $project->title . ' already has a Project Leader' . ($other->user ? ' (' . $other->user->name . ')' : '')
                . '. A project has one Project Leader; change or remove that assignment first.');
        }
    }

    protected function roleLabel(?Role $role): string
    {
        return $role ? (self::ROLE_LABELS[$role->slug] ?? $role->name) : 'No role';
    }

    /**
     * "Fix": set the person's role on a project to their account role (the
     * only role a project row may hold). Used for older rows whose role
     * differs. $roleSlug, if sent, must equal the account role. Legacy or
     * seeded data may hold more than one row for the same person and
     * project; they are merged into ONE row here (the oldest row is kept, so
     * its pay rate stays). One audit entry per change; nothing when nothing
     * changes.
     */
    public function updateAssignment(User $user, Project $project, ?string $roleSlug, User $actor, ?string $reason = null): ProjectUser
    {
        $assignment = $this->fixAssignmentRole($user, $project, $roleSlug, $actor, $reason);
        $this->rerouteAfterRoleChange($user, $actor);

        return $assignment;
    }

    private function fixAssignmentRole(User $user, Project $project, ?string $roleSlug, User $actor, ?string $reason): ProjectUser
    {
        return AuditLogger::transaction(function () use ($user, $project, $roleSlug, $actor, $reason) {
            $lockedUser = User::whereKey($user->id)->lockForUpdate()->firstOrFail();
            $role = $this->projectRoleFor($lockedUser);

            if ($roleSlug !== null && $roleSlug !== '' && $roleSlug !== $role->slug) {
                abort(422, "A person's role on a project is always their account role (" . $this->roleLabel($role) . ').');
            }

            $rows = $this->assignmentRows($user, $project);
            $assignment = $rows->first();
            $oldRoles = $rows->map(fn (ProjectUser $row) => $row->role?->slug)->filter()->values()->all();
            $oldRole = $assignment->role;

            // Same single role: nothing changes and nothing is logged.
            if ($rows->count() === 1 && (int) $assignment->role_id === (int) $role->id) {
                return $assignment;
            }

            if (in_array('project-leader', $oldRoles, true) && $role->slug !== 'project-leader') {
                $this->ensureNotOnlyProjectLeader($project, $user);
            }

            if ($role->slug === 'project-leader') {
                $this->ensureNoOtherLeader($project, $user);
                if (! in_array('project-leader', $oldRoles, true)) {
                    ProjectLeaderRule::ensureCanLead($lockedUser, $project, null);
                }
            }

            $rows->slice(1)->each(fn (ProjectUser $extra) => $extra->delete());
            $assignment->update(['role_id' => $role->id]);

            AuditTrail::record($actor, 'assignment_updated', $user, array_filter([
                'project_id' => $project->id,
                'role' => $oldRole?->slug,
                'role_label' => $oldRole?->name,
                // Only when duplicate rows were merged.
                'roles' => count($oldRoles) > 1 ? $oldRoles : null,
            ], fn ($value) => $value !== null), [
                'project_id' => $project->id,
                'role' => $role->slug,
                'role_label' => $role->name,
            ], $reason);

            return $assignment->fresh();
        });
    }

    /**
     * Remove the person from the project: every row they have on THIS
     * project goes (one audit entry); their other projects and their account
     * role are untouched.
     */
    public function removeAssignment(User $user, Project $project, User $actor, ?string $reason = null): void
    {
        AuditLogger::transaction(function () use ($user, $project, $actor, $reason) {
            $rows = $this->assignmentRows($user, $project);
            $roles = $rows->map(fn (ProjectUser $row) => $row->role?->slug)->filter()->values()->all();
            $role = $rows->first()->role;
            $label = $role ? $this->roleLabel($role) : null;

            if (in_array('project-leader', $roles, true)) {
                $this->ensureNotOnlyProjectLeader($project, $user);
            }

            // Only the assignment rows go. Expenses, approvals and audit
            // entries keep pointing at the person.
            $rows->each(fn (ProjectUser $row) => $row->delete());

            AuditTrail::record($actor, 'assignment_removed', $user, array_filter([
                'project_id' => $project->id,
                'project' => $project->title,
                'role' => $role?->slug,
                'role_label' => $label,
                'roles' => count($roles) > 1 ? $roles : null,
                'summary' => 'Removed from ' . ($project->code ?: $project->title) . ($label ? ' as ' . $label : ''),
            ], fn ($value) => $value !== null), [], $reason);
        });

        // A removed Finance/Admin may leave approved expenses with no one to verify them.
        $this->rerouteProjects([(int) $project->id], $actor);
    }

    /**
     * Every assignment row of the person on the project, oldest first,
     * locked (404 when there is none).
     *
     * @return \Illuminate\Support\Collection<int, ProjectUser>
     */
    protected function assignmentRows(User $user, Project $project)
    {
        $rows = ProjectUser::query()
            ->where('user_id', $user->id)
            ->where('project_id', $project->id)
            ->with('role')
            ->orderBy('id')
            ->lockForUpdate()
            ->get();

        abort_if($rows->isEmpty(), 404, 'This person is not assigned to that project.');

        return $rows;
    }

    public function setActive(User $user, bool $isActive, ?string $reason, User $actor): User
    {
        if (! $isActive && (int) $user->id === (int) $actor->id) {
            abort(422, 'You cannot deactivate your own account.');
        }

        $updated = AuditLogger::transaction(function () use ($user, $isActive, $reason, $actor) {
            $locked = User::whereKey($user->id)->lockForUpdate()->firstOrFail();
            $oldValues = $locked->only(['is_active']);

            // Already in the requested state: nothing changes, nothing is logged.
            if ((bool) $locked->is_active === $isActive) {
                return $locked->load('primaryRole');
            }

            if (! $isActive) {
                $this->ensureNotLastProgramLeader($locked);
            } else {
                $this->ensureNoOtherActiveProgramLeader($locked);
            }

            $locked->update(['is_active' => $isActive]);

            if (! $isActive) {
                $this->revokeSessions($locked);
            }

            AuditTrail::record(
                $actor,
                $isActive ? 'activated' : 'deactivated',
                $locked,
                $oldValues,
                $locked->fresh()->only(['is_active']),
                $reason
            );

            return $locked->fresh()->load('primaryRole');
        });

        // A deactivated Finance/Admin may leave approved expenses with no one to verify them.
        if (! $isActive) {
            $this->rerouteAfterRoleChange($updated, $actor);
        }

        return $updated;
    }

    public function updatePrimaryRole(User $user, string $roleSlug, ?string $reason, User $actor): User
    {
        if ($roleSlug === 'program-leader') {
            throw ValidationException::withMessages(['role' => self::PROGRAM_LEADER_NOT_ASSIGNABLE]);
        }

        $role = Role::where('slug', $roleSlug)->firstOrFail();

        $updated = AuditLogger::transaction(function () use ($user, $role, $reason, $actor) {
            $locked = User::whereKey($user->id)->lockForUpdate()->firstOrFail();
            $oldRole = Role::find($locked->role_id);

            if ((int) $locked->id === (int) $actor->id && $oldRole?->slug !== $role->slug) {
                $message = $oldRole?->slug === 'program-leader'
                    ? 'You cannot change your own Program Leader role.'
                    : 'You cannot change your own role.';
                abort(422, $message);
            }

            if ($oldRole?->slug === $role->slug) {
                return $locked;
            }

            if ($oldRole?->slug === 'program-leader') {
                $this->ensureNotLastProgramLeader($locked);
            }

            // The account role is the default role: project rows that held
            // the old account role follow the new one in this same
            // transaction. Rows given a different role on purpose (Assign to
            // project) keep it. Becoming Program Leader still needs no rows.
            $moved = $this->moveAssignmentsToRole($locked, $role, $oldRole);

            $locked->update(['role_id' => $role->id]);

            AuditTrail::record(
                $actor,
                'role_changed',
                $locked,
                ['role' => $oldRole?->slug, 'role_label' => $oldRole?->name],
                ['role' => $role->slug, 'role_label' => $role->name] + ($moved ? ['assignments' => $moved] : []),
                $reason
            );

            return $locked->fresh()->load('primaryRole');
        });

        $this->rerouteAfterRoleChange($updated, $actor);

        return $updated;
    }

    /**
     * Their items waiting for the Project Leader step may now have no
     * reviewer but themselves (they became the Project Leader): move them
     * on (LeaderStepRouter). After the commit, so a failure never undoes
     * the role change.
     */
    protected function rerouteAfterRoleChange(User $user, User $actor): void
    {
        $this->rerouteProjects(ProjectUser::where('user_id', $user->id)->pluck('project_id')->map(fn ($id) => (int) $id)->unique()->values()->all(), $actor);
    }

    /** LeaderStepRouter for these projects, after the commit; a failure is reported, never thrown. */
    protected function rerouteProjects(array $projectIds, User $actor): void
    {
        if ($projectIds === []) {
            return;
        }

        try {
            app(LeaderStepRouter::class)->reroute($actor, $projectIds);
        } catch (\Throwable $e) {
            report($e);
        }
    }

    /**
     * Set the person's project rows that hold the old account role
     * ($oldRole) to $role (inside the caller's transaction); rows with
     * another role stay. Blocks, naming the project, when that would give a
     * project two Project Leaders or leave an ongoing project without one.
     * A Program Leader takes no project rows, so those must be removed first.
     *
     * @return array<int, array{project_id: int, project: ?string, from: ?string, to: string}>
     */
    protected function moveAssignmentsToRole(User $lockedUser, Role $role, ?Role $oldRole = null): array
    {
        $all = ProjectUser::query()
            ->where('user_id', $lockedUser->id)
            ->with(['role', 'project'])
            ->orderBy('id')
            ->lockForUpdate()
            ->get();

        if ($all->isEmpty()) {
            return [];
        }

        if ($role->slug === 'program-leader') {
            abort(422, 'Remove ' . $lockedUser->name . "'s project assignments first. A Program Leader oversees every project and is not assigned to one.");
        }

        $rows = $oldRole
            ? $all->filter(fn (ProjectUser $row) => (int) $row->role_id === (int) $oldRole->id)->values()
            : $all;

        // Becoming a Project Leader turns every row into a leader row: at most
        // one of those projects (with any they already lead) may be active.
        $leading = $role->slug === 'project-leader' ? ProjectLeaderRule::activeLed($lockedUser) : collect();
        foreach ($rows->groupBy('project_id') as $projectRows) {
            $project = $projectRows->first()->project;
            if (! $project) {
                continue;
            }
            $wasLeader = $projectRows->contains(fn (ProjectUser $row) => $row->role?->slug === 'project-leader');

            if ($role->slug === 'project-leader') {
                $this->ensureNoOtherLeader($project, $lockedUser);
                if (! $wasLeader && ProjectLeaderRule::isActive($project)) {
                    $other = $leading->first(fn (Project $led) => (int) $led->id !== (int) $project->id);
                    if ($other) {
                        ProjectLeaderRule::refuse($lockedUser, $other, null);
                    }
                    $leading->push($project);
                }
            } elseif ($wasLeader) {
                $this->ensureNotOnlyProjectLeader($project, $lockedUser, true);
            }
        }

        $moved = [];
        foreach ($rows as $row) {
            if ((int) $row->role_id === (int) $role->id) {
                continue;
            }
            $moved[] = [
                'project_id' => (int) $row->project_id,
                'project' => $row->project?->title,
                'from' => $row->role?->slug,
                'to' => $role->slug,
            ];
            $row->update(['role_id' => $role->id]);
        }

        return $moved;
    }

    /**
     * A running project (ongoing, extended or for closeout) must keep at
     * least one Project Leader.
     */
    protected function ensureNotOnlyProjectLeader(Project $project, User $leaving, bool $nameProject = false): void
    {
        if (! in_array(app(ProjectFinancialService::class)->derivedStatus($project), ProjectLifecycleService::RUNNING, true)) {
            return;
        }

        $otherLeaders = ProjectUser::query()
            ->where('project_id', $project->id)
            ->where('user_id', '!=', $leaving->id)
            ->whereHas('role', fn ($query) => $query->where('slug', 'project-leader'))
            ->whereHas('user', fn ($query) => $query->where('is_active', true))
            ->count();

        if ($otherLeaders === 0) {
            // One Project Leader per project: a replacement is chosen in the
            // project's set-up, which swaps the leader in one step.
            abort(422, ($nameProject ? $project->title : 'This project') . ' would be left without a Project Leader.'
                . " Choose the new Project Leader in the project's set-up first; it replaces this one.");
        }
    }

    protected function ensureNotLastProgramLeader(User $user): void
    {
        if (! $user->is_active || $user->primaryRole?->slug !== 'program-leader') {
            return;
        }

        $otherLeaders = User::query()
            ->where('is_active', true)
            ->whereKeyNot($user->id)
            ->whereHas('primaryRole', fn ($query) => $query->where('slug', 'program-leader'))
            ->count();

        if ($otherLeaders === 0) {
            abort(422, 'At least one active Program Leader is required.');
        }
    }

    protected function activeProgramLeaderCount(): int
    {
        return User::query()
            ->where('is_active', true)
            ->whereHas('primaryRole', fn ($query) => $query->where('slug', 'program-leader'))
            ->count();
    }

    /** One Program Leader: an inactive one is not reactivated while another is active. */
    protected function ensureNoOtherActiveProgramLeader(User $user): void
    {
        if ($user->primaryRole?->slug !== 'program-leader') {
            return;
        }

        $others = User::query()
            ->where('is_active', true)
            ->whereKeyNot($user->id)
            ->whereHas('primaryRole', fn ($query) => $query->where('slug', 'program-leader'))
            ->count();

        if ($others > 0) {
            abort(422, 'The system has one Program Leader and another Program Leader account is active, so this account cannot be reactivated.');
        }
    }

    /**
     * Hand the Program Leader role to another active account, confirmed with
     * the current Program Leader's password. One transaction:
     *  - the target's project memberships are removed (a Program Leader
     *    oversees every project and holds no project rows). Refused, naming
     *    the project, when the target is the only Project Leader of an
     *    ongoing project: choose a replacement in that project's set-up
     *    first. Expenses, payroll, personnel records and audit entries keep
     *    pointing at the person.
     *  - the target becomes Program Leader;
     *  - the current Program Leader becomes inactive and is signed out.
     * Both people are notified after the commit (a mailer failure is logged).
     *
     * @return array{user: User, removed_assignments: array<int, array{project_id: int, project: ?string, role: ?string}>}
     */
    public function transferProgramLeader(User $actor, User $target, string $password): array
    {
        if (! Hash::check($password, (string) $actor->password)) {
            throw ValidationException::withMessages(['password' => 'The password is incorrect.']);
        }

        $leaderRole = Role::where('slug', 'program-leader')->firstOrFail();

        $result = AuditLogger::transaction(function () use ($actor, $target, $leaderRole) {
            // Lock both rows in id order so two transfers cannot deadlock.
            $locked = User::whereKey([$actor->id, $target->id])->orderBy('id')->lockForUpdate()->get()->keyBy('id');
            $from = $locked->get($actor->id);
            $to = $locked->get($target->id);

            if (! $from || ! $from->is_active || $from->primaryRole?->slug !== 'program-leader') {
                abort(403, 'Only the active Program Leader can transfer the role.');
            }
            if (! $to || (int) $to->id === (int) $from->id) {
                throw ValidationException::withMessages(['user_id' => 'Choose another person.']);
            }
            if (! $to->is_active || $to->role_id === null) {
                throw ValidationException::withMessages(['user_id' => 'Choose an active, approved account.']);
            }
            if ($to->primaryRole?->slug === 'program-leader') {
                throw ValidationException::withMessages(['user_id' => 'This person is already a Program Leader.']);
            }
            if ($this->activeProgramLeaderCount() > 1) {
                abort(422, 'Another Program Leader account is still active. Deactivate it in Users and roles first, then transfer the role.');
            }

            // Their project rows go (a Program Leader has none); an ongoing
            // project must keep its Project Leader.
            $rows = ProjectUser::query()
                ->where('user_id', $to->id)
                ->with(['role', 'project'])
                ->orderBy('id')
                ->lockForUpdate()
                ->get();
            $byProject = $rows->groupBy('project_id');

            foreach ($byProject as $projectRows) {
                $project = $projectRows->first()->project;
                if ($project && $projectRows->contains(fn (ProjectUser $row) => $row->role?->slug === 'project-leader')) {
                    $this->ensureNotOnlyProjectLeader($project, $to, true);
                }
            }

            $removed = [];
            foreach ($byProject as $projectId => $projectRows) {
                $role = $projectRows->first()->role;
                $title = $projectRows->first()->project?->title;
                $projectRows->each(fn (ProjectUser $row) => $row->delete());
                $removed[] = ['project_id' => (int) $projectId, 'project' => $title, 'role' => $role?->slug];

                AuditTrail::record($from, 'assignment_removed', $to, [
                    'project_id' => (int) $projectId,
                    'project' => $title,
                    'role' => $role?->slug,
                    'role_label' => $role?->name,
                ], [], 'Became Program Leader (role transfer).');
            }

            $oldRole = $to->primaryRole;
            $to->update(['role_id' => $leaderRole->id]);
            $from->update(['is_active' => false]);
            $this->revokeSessions($from);

            AuditTrail::record(
                $from,
                'program_leader_transferred',
                $to,
                ['from_user_id' => (int) $from->id, 'from' => $from->name, 'role' => $oldRole?->slug],
                ['to_user_id' => (int) $to->id, 'to' => $to->name, 'role' => 'program-leader']
                    + ($removed ? ['assignments_removed' => $removed] : [])
            );

            return ['from' => $from->fresh(), 'to' => $to->fresh()->load('primaryRole'), 'removed' => $removed];
        });

        // A removed Finance/Admin may leave approved expenses with no one to verify them.
        $this->rerouteProjects(array_values(array_unique(array_column($result['removed'], 'project_id'))), $result['to']);

        $projects = array_values(array_filter(array_column($result['removed'], 'project')));
        foreach ([$result['from'], $result['to']] as $person) {
            try {
                Notification::send($person, new ProgramLeaderTransferredNotification($result['from'], $result['to'], $projects));
            } catch (\Throwable $e) {
                \Illuminate\Support\Facades\Log::warning('Program Leader transfer email could not be sent.', [
                    'user_id' => $person->id,
                    'error' => $e->getMessage(),
                ]);
            }
        }

        return ['user' => $result['to'], 'removed_assignments' => $result['removed']];
    }

    /**
     * Only what the Pending registrations card and Review panel show. Never
     * the password hash, tokens, codes or internal flags. No email
     * "verified" flag either: registration stamps email_verified_at
     * itself, so it proves nothing.
     */
    public const PENDING_FIELDS = ['id', 'name', 'first_name', 'middle_name', 'last_name', 'email', 'position', 'requested_role', 'college', 'department', 'contact_number', 'created_at'];

    /**
     * The role chosen on Create account as { slug, label }, or null (older
     * requests, and accounts made by the Program Leader).
     *
     * @return array{slug: string, label: string}|null
     */
    public static function requestedRolePayload(User $user): ?array
    {
        $role = $user->requested_role_id ? $user->requestedRole : null;
        if (! $role) {
            return null;
        }

        return ['slug' => $role->slug, 'label' => self::ROLE_LABELS[$role->slug] ?? $role->name];
    }

    protected function pendingPayload(User $user): array
    {
        return [
            'id' => $user->id,
            'name' => $user->name,
            'first_name' => $user->first_name,
            'middle_name' => $user->middle_name,
            'last_name' => $user->last_name,
            'email' => $user->email,
            // Null on new requests (Create account asks for the role instead).
            'position' => $user->position,
            'requested_role' => self::requestedRolePayload($user),
            'college' => $user->college,
            'department' => $user->department,
            'contact_number' => $user->contact_number,
            'created_at' => $user->created_at?->toIso8601String(),
        ];
    }

    public const REGISTRATION_GONE = 'This request is no longer available. It was already approved or rejected.';

    protected function userPayload(User $user): array
    {
        return [
            'id' => $user->id,
            'name' => $user->name,
            'first_name' => $user->first_name,
            'middle_name' => $user->middle_name,
            'last_name' => $user->last_name,
            'email' => $user->email,
            'employee_id' => $user->employee_id,
            'position' => $user->position,
            'college' => $user->college,
            'department' => $user->department,
            'contact_number' => $user->contact_number,
            'role' => $user->primaryRole?->slug
                ? (AuthController::SLUG_TO_CODE[$user->primaryRole->slug] ?? null)
                : null,
            'role_slug' => $user->primaryRole?->slug,
            'role_label' => $user->primaryRole?->name,
            'status' => $user->is_active ? 'Active' : 'Inactive',
            'is_active' => (bool) $user->is_active,
            'avatar_url' => AvatarStorage::url($user),
            'last_login_at' => $user->last_login_at?->toIso8601String(),
            'assignments' => $user->projectUsers->map(fn (ProjectUser $assignment) => [
                'project_id' => $assignment->project_id,
                'project' => $assignment->project?->title,
                'project_code' => $assignment->project?->code,
                'role_slug' => $assignment->role?->slug,
                'role_label' => $assignment->role?->name,
                'assigned_at' => $assignment->assigned_at?->toIso8601String(),
            ])->values()->all(),
        ];
    }
}
