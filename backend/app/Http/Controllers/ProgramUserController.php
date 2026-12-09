<?php

namespace App\Http\Controllers;

use App\Models\Project;
use App\Models\User;
use App\Services\AvatarStorage;
use App\Services\ProgramUserService;
use App\Support\AcademicUnits;
use App\Support\Paging;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

class ProgramUserController extends Controller
{
    public function __construct(private ProgramUserService $users)
    {
    }

    public function registrations()
    {
        $users = $this->users->pendingRegistrations();

        return response()->json([
            'users' => $users,
            'counts' => ['pending' => $users->count()],
            // Account roles for the Review panel; project roles for its assignment rows.
            'roles' => $this->roleOptions(ProgramUserService::ASSIGNABLE_ROLES),
            'project_roles' => $this->roleOptions(ProgramUserService::PROJECT_ROLES),
            'projects' => $this->projectOptions(),
        ]);
    }

    /** Pending count only, for the "Users and roles" menu badge. */
    public function registrationCount()
    {
        return response()->json(['counts' => ['pending' => User::query()
            ->whereNull('role_id')
            ->whereNull('registration_rejected_at')
            ->count()]]);
    }

    /**
     * Approve with the account role and optional project assignments (one
     * transaction), or reject with a reason. Without assignments this is
     * the earlier "approve, then Manage" flow.
     */
    public function decideRegistration(Request $request, User $user)
    {
        $data = $request->validate([
            'decision' => ['required', Rule::in(['approved', 'rejected'])],
            // Needed only for older requests: a request with a role chosen
            // on Create account is approved with that role.
            'role' => [
                'bail', 'nullable', 'string',
                Rule::requiredIf(fn () => $request->input('decision') === 'approved' && $user->requested_role_id === null),
                'not_in:program-leader', Rule::in(ProgramUserService::ASSIGNABLE_ROLES),
            ],
            'remarks' => ['nullable', 'string', 'max:2000', 'required_if:decision,rejected'],
            'assignments' => ['nullable', 'array', 'max:50'],
            'assignments.*.project_id' => ['required', 'integer', 'exists:projects,id'],
            // Optional: the role on each project is the account role.
            'assignments.*.role' => ['nullable', 'string'],
        ], [
            'remarks.required_if' => 'A reason for rejection is required.',
            'role.required' => 'Choose a role for this account.',
            'role.not_in' => ProgramUserService::PROGRAM_LEADER_NOT_ASSIGNABLE,
            'assignments.*.project_id.required' => 'Choose a project.',
            'assignments.*.project_id.exists' => 'This project no longer exists.',
        ]);

        $user = $this->users->decideRegistration(
            $user,
            $data['decision'],
            $data['role'] ?? null,
            $data['remarks'] ?? null,
            $request->user(),
            $data['assignments'] ?? []
        );

        $assigned = $user->projectUsers->count();

        return response()->json([
            'message' => $data['decision'] === 'approved'
                ? ($assigned > 0
                    ? 'Account approved with its role and ' . $assigned . ' project assignment' . ($assigned === 1 ? '' : 's') . '.'
                    : 'Account approved and role assigned. You can now assign the user to a project.')
                : 'Registration rejected. The user has been notified.',
            'user' => $this->userPayload($user),
        ]);
    }

    /** Id, title, code, status and current Project Leader of every project. */
    protected function projectOptions(): array
    {
        return $this->users->assignableProjects();
    }

    /**
     * One row per person. Filters: q (name or email; employee ID also matches older accounts), role, project,
     * status (active by default, inactive, all), user (focus), page, per_page (5–100, default Paging::DEFAULT_PER_PAGE).
     */
    public function index(Request $request)
    {
        $data = $request->validate([
            'q' => ['nullable', 'string', 'max:100'],
            'role' => ['nullable', 'string', Rule::in(ProgramUserService::ACCOUNT_ROLES)],
            'project' => ['nullable', 'integer'],
            'status' => ['nullable', Rule::in(['active', 'inactive', 'all'])],
            'user' => ['nullable', 'integer'],
            'page' => ['nullable', 'integer', 'min:1'],
            'per_page' => Paging::rules(),
        ]);

        $directory = $this->users->directory($data, $request->user());

        return response()->json($directory + [
            // Roles that can be given (Change account role); never Program Leader.
            'roles' => $this->roleOptions(ProgramUserService::ASSIGNABLE_ROLES),
            'project_roles' => $this->roleOptions(ProgramUserService::PROJECT_ROLES),
            'projects' => $this->projectOptions(),
            'assignable_users' => $this->users->assignableUsers(),
        ]);
    }

    public function updateDetails(Request $request, User $user)
    {
        // The employee ID is no longer edited here: one sent anyway is ignored
        // (the column and saved values stay).
        $request->merge([
            'email' => strtolower(trim((string) $request->input('email'))),
            'name' => trim((string) $request->input('name')),
            'position' => trim((string) $request->input('position')) ?: null,
        ] + ($request->has('contact_number') ? ['contact_number' => trim((string) $request->input('contact_number')) ?: null] : []));

        abort_if($user->role_id === null, 422, 'Pending registrations are reviewed above, not edited here.');

        // A saved contact number that does not match is kept only while
        // unchanged; a new or changed one must match.
        $contactChanged = $request->input('contact_number') !== (trim((string) $user->contact_number) ?: null);

        // The Edit user form sends First / Middle / Last name; `name` is then
        // built from them (User::displayName). An older client sends `name`
        // only, which is saved as typed.
        $splitName = $request->has('first_name') || $request->has('last_name');
        if ($splitName) {
            $request->merge(['name' => User::displayName(
                (string) $request->input('first_name'),
                (string) $request->input('middle_name'),
                (string) $request->input('last_name')
            )]);
        }

        // Same for the name: a saved one is kept while unchanged (the name
        // parts are checked only when the full name they make changes).
        $nameChanged = $request->input('name') !== trim((string) $user->name);
        $partRules = fn (bool $required, int $max) => $nameChanged
            ? ($required ? User::nameRules($max) : User::optionalNameRules($max))
            : [$required ? 'required' : 'nullable', 'string', 'max:' . $max];

        // Position and college / unit: required, same rules as Create account.
        // College fields not sent: the saved ones are kept (an older client);
        // a saved pair not in the list is kept while unchanged (AcademicUnits::check).
        // Email uniqueness is case-insensitive: emails are stored lowercase.
        $data = AcademicUnits::validateRequest($request, ($splitName ? [
            'first_name' => $partRules(true, 255),
            'middle_name' => $partRules(false, 100),
            'last_name' => $partRules(true, 255),
        ] : []) + [
            'name' => $nameChanged ? User::nameRules() : ['required', 'string', 'max:255'],
            'position' => User::positionRules(),
            'email' => ['required', 'email:rfc', 'max:255', Rule::unique('users', 'email')->ignore($user->id)],
            // Optional; sent by the Edit details form (absent = left as it is).
            'contact_number' => $contactChanged ? array_merge(['sometimes'], User::contactNumberRules()) : ['sometimes', 'nullable', 'string', 'max:50'],
        ], User::nameMessages() + User::contactNumberMessages() + User::positionMessages() + [
            'email.unique' => 'Another account already uses this email.',
        ], required: true, existing: $user);

        $user = $this->users->updateDetails($user, $data, $request->user());

        return response()->json([
            'message' => 'Account details updated.',
            'user' => $this->userPayload($user),
        ]);
    }

    public function store(Request $request)
    {
        $request->merge([
            'email' => strtolower(trim((string) $request->input('email'))),
            // Add user no longer asks for it; the column and older values stay.
            'employee_id' => strtoupper(trim((string) $request->input('employee_id'))) ?: null,
        ]);

        $data = AcademicUnits::validateRequest($request, [
            'first_name' => User::nameRules(),
            'middle_name' => User::optionalNameRules(100),
            'last_name' => User::nameRules(),
            'email' => [
                'required', 'email:rfc', 'max:255',
                'unique:users,email',
            ],
            'employee_id' => ['nullable', 'string', 'max:255', 'regex:/^MSU-\d{5}$/i', 'unique:users,employee_id'],
            'position' => ['required', 'string', 'max:255'],
            'contact_number' => User::contactNumberRules(),
            'role' => ['bail', 'required', 'string', 'not_in:program-leader', Rule::in(ProgramUserService::ASSIGNABLE_ROLES)],
        ], User::nameMessages() + User::contactNumberMessages() + [
            'role.not_in' => ProgramUserService::PROGRAM_LEADER_NOT_ASSIGNABLE,
        ]);

        $user = $this->users->addUser($data, $request->user());

        $emailed = $this->users->setupEmailSent();

        return response()->json([
            'message' => $emailed
                ? 'Account created. A password setup link has been emailed to the user.'
                : 'Account created, but the setup email could not be sent. Ask the user to use "Forgot password" on the sign-in page.',
            'setup_email_sent' => $emailed,
            'user' => $this->userPayload($user),
        ], 201);
    }

    public function updateStatus(Request $request, User $user)
    {
        $data = $request->validate([
            'is_active' => ['required', 'boolean'],
            // A reason is required to deactivate, optional to reactivate.
            'reason' => ['nullable', 'string', 'max:1000', 'required_if:is_active,false,0'],
        ], [
            'reason.required_if' => 'A reason is required to deactivate an account.',
        ]);

        $user = $this->users->setActive(
            $user,
            (bool) $data['is_active'],
            $data['reason'] ?? null,
            $request->user()
        );

        return response()->json([
            'message' => $user->is_active ? 'Account reactivated.' : 'Account deactivated.',
            'user' => $this->userPayload($user),
        ]);
    }

    public function updateRole(Request $request, User $user)
    {
        $data = $request->validate([
            'role' => ['bail', 'required', 'string', 'not_in:program-leader', Rule::in(ProgramUserService::ASSIGNABLE_ROLES)],
            'reason' => ['nullable', 'string', 'max:1000'],
        ], [
            'role.not_in' => ProgramUserService::PROGRAM_LEADER_NOT_ASSIGNABLE,
        ]);

        $user = $this->users->updatePrimaryRole(
            $user,
            $data['role'],
            $data['reason'] ?? null,
            $request->user()
        );

        return response()->json([
            'message' => 'Role updated.',
            'user' => $this->userPayload($user),
        ]);
    }

    /**
     * Transfer Program Leader role: the target (an active account) becomes
     * Program Leader, the current one is deactivated and signed out. The
     * current Program Leader's password confirms it.
     */
    public function transferProgramLeader(Request $request)
    {
        $data = $request->validate([
            'user_id' => ['required', 'integer', 'exists:users,id'],
            'password' => ['required', 'string'],
        ], [
            'user_id.required' => 'Choose the new Program Leader.',
            'user_id.exists' => 'Choose the new Program Leader.',
            'password.required' => 'Enter your password to confirm.',
        ]);

        $result = $this->users->transferProgramLeader($request->user(), User::findOrFail($data['user_id']), $data['password']);
        $user = $result['user'];

        // The previous Program Leader is signed out of this session too.
        \Illuminate\Support\Facades\Auth::guard('web')->logout();
        if ($request->hasSession()) {
            $request->session()->invalidate();
            $request->session()->regenerateToken();
        }

        return response()->json([
            'message' => 'Program Leader role transferred to ' . $user->name . '. Your account is now deactivated.',
            'user' => $this->userPayload($user->load('primaryRole')),
            'removed_assignments' => $result['removed_assignments'],
        ]);
    }

    public function assign(Request $request)
    {
        $data = $request->validate([
            'user_id' => ['required', 'integer', 'exists:users,id'],
            'project_id' => ['required', 'integer', 'exists:projects,id'],
            // The role on this project (one per person per project). Older
            // clients send none: the account role is used.
            'role' => ['bail', 'nullable', 'string', 'not_in:program-leader', Rule::in(ProgramUserService::PROJECT_ROLES)],
        ], [
            'user_id.required' => 'Choose a user.',
            'project_id.required' => 'Choose a project.',
            'role.not_in' => 'Program Leaders oversee every project and are not assigned to one.',
            'role.in' => 'Choose a role on this project: Project Leader, Researcher, Research Assistant or Finance/Admin Staff.',
        ]);

        $user = User::findOrFail($data['user_id']);
        $project = Project::findOrFail($data['project_id']);

        $assignment = $this->users->assign($user, $project, $data['role'] ?? null, $request->user());
        $label = ProgramUserService::ROLE_LABELS[$assignment->role->slug] ?? $assignment->role->name;

        return response()->json([
            'message' => 'Assigned to ' . ($project->code ?: $project->title) . ' as ' . $label . '.',
            'user' => $this->userPayload($user->fresh()->load('primaryRole', 'projectUsers.project', 'projectUsers.role')),
        ], 201);
    }

    public function updateAssignment(Request $request, User $user, Project $project)
    {
        // "Fix": the role becomes the account role; a different one is refused.
        $data = $request->validate([
            'role' => ['nullable', 'string'],
            'reason' => ['nullable', 'string', 'max:1000'],
        ]);

        $this->users->updateAssignment($user, $project, $data['role'] ?? null, $request->user(), $data['reason'] ?? null);

        return response()->json([
            'message' => 'Role on this project now matches the account role.',
            'user' => $this->userPayload($user->fresh()->load('primaryRole', 'projectUsers.project', 'projectUsers.role')),
        ]);
    }

    public function removeAssignment(Request $request, User $user, Project $project)
    {
        $data = $request->validate([
            'reason' => ['required', 'string', 'max:1000'],
        ], [
            'reason.required' => 'A reason is required to remove someone from a project.',
        ]);

        $this->users->removeAssignment($user, $project, $request->user(), $data['reason'] ?? null);

        return response()->json([
            'message' => 'User removed from project.',
            'user' => $this->userPayload($user->fresh()->load('primaryRole', 'projectUsers.project', 'projectUsers.role')),
        ]);
    }

    protected function userPayload(User $user): array
    {
        $slug = $user->primaryRole?->slug;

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
            'role' => $slug ? (AuthController::SLUG_TO_CODE[$slug] ?? null) : null,
            'role_slug' => $slug,
            'role_label' => $user->primaryRole?->name,
            'status' => $user->is_active ? 'Active' : 'Inactive',
            'is_active' => (bool) $user->is_active,
            'avatar_url' => AvatarStorage::url($user),
        ];
    }

    /**
     * @param array<int, string> $slugs
     * @return array<int, array{slug: string, label: string}>
     */
    protected function roleOptions(array $slugs): array
    {
        return array_map(fn (string $slug) => [
            'slug' => $slug,
            'label' => ProgramUserService::ROLE_LABELS[$slug] ?? $slug,
        ], $slugs);
    }
}
