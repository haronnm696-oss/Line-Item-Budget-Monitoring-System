<?php

namespace Tests\Feature;

use App\Http\Controllers\AuthController;
use App\Models\AuditTrail;
use App\Models\FundingAgency;
use App\Models\Project;
use App\Models\ProjectUser;
use App\Models\Role;
use App\Models\User;
use App\Notifications\AccountApprovedNotification;
use App\Notifications\AccountRejectedNotification;
use App\Notifications\NewRegistrationPendingNotification;
use App\Notifications\RegistrationAttemptNotification;
use App\Services\ProgramUserService;
use Illuminate\Foundation\Http\Events\RequestHandled;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Notification;
use Tests\TestCase;

/**
 * Pending registration review hardening: who may review, the role
 * whitelist, double decisions, project rules, the data sent to the panel,
 * registration abuse, position validation and the audit entry.
 */
class RegistrationSecurityTest extends TestCase
{
    use RefreshDatabase;

    // ---- a. Authorization ----------------------------------------------

    public function test_only_an_active_program_leader_can_list_view_approve_or_reject(): void
    {
        Notification::fake();
        $pending = $this->pendingUser();

        foreach (['project-leader', 'research-assistant', 'researcher', 'finance-admin'] as $slug) {
            $user = $this->userWithRole($slug);
            $this->actingAs($user)->getJson('/api/program/registrations')->assertForbidden();
            $this->actingAs($user)->getJson('/api/program/registrations/count')->assertForbidden();
            $this->actingAs($user)->postJson("/api/program/registrations/{$pending->id}/decision", ['decision' => 'approved', 'role' => 'researcher'])->assertForbidden();
            $this->actingAs($user)->postJson("/api/program/registrations/{$pending->id}/decision", ['decision' => 'rejected', 'remarks' => 'No.'])->assertForbidden();
        }

        // The older queue (Finance/Admin could approve there) is gone.
        $leader = $this->userWithRole('program-leader');
        $this->actingAs($leader)->getJson('/api/users/pending')->assertNotFound();
        $this->actingAs($leader)->patchJson("/api/users/{$pending->id}/approve", ['role' => 'researcher'])->assertNotFound();

        // A deactivated Program Leader is refused as well.
        $inactive = $this->userWithRole('program-leader');
        $inactive->update(['is_active' => false]);
        $this->actingAs($inactive)->getJson('/api/program/registrations')->assertUnauthorized();

        // Signed out.
        auth()->guard('web')->logout();
        $this->getJson('/api/program/registrations')->assertUnauthorized();

        $this->assertNull($pending->fresh()->role_id);
        $this->assertNull($pending->fresh()->registration_rejected_at);
        Notification::assertNothingSent();
    }

    public function test_an_unknown_or_already_reviewed_request_leaks_nothing(): void
    {
        Notification::fake();
        $leader = $this->userWithRole('program-leader');
        $approved = $this->userWithRole('researcher');

        $this->actingAs($leader)
            ->postJson('/api/program/registrations/999999/decision', ['decision' => 'approved', 'role' => 'researcher'])
            ->assertNotFound()
            ->assertJsonMissing(['email' => $approved->email]);

        $response = $this->actingAs($leader)
            ->postJson("/api/program/registrations/{$approved->id}/decision", ['decision' => 'rejected', 'remarks' => 'No.'])
            ->assertStatus(409)
            ->assertJsonPath('message', ProgramUserService::REGISTRATION_GONE);
        $this->assertArrayNotHasKey('user', $response->json());

        $this->assertNull($approved->fresh()->registration_rejected_at);
        // An approved account is never in the pending list.
        $this->assertNotContains($approved->id, collect($this->actingAs($leader)->getJson('/api/program/registrations')->json('users'))->pluck('id'));
    }

    // ---- b. Role whitelist ------------------------------------------------

    public function test_approve_accepts_only_the_assignable_roles(): void
    {
        Notification::fake();
        $leader = $this->userWithRole('program-leader');
        $pending = $this->pendingUser();

        foreach (['program-leader', 'admin', 'Program Leader', 'PRG', ''] as $role) {
            $this->actingAs($leader)
                ->postJson("/api/program/registrations/{$pending->id}/decision", ['decision' => 'approved', 'role' => $role])
                ->assertStatus(422)
                ->assertJsonValidationErrors('role');
        }

        $this->assertNull($pending->fresh()->role_id);
        $roles = collect($this->actingAs($leader)->getJson('/api/program/registrations')->json('roles'))->pluck('slug')->all();
        $this->assertSame(ProgramUserService::ASSIGNABLE_ROLES, $roles);
        Notification::assertNothingSent();
    }

    // ---- c. State and race safety -------------------------------------------

    public function test_a_second_decision_returns_409_and_sends_no_second_email(): void
    {
        Notification::fake();
        $leader = $this->userWithRole('program-leader');
        $pending = $this->pendingUser();
        $url = "/api/program/registrations/{$pending->id}/decision";

        $this->actingAs($leader)->postJson($url, ['decision' => 'approved', 'role' => 'researcher'])->assertOk();
        // Double-click, then a reject from another tab.
        $this->actingAs($leader)->postJson($url, ['decision' => 'approved', 'role' => 'researcher'])
            ->assertStatus(409)->assertJsonPath('message', ProgramUserService::REGISTRATION_GONE);
        $this->actingAs($leader)->postJson($url, ['decision' => 'rejected', 'remarks' => 'Duplicate.'])->assertStatus(409);

        $this->assertSame('researcher', $pending->fresh()->primaryRole->slug);
        $this->assertNull($pending->fresh()->registration_rejected_at);
        Notification::assertSentToTimes($pending, AccountApprovedNotification::class, 1);
        Notification::assertNotSentTo($pending, AccountRejectedNotification::class);
        $this->assertSame(1, AuditTrail::where('model_type', 'User')->where('model_id', $pending->id)->whereIn('action', ['approved', 'rejected'])->count());
    }

    public function test_a_rejected_request_cannot_be_approved_or_rejected_again(): void
    {
        Notification::fake();
        $leader = $this->userWithRole('program-leader');
        $pending = $this->pendingUser();
        $url = "/api/program/registrations/{$pending->id}/decision";

        $this->actingAs($leader)->postJson($url, ['decision' => 'rejected', 'remarks' => 'Not staff.'])->assertOk();
        $this->actingAs($leader)->postJson($url, ['decision' => 'approved', 'role' => 'researcher'])->assertStatus(409);
        $this->actingAs($leader)->postJson($url, ['decision' => 'rejected', 'remarks' => 'Again.'])->assertStatus(409);

        $this->assertNull($pending->fresh()->role_id);
        $this->assertSame('Not staff.', $pending->fresh()->registration_rejection_reason);
        Notification::assertSentToTimes($pending, AccountRejectedNotification::class, 1);
    }

    public function test_the_decision_locks_the_applicant_row(): void
    {
        $source = file_get_contents(app_path('Services/ProgramUserService.php'));
        $this->assertMatchesRegularExpression(
            '/AuditLogger::transaction\(function \(\) use \(\$user, \$decision.*?lockForUpdate\(\).*?isPendingRegistration\(\).*?abort\(409/s',
            $source
        );
    }

    // ---- d. Project assignment rules ---------------------------------------

    public function test_project_rules_are_enforced_on_the_server(): void
    {
        Notification::fake();
        $leader = $this->userWithRole('program-leader');
        $url = fn (User $user) => "/api/program/registrations/{$user->id}/decision";

        // The project must exist.
        $pending = $this->pendingUser();
        $this->actingAs($leader)->postJson($url($pending), [
            'decision' => 'approved', 'role' => 'researcher', 'assignments' => [['project_id' => 999999]],
        ])->assertStatus(422)->assertJsonValidationErrors('assignments.0.project_id');

        // The project must be active (not completed or terminated).
        $ended = $this->project('Ended', now()->subYears(2), now()->subMonth());
        $ended->update(['status' => Project::STATUS_COMPLETED]);
        $this->actingAs($leader)->postJson($url($pending), [
            'decision' => 'approved', 'role' => 'researcher', 'assignments' => [['project_id' => $ended->id]],
        ])->assertStatus(422)->assertJsonPath('errors', ['assignments.0.project_id' => ["{$ended->title} is completed. Choose an active project."]]);
        $this->assertNull($pending->fresh()->role_id);

        // A Project Leader leads one project: two rows are refused.
        [$a, $b] = [$this->project('A'), $this->project('B')];
        $this->actingAs($leader)->postJson($url($pending), [
            'decision' => 'approved', 'role' => 'project-leader',
            'assignments' => [['project_id' => $a->id], ['project_id' => $b->id]],
        ])->assertStatus(422)->assertJsonValidationErrors('assignments');

        // A project that already has a Project Leader is refused.
        $current = $this->userWithRole('project-leader');
        ProjectUser::create(['user_id' => $current->id, 'project_id' => $a->id, 'role_id' => $this->roleId('project-leader'), 'assigned_at' => now()]);
        $this->actingAs($leader)->postJson($url($pending), [
            'decision' => 'approved', 'role' => 'project-leader', 'assignments' => [['project_id' => $a->id]],
        ])->assertStatus(422)->assertJsonValidationErrors('assignments.0.project_id');

        // A role on the row different from the account role is refused.
        $this->actingAs($leader)->postJson($url($pending), [
            'decision' => 'approved', 'role' => 'researcher', 'assignments' => [['project_id' => $b->id, 'role' => 'project-leader']],
        ])->assertStatus(422)->assertJsonValidationErrors('assignments.0.role');

        $this->assertNull($pending->fresh()->role_id);
        $this->assertSame(0, ProjectUser::where('user_id', $pending->id)->count());
        Notification::assertNothingSent();

        // The panel is told which projects are active.
        $projects = collect($this->actingAs($leader)->getJson('/api/program/registrations')->json('projects'))->keyBy('id');
        $this->assertFalse($projects[$ended->id]['active']);
        $this->assertTrue($projects[$b->id]['active']);
    }

    // ---- e. Data exposure ---------------------------------------------------

    public function test_the_pending_list_returns_only_the_fields_the_panel_shows(): void
    {
        $leader = $this->userWithRole('program-leader');
        $this->pendingUser();

        $row = $this->actingAs($leader)->getJson('/api/program/registrations')->assertOk()->json('users.0');
        $this->assertSame(ProgramUserService::PENDING_FIELDS, array_keys($row));
        foreach (['password', 'remember_token', 'employee_id', 'email_verified_at', 'registration_reviewed_by', 'is_active', 'avatar_path'] as $hidden) {
            $this->assertArrayNotHasKey($hidden, $row);
        }
    }

    // ---- f. Input safety ----------------------------------------------------

    public function test_registration_trims_lowercases_and_caps_lengths(): void
    {
        $this->postJson('/api/register', $this->registerPayload([
            'first_name' => '  Nora  ',
            'email' => '  Nora.Applicant@Example.COM ',
            'position' => '  Instructor I  ',
        ]))->assertCreated();

        $user = User::where('email', 'nora.applicant@example.com')->firstOrFail();
        $this->assertSame('Nora Applicant', $user->name);
        $this->assertSame('Instructor I', $user->position);

        $this->postJson('/api/register', $this->registerPayload(['email' => 'long@example.com', 'first_name' => str_repeat('a', 101)]))
            ->assertStatus(422)->assertJsonValidationErrors('first_name');
        $this->postJson('/api/register', $this->registerPayload(['email' => str_repeat('a', 250) . '@example.com']))
            ->assertStatus(422)->assertJsonValidationErrors('email');
        $this->postJson('/api/register', $this->registerPayload(['email' => 'contact@example.com', 'contact_number' => '0917123456789']))
            ->assertStatus(422)->assertJsonValidationErrors('contact_number');
    }

    public function test_applicant_text_in_the_program_leader_email_is_escaped(): void
    {
        $leader = $this->userWithRole('program-leader');
        $applicant = $this->pendingUser([
            'name' => '<script>alert(1)</script> [Click here](https://evil.example)',
            'position' => 'Instructor I',
        ]);

        $html = (string) (new NewRegistrationPendingNotification($applicant))->toMail($leader)->render();

        $this->assertStringNotContainsString('<script>', $html);
        $this->assertStringContainsString('&lt;script&gt;', $html);
        $this->assertStringNotContainsString('href="https://evil.example"', $html);
    }

    // ---- g. Abuse -------------------------------------------------------------

    public function test_the_response_is_identical_for_a_new_a_rejected_and_a_taken_address(): void
    {
        Notification::fake();
        $this->userWithRole('program-leader');
        $this->rejectedUser(['email' => 'rejected@example.com']);
        $this->pendingUser(['email' => 'pending@example.com']);
        $this->userWithRole('researcher')->update(['email' => 'active@example.com']);

        $responses = [];
        foreach (['fresh@example.com', 'REJECTED@example.com', 'Pending@Example.com', 'active@example.com'] as $i => $email) {
            $responses[$email] = $this->withServerVariables(['REMOTE_ADDR' => "10.4.0.$i"])
                ->postJson('/api/register', $this->registerPayload(['email' => $email]));
        }

        $first = reset($responses);
        foreach ($responses as $email => $response) {
            $response->assertCreated();
            $this->assertSame($first->getContent(), $response->getContent(), $email);
            $this->assertSame((string) strlen($response->getContent()), $response->headers->get('Content-Length'), $email);
        }
        $this->assertSame(['message', 'pending'], collect(array_keys($first->json()))->sort()->values()->all());
    }

    public function test_a_rejected_email_registering_again_is_reopened_as_pending_with_the_new_details(): void
    {
        Notification::fake();
        $leader = $this->userWithRole('program-leader');
        $rejected = $this->rejectedUser(['email' => 'again@example.com']);
        $oldHash = $rejected->password;

        $this->postJson('/api/register', $this->registerPayload([
            'email' => 'Again@Example.com',
            'first_name' => 'Renata',
            'last_name' => 'Resubmit',
            'position' => 'Instructor II',
            'contact_number' => '09181112222',
            'password' => 'N3w!Secret#Pass',
        ]))->assertCreated();

        $row = $rejected->fresh();
        $this->assertSame(1, User::where('email', 'again@example.com')->count(), 'the same row, no second account');
        $this->assertTrue($row->isPendingRegistration());
        $this->assertNull($row->registration_rejected_at);
        $this->assertNull($row->registration_rejection_reason);
        $this->assertNull($row->registration_reviewed_by);
        $this->assertFalse($row->is_active);
        $this->assertNull($row->role_id);
        $this->assertSame('Renata Resubmit', $row->name);
        $this->assertSame('Instructor II', $row->position);
        $this->assertSame('09181112222', $row->contact_number);
        $this->assertNotSame($oldHash, $row->password);
        $this->assertTrue(Hash::check('N3w!Secret#Pass', $row->password));

        // Back in the Program Leader's queue, and notified like a new request.
        Notification::assertSentToTimes($leader, NewRegistrationPendingNotification::class, 1);
        Notification::assertNotSentTo($row, RegistrationAttemptNotification::class);
        $ids = collect($this->actingAs($leader)->getJson('/api/program/registrations')->json('users'))->pluck('id');
        $this->assertContains($row->id, $ids);

        // One audit entry, with the old and new details and no password.
        $entry = AuditTrail::where('model_type', 'User')->where('model_id', $row->id)->where('action', 'registration_resubmitted')->sole();
        $this->assertSame($row->id, (int) $entry->user_id);
        $this->assertSame('Pending Person', $entry->old_values['name']);
        $this->assertSame('Not staff.', $entry->old_values['registration_rejection_reason']);
        $this->assertSame('Renata Resubmit', $entry->new_values['name']);
        $this->assertNull($entry->new_values['registration_rejected_at']);
        $this->assertStringNotContainsString('password', json_encode([$entry->old_values, $entry->new_values]));
        $this->assertStringNotContainsString('$2y$', json_encode([$entry->old_values, $entry->new_values]));
        $this->assertSame(0, AuditTrail::where('model_id', $row->id)->where('action', 'updated')->count(), 'no second, automatic entry');

        // It can then be decided again.
        $this->actingAs($leader)->postJson("/api/program/registrations/{$row->id}/decision", ['decision' => 'approved', 'role' => 'researcher'])->assertOk();
    }

    public function test_an_active_or_pending_email_gets_one_notice_and_nothing_is_saved(): void
    {
        Notification::fake();
        $leader = $this->userWithRole('program-leader');
        $pending = $this->pendingUser(['email' => 'pending@example.com']);
        $active = $this->userWithRole('researcher');
        $active->update(['email' => 'active@example.com']);
        $snapshot = fn () => User::orderBy('id')->get()->map(fn (User $user) => $user->only(['id', 'name', 'email', 'password', 'position', 'role_id', 'is_active', 'registration_rejected_at']))->all();
        $before = $snapshot();
        $audits = AuditTrail::count();

        foreach (['PENDING@example.com' => '10.5.0.1', 'active@example.com' => '10.5.0.2'] as $email => $ip) {
            $this->withServerVariables(['REMOTE_ADDR' => $ip])
                ->postJson('/api/register', $this->registerPayload(['email' => $email, 'first_name' => 'Intruder']))
                ->assertCreated();
        }

        $this->assertSame($before, $snapshot());
        $this->assertSame($audits, AuditTrail::count());
        foreach ([$pending, $active] as $owner) {
            Notification::assertSentToTimes($owner, RegistrationAttemptNotification::class, 1);
        }
        Notification::assertNotSentTo($leader, NewRegistrationPendingNotification::class);

        // Sent to that address only, with the fixed text and nothing the requester typed.
        Notification::assertSentTo($active, RegistrationAttemptNotification::class, function ($notification, $channels, $notifiable) use ($active) {
            $mail = $notification->toMail($notifiable);
            $text = implode(' ', array_merge($mail->introLines, $mail->outroLines));

            return $channels === ['mail']
                && $notifiable->routeNotificationFor('mail') === $active->email
                && str_contains($text, RegistrationAttemptNotification::LINE)
                && ! str_contains($text, 'Intruder');
        });
    }

    public function test_the_notice_respects_the_per_email_limit(): void
    {
        Notification::fake();
        $active = $this->userWithRole('researcher');
        $active->update(['email' => 'flood@example.com']);

        for ($i = 0; $i < AuthController::REGISTER_EMAIL_ATTEMPTS + 3; $i++) {
            $this->withServerVariables(['REMOTE_ADDR' => "10.6.0.$i"])
                ->postJson('/api/register', $this->registerPayload(['email' => 'flood@example.com']));
        }

        Notification::assertSentToTimes($active, RegistrationAttemptNotification::class, AuthController::REGISTER_EMAIL_ATTEMPTS);
    }

    public function test_saving_and_emails_happen_only_after_the_response(): void
    {
        Notification::fake();
        $leader = $this->userWithRole('program-leader');
        $active = $this->userWithRole('researcher');
        $active->update(['email' => 'active@example.com']);
        $rejected = $this->rejectedUser(['email' => 'rejected@example.com']);

        // RequestHandled fires once the response is ready, before terminate()
        // runs the after-response work.
        $state = fn () => [
            'users' => User::count(),
            'rejected_at' => (string) $rejected->fresh()->registration_rejected_at,
            'leader_notices' => Notification::sent($leader, NewRegistrationPendingNotification::class)->count(),
            'owner_notices' => Notification::sent($active, RegistrationAttemptNotification::class)->count(),
        ];
        $atResponse = null;
        Event::listen(RequestHandled::class, function () use (&$atResponse, $state) {
            $atResponse = $state();
        });

        foreach (['fresh@example.com' => 1, 'rejected@example.com' => 2, 'active@example.com' => 3] as $email => $n) {
            $before = $state();
            $this->withServerVariables(['REMOTE_ADDR' => "10.7.0.$n"])
                ->postJson('/api/register', $this->registerPayload(['email' => $email]))
                ->assertCreated();

            // Nothing was saved or sent while the response was being built ...
            $this->assertSame($before, $atResponse, $email);
            // ... and something was right after it.
            $this->assertNotSame($before, $state(), $email);
        }

        // ... and everything happened right after it.
        $this->assertSame(1, User::where('email', 'fresh@example.com')->count());
        $this->assertNull($rejected->fresh()->registration_rejected_at);
        Notification::assertSentToTimes($leader, NewRegistrationPendingNotification::class, 2);
        Notification::assertSentToTimes($active, RegistrationAttemptNotification::class, 1);
    }

    public function test_registration_is_rate_limited_per_ip_and_per_email(): void
    {
        // Per email, across different IP addresses.
        for ($i = 0; $i < AuthController::REGISTER_EMAIL_ATTEMPTS; $i++) {
            $this->withServerVariables(['REMOTE_ADDR' => "10.0.0.$i"])
                ->postJson('/api/register', $this->registerPayload(['email' => 'same@example.com']))
                ->assertCreated();
        }
        $this->withServerVariables(['REMOTE_ADDR' => '10.0.0.99'])
            ->postJson('/api/register', $this->registerPayload(['email' => 'same@example.com']))
            ->assertStatus(429);

        // Per IP (route throttle: 5 a minute), with different emails.
        for ($i = 0; $i < 5; $i++) {
            $this->withServerVariables(['REMOTE_ADDR' => '10.1.1.1'])
                ->postJson('/api/register', $this->registerPayload(['email' => "ip$i@example.com"]));
        }
        $this->withServerVariables(['REMOTE_ADDR' => '10.1.1.1'])
            ->postJson('/api/register', $this->registerPayload(['email' => 'ip-last@example.com']))
            ->assertStatus(429);
    }

    // ---- Position validation -------------------------------------------------

    public function test_position_is_required_and_must_be_a_job_title_not_an_email(): void
    {
        $bad = [
            '' => User::POSITION_MESSAGE,
            '   ' => User::POSITION_MESSAGE,
            'nora@example.com' => User::POSITION_MESSAGE,
            'a' => 'Position must be 2 to 100 characters.',
            str_repeat('a', 101) => 'Position must be 2 to 100 characters.',
            'Instructor <b>' => "Position may use letters, numbers, spaces and . , - ' ( ) / & only.",
            'Dean; DROP' => "Position may use letters, numbers, spaces and . , - ' ( ) / & only.",
            'R&D@Officer' => User::POSITION_MESSAGE,
            '&' => 'Position must be 2 to 100 characters.',
        ];
        $i = 0;
        foreach ($bad as $position => $message) {
            // One IP each, so the per-IP route throttle does not interfere.
            $this->withServerVariables(['REMOTE_ADDR' => "10.3.0.$i"])
                ->postJson('/api/register', $this->registerPayload(['email' => 'bad' . $i++ . '@example.com', 'position' => (string) $position]))
                ->assertStatus(422)
                ->assertJsonPath('errors.position.0', $message);
        }

        $good = ['Instructor I', 'Professor VI', 'Asst. Prof. (Part-time)', "Dean's Office Staff / Clerk", 'Señor Researcher, CNSM', 'R&D Officer'];
        foreach ($good as $j => $position) {
            $this->withServerVariables(['REMOTE_ADDR' => "10.2.0.$j"])
                ->postJson('/api/register', $this->registerPayload(['email' => "good$j@example.com", 'position' => $position]))
                ->assertCreated();
            $this->assertSame($position, User::where('email', "good$j@example.com")->value('position'));
        }
    }

    // ---- h. Audit --------------------------------------------------------------

    public function test_approve_and_reject_each_write_one_audit_entry_without_secrets(): void
    {
        Notification::fake();
        $leader = $this->userWithRole('program-leader');
        $approved = $this->pendingUser();
        $rejected = $this->pendingUser();
        $project = $this->project('Audit');

        $this->actingAs($leader)->postJson("/api/program/registrations/{$approved->id}/decision", [
            'decision' => 'approved', 'role' => 'researcher', 'assignments' => [['project_id' => $project->id]],
        ])->assertOk();
        $this->actingAs($leader)->postJson("/api/program/registrations/{$rejected->id}/decision", [
            'decision' => 'rejected', 'remarks' => 'Not MSU staff.',
        ])->assertOk();

        $approval = AuditTrail::where('model_id', $approved->id)->where('action', 'approved')->sole();
        $this->assertSame($leader->id, (int) $approval->user_id);
        $this->assertSame($approved->email, $approval->new_values['applicant_email']);
        $this->assertSame('researcher', $approval->new_values['role']);
        $this->assertSame($project->id, $approval->new_values['assignments'][0]['project_id']);

        $rejection = AuditTrail::where('model_id', $rejected->id)->where('action', 'rejected')->sole();
        $this->assertSame($leader->id, (int) $rejection->user_id);
        $this->assertSame($rejected->email, $rejection->new_values['applicant_email']);
        $this->assertSame('Not MSU staff.', $rejection->reason);

        foreach ([$approval, $rejection] as $entry) {
            $text = json_encode([$entry->old_values, $entry->new_values, $entry->reason]);
            $this->assertStringNotContainsString('password', $text);
            $this->assertStringNotContainsString('$2y$', $text);
            $this->assertStringNotContainsString('token', $text);
        }
    }

    // ---- i. Rejected registrations are kept --------------------------------

    public function test_a_rejected_registration_is_kept_on_record_and_cannot_sign_in(): void
    {
        Notification::fake();
        $leader = $this->userWithRole('program-leader');
        $pending = $this->pendingUser();

        $this->actingAs($leader)->postJson("/api/program/registrations/{$pending->id}/decision", [
            'decision' => 'rejected', 'remarks' => 'Unknown applicant.',
        ])->assertOk();

        $row = User::find($pending->id);
        $this->assertNotNull($row);
        $this->assertNotNull($row->registration_rejected_at);
        $this->assertSame($leader->id, (int) $row->registration_reviewed_by);
        $this->assertFalse($row->is_active);
    }

    // ---- helpers ---------------------------------------------------------------

    private function registerPayload(array $overrides = []): array
    {
        return array_merge([
            'first_name' => 'Nora',
            'last_name' => 'Applicant',
            'email' => 'nora.applicant@example.com',
            'password' => 'Vq7#mLp2!xRt9z',
            'contact_number' => '09171234567',
            'position' => 'Instructor I',
            'college' => 'College of Natural Sciences and Mathematics',
            'department' => 'Mathematics',
        ], $overrides);
    }

    private function roleId(string $slug): int
    {
        return (int) Role::where('slug', $slug)->value('id');
    }

    private function pendingUser(array $overrides = []): User
    {
        return User::create(array_merge([
            'name' => 'Pending Person',
            'first_name' => 'Pending',
            'last_name' => 'Person',
            'email' => 'pending.' . uniqid() . '@example.com',
            'password' => Hash::make('password123'),
            'position' => 'Instructor I',
            'contact_number' => '09171234567',
            'college' => 'College of Natural Sciences and Mathematics',
            'department' => 'Computer Science',
            'role_id' => null,
            'is_active' => false,
            'email_verified_at' => now(),
        ], $overrides));
    }

    private function rejectedUser(array $overrides = []): User
    {
        $reviewer = $this->userWithRole('program-leader');

        return $this->pendingUser($overrides + [
            'registration_rejected_at' => now()->subDay(),
            'registration_rejection_reason' => 'Not staff.',
            'registration_reviewed_by' => $reviewer->id,
        ]);
    }

    private function project(string $suffix, $start = null, $end = null): Project
    {
        $funder = FundingAgency::firstOrCreate(['acronym' => 'MOST-BARMM'], ['name' => 'MOST-BARMM']);

        return Project::create([
            'code' => 'SEC-' . $suffix . '-' . uniqid(),
            'title' => 'Security project ' . $suffix,
            'funding_agency_id' => $funder->id,
            'total_approved_budget' => 1000000,
            'start_date' => ($start ?? now()->subMonth())->toDateString(),
            'end_date' => ($end ?? now()->addYear())->toDateString(),
            'status' => 'ongoing',
        ]);
    }

    private function userWithRole(string $slug): User
    {
        return User::create([
            'name' => ucfirst($slug) . ' User ' . uniqid(),
            'first_name' => ucfirst($slug),
            'last_name' => 'User',
            'email' => $slug . '.' . uniqid() . '@example.com',
            'password' => Hash::make('password123'),
            'position' => 'Staff',
            'role_id' => $this->roleId($slug),
            'is_active' => true,
            'email_verified_at' => now(),
        ]);
    }
}
