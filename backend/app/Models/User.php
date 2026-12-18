<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Foundation\Auth\User as Authenticatable;
use Illuminate\Notifications\Notifiable;
use Laravel\Sanctum\HasApiTokens;

class User extends Authenticatable
{
    use HasApiTokens, HasFactory, Notifiable;

    /**
     * Contact number: exactly 11 digits starting with 09 (PH mobile, e.g.
     * 09171234567). Same rule and message as the frontend
     * (lib/authValidation.js). "D": no trailing newline sneaks past "$".
     */
    public const CONTACT_NUMBER_REGEX = '/^09\d{9}$/D';
    public const CONTACT_NUMBER_MESSAGE = 'Enter an 11-digit mobile number starting with 09';

    /** Validation rules for a new or changed contact number. */
    public static function contactNumberRules(bool $required = false): array
    {
        return [$required ? 'required' : 'nullable', 'string', 'regex:' . self::CONTACT_NUMBER_REGEX];
    }

    /** Messages for contactNumberRules(). */
    public static function contactNumberMessages(): array
    {
        return [
            'contact_number.string' => self::CONTACT_NUMBER_MESSAGE,
            'contact_number.regex' => self::CONTACT_NUMBER_MESSAGE,
        ];
    }

    /**
     * A person's name: letters (accents and ñ included), spaces, periods,
     * commas ("Dela Cruz, Jr."), apostrophes (' or ’, which phones type) and
     * hyphens, with at least one letter. Same rule and message as the frontend
     * (lib/authValidation.js nameError). For new or changed names only; saved
     * ones are never rechecked.
     */
    public const NAME_REGEX = "/^(?=.*\\pL)[\\pL\\pM .,'’\\-]+$/uD";
    public const NAME_MESSAGE = 'Use letters, spaces, periods, commas, apostrophes and hyphens only.';

    /** Validation rules for a new or changed first, last or full name. */
    public static function nameRules(int $max = 255): array
    {
        return ['required', 'string', 'max:' . $max, 'regex:' . self::NAME_REGEX];
    }

    /** Validation rules for an optional name (middle name): nameRules() but nullable. */
    public static function optionalNameRules(int $max = 255): array
    {
        return ['nullable', 'string', 'max:' . $max, 'regex:' . self::NAME_REGEX];
    }

    /** Messages for nameRules() and optionalNameRules(). */
    public static function nameMessages(): array
    {
        return [
            'first_name.regex' => self::NAME_MESSAGE,
            'middle_name.regex' => self::NAME_MESSAGE,
            'last_name.regex' => self::NAME_MESSAGE,
            'name.regex' => self::NAME_MESSAGE,
        ];
    }

    /**
     * The one format for a person's full name (the `name` column, shown on
     * every screen, report and signature line): "First M. Last", or
     * "First Last" with no middle name. The initial is the middle name's
     * first letter, uppercased: "De la Paz" gives "D.". Same as the frontend
     * (lib/displayName.js).
     */
    public static function displayName(?string $first, ?string $middle, ?string $last): string
    {
        $initial = self::middleInitial($middle);

        return trim(preg_replace('/\s+/u', ' ', implode(' ', array_filter(
            [trim((string) $first), $initial, trim((string) $last)],
            fn ($part) => $part !== ''
        ))));
    }

    /** "D." for "De la Paz"; '' when blank or there is no letter. */
    public static function middleInitial(?string $middle): string
    {
        if (! preg_match('/\pL/u', (string) $middle, $match)) {
            return '';
        }

        return mb_strtoupper($match[0]) . '.';
    }

    /** "First M. Last" from this user's saved name parts. */
    public function composedName(): string
    {
        return self::displayName($this->first_name, $this->middle_name, $this->last_name);
    }

    /**
     * Job position (Create account): 2-100 characters of letters, numbers,
     * spaces and . , - ' ( ) / & only ("R&D Officer"), and never an email
     * address (browser autofill used to put the email here). Same rule as the
     * frontend (lib/authValidation.js positionError). Used by Create account,
     * Add user and Edit details. The "@" check runs first so an email gets the
     * clearer message.
     */
    public const POSITION_REGEX = "/^[\\pL\\pM\\pN .,\\-'()\\/&]+$/uD";
    public const POSITION_MESSAGE = 'Enter your job position, e.g. Instructor I';

    public static function positionRules(): array
    {
        return ['bail', 'required', 'string', 'min:2', 'max:100', 'not_regex:/@/', 'regex:' . self::POSITION_REGEX];
    }

    public static function positionMessages(): array
    {
        return [
            'position.required' => self::POSITION_MESSAGE,
            'position.string' => self::POSITION_MESSAGE,
            'position.not_regex' => self::POSITION_MESSAGE,
            'position.min' => 'Position must be 2 to 100 characters.',
            'position.max' => 'Position must be 2 to 100 characters.',
            'position.regex' => "Position may use letters, numbers, spaces and . , - ' ( ) / & only.",
        ];
    }

    protected $fillable = [
        'name', 'first_name', 'middle_name', 'last_name', 'email', 'password', 'employee_id', 'contact_number', 'college', 'department', 'role_id',
        'position', 'email_verified_at', 'is_active', 'registration_reviewed_by', 'registration_rejected_at',
        'registration_rejection_reason', 'last_login_at', 'requested_role_id',
    ];

    protected $hidden = ['password', 'remember_token'];

    protected $casts = [
        'email_verified_at' => 'datetime',
        'is_active' => 'boolean',
        'registration_rejected_at' => 'datetime',
        'last_login_at' => 'datetime',
    ];

    /**
     * A self-registered account is pending until a Program Leader approves or
     * rejects it. Rejected accounts stay on record for audit purposes.
     */
    public function isPendingRegistration(): bool
    {
        return $this->role_id === null && $this->registration_rejected_at === null;
    }

    // Projects this user is attached to, with role pivot data
    public function projects()
    {
        return $this->belongsToMany(Project::class, 'project_user')
            ->using(ProjectUser::class)
            ->withPivot('role_id', 'assigned_at')
            ->withTimestamps();
    }

    public function projectUsers()
    {
        return $this->hasMany(ProjectUser::class);
    }

    public function primaryRole()
    {
        return $this->belongsTo(Role::class, 'role_id');
    }

    /**
     * The role chosen on Create account (null on older requests and on
     * accounts made by the Program Leader). Used when the request is approved.
     */
    public function requestedRole()
    {
        return $this->belongsTo(Role::class, 'requested_role_id');
    }

    public function recordedExpenses()
    {
        return $this->hasMany(Expense::class, 'recorded_by');
    }

    public function verifiedExpenses()
    {
        return $this->hasMany(Expense::class, 'verified_by');
    }

    public function payrolls()
    {
        return $this->hasMany(Payroll::class, 'personnel_id');
    }

    public function auditTrails()
    {
        return $this->hasMany(AuditTrail::class);
    }

    /*
     * "My projects" resolver: the ONE rule every page, API, badge count and
     * notification recipient lookup uses. A person holds role R on project P
     * when a project_user row (P, person, R) exists, which is exactly what
     * the Program Leader sets in Projects and in Users and roles. A person may
     * have more than one row on a project (legacy and seeded data); each row
     * counts, so no row is ever "hidden" behind another one.
     */

    /**
     * Every role slug this user holds on the project, oldest row first.
     *
     * @return array<int, string>
     */
    public function rolesOn(Project|int $project): array
    {
        $projectId = $project instanceof Project ? $project->getKey() : $project;

        return $this->projectUsers()
            ->where('project_id', $projectId)
            ->with('role')
            ->orderBy('id')
            ->get()
            ->map(fn (ProjectUser $row) => $row->role?->slug)
            ->filter()
            ->unique()
            ->values()
            ->all();
    }

    /**
     * The one role to show for this project: the user's account role when
     * they hold it there, otherwise their oldest row's role. Permission checks
     * use hasRoleOn() instead, so a second row never takes a role away.
     */
    public function roleOn(Project|int $project): ?string
    {
        return self::displayRole($this->rolesOn($project), $this->primaryRole?->slug);
    }

    /** @param array<int, string> $roles */
    public static function displayRole(array $roles, ?string $accountRole): ?string
    {
        if ($accountRole !== null && in_array($accountRole, $roles, true)) {
            return $accountRole;
        }

        return $roles[0] ?? null;
    }

    /** True when the user holds (any of) the role(s) on the project. */
    public function hasRoleOn(Project|int $project, string|array $roleSlugs): bool
    {
        return array_intersect((array) $roleSlugs, $this->rolesOn($project)) !== [];
    }

    /**
     * "My projects" for one role: the ids of the projects where the user
     * holds that project role.
     *
     * @return array<int, int>
     */
    public function projectIdsAs(string $roleSlug): array
    {
        return $this->projectUsers()
            ->whereHas('role', fn ($query) => $query->where('slug', $roleSlug))
            ->pluck('project_id')
            ->map(fn ($id) => (int) $id)
            ->unique()
            ->values()
            ->all();
    }

    public function isProgramLeader(): bool
    {
        return $this->primaryRole?->slug === 'program-leader';
    }

    /**
     * The workspace switcher (GET /api/me): one row per project the user is
     * assigned to, with their role there. Active projects first, then the
     * completed and terminated ones (`past`), each group by code. Empty for
     * the Program Leader (program-wide) and for a pending account.
     *
     * @return array<int, array{project_id: int, code: ?string, title: string, status: string, role_slug: string, role_label: string, past: bool}>
     */
    public function workspaces(): array
    {
        if ($this->role_id === null || $this->isProgramLeader()) {
            return [];
        }

        $labels = \App\Services\ProgramUserService::ROLE_LABELS;
        $accountRole = $this->primaryRole?->slug;

        return $this->projectUsers()
            ->with(['role', 'project'])
            ->orderBy('id')
            ->get()
            // Archived projects leave the switcher (ProjectArchiveService).
            ->filter(fn (ProjectUser $row) => $row->project !== null && $row->role !== null && ! $row->project->isArchived())
            ->groupBy('project_id')
            ->map(function ($rows) use ($labels, $accountRole) {
                $project = $rows->first()->project;
                // One role per project; older data with two rows shows one (see roleOn()).
                $slug = self::displayRole($rows->map(fn (ProjectUser $row) => $row->role->slug)->unique()->values()->all(), $accountRole);
                $past = $project->isClosed();

                return [
                    'project_id' => (int) $project->id,
                    'code' => $project->code,
                    'title' => $project->title,
                    'status' => Project::statusLabel($project->lifecycleStatus()),
                    'role_slug' => $slug,
                    'role_label' => $labels[$slug] ?? $slug,
                    'past' => $past,
                ];
            })
            ->sortBy(fn (array $row) => [$row['past'] ? 1 : 0, (string) $row['code'], $row['project_id']])
            ->values()
            ->all();
    }

    /**
     * Project scoping: the Program Leader sees every project; everyone else
     * only the projects they are assigned to. Null means "all projects".
     *
     * @return array<int, int>|null
     */
    public function accessibleProjectIds(): ?array
    {
        if ($this->isProgramLeader()) {
            return null;
        }

        return $this->projectUsers()->pluck('project_id')->map(fn ($id) => (int) $id)->all();
    }

    /**
     * Personnel pay (honoraria per person, payroll rows, the payroll register
     * and payroll files): the Program Leader, and the project's Project
     * Leader, Finance/Admin and Research Assistants. A Researcher sees
     * payroll only as totals (budget, transactions, Form B), never per person.
     */
    public function canSeePersonnelPay(Project|int $project): bool
    {
        if ($this->isProgramLeader()) {
            return true;
        }

        return $this->hasRoleOn($project, ['project-leader', 'finance-admin', 'research-assistant']);
    }

    public function canAccessProject(Project|int $project): bool
    {
        if ($this->isProgramLeader()) {
            return true;
        }

        $projectId = $project instanceof Project ? $project->getKey() : $project;

        return $this->projectUsers()->where('project_id', $projectId)->exists();
    }
}
