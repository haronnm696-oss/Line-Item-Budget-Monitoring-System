<?php

namespace Tests\Feature;

use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

class RegistrationTest extends TestCase
{
    use RefreshDatabase;

    private function payload(array $overrides = []): array
    {
        return array_merge([
            'first_name' => 'Norjannah',
            'last_name' => 'Haron',
            'email' => 'new.user@s.msumain.edu.ph',
            'password' => 'Str0ng!Pass2026',
            'contact_number' => '09096254046',
            'college' => 'College of Business Administration and Accountancy',
            'department' => 'Accountancy',
            'position' => 'Professor VI',
        ], $overrides);
    }

    private function userWithRole(string $slug): User
    {
        $role = Role::where('slug', $slug)->firstOrFail();

        return User::create([
            'name' => ucfirst($slug) . ' User',
            'email' => $slug . '.' . uniqid() . '@s.msumain.edu.ph',
            'password' => Hash::make('password123'),
            'role_id' => $role->id,
            'is_active' => true,
        ]);
    }

    public function test_registration_creates_a_pending_roleless_account_without_a_session(): void
    {
        // A generic answer: the same body as for a taken address (no account details).
        $this->postJson('/api/register', $this->payload())
            ->assertCreated()
            ->assertExactJson([
                'pending' => true,
                'message' => \App\Http\Controllers\AuthController::REGISTRATION_RECEIVED_MESSAGE,
            ]);

        $this->assertGuest();

        $this->assertDatabaseHas('users', [
            'email' => 'new.user@s.msumain.edu.ph',
            'role_id' => null,
            'is_active' => false,
        ]);

        $this->postJson('/api/login', [
            'email' => 'new.user@s.msumain.edu.ph',
            'password' => 'Str0ng!Pass2026',
        ])
            ->assertForbidden()
            ->assertJsonPath('message', 'Your account is awaiting Program Leader approval.');
    }

    public function test_registration_succeeds_without_an_employee_id_and_ignores_one_if_sent(): void
    {
        $this->postJson('/api/register', $this->payload())->assertCreated();

        $this->assertDatabaseHas('users', [
            'email' => 'new.user@s.msumain.edu.ph',
            'employee_id' => null,
        ]);

        // An employee ID sent anyway (even a malformed one) is neither validated nor stored.
        Cache::flush();
        $this->postJson('/api/register', $this->payload([
            'email' => 'other.user@s.msumain.edu.ph',
            'contact_number' => '09096254047',
            'employee_id' => 'not-an-id',
        ]))
            ->assertCreated()
            ->assertJsonMissingValidationErrors('employee_id');

        $this->assertDatabaseHas('users', [
            'email' => 'other.user@s.msumain.edu.ph',
            'employee_id' => null,
        ]);
    }

    public function test_registration_accepts_any_valid_email_domain(): void
    {
        foreach (['new.user@gmail.com', 'new.user@yahoo.com', 'new.user@msumain.edu.ph'] as $i => $email) {
            $this->postJson('/api/register', $this->payload([
                'email' => $email,
                'contact_number' => '0909625404' . $i,
            ]))->assertCreated();
        }
    }

    public function test_registration_rejects_a_malformed_email(): void
    {
        $this->postJson('/api/register', $this->payload([
            'email' => 'not-an-email',
        ]))
            ->assertStatus(422)
            ->assertJsonValidationErrors('email');
    }

    public function test_registration_requires_a_contact_number(): void
    {
        $this->postJson('/api/register', $this->payload(['contact_number' => '']))
            ->assertStatus(422)
            ->assertJsonValidationErrors('contact_number');
    }

    public function test_registration_rejects_a_contact_number_that_is_not_eleven_digits_starting_with_09(): void
    {
        $this->postJson('/api/register', $this->payload(['contact_number' => '12345678901']))
            ->assertStatus(422)
            ->assertJsonValidationErrors('contact_number');
    }

    public function test_registration_rejects_passwords_that_do_not_meet_the_shared_policy(): void
    {
        $cases = [
            ['email' => 'weak.0@s.msumain.edu.ph', 'password' => 'short1!'],
            ['email' => 'weak.1@s.msumain.edu.ph', 'password' => 'NoNumbers!'],
            ['email' => 'weak.2@s.msumain.edu.ph', 'password' => 'NoSymbols2026'],
            ['email' => 'weak.3@s.msumain.edu.ph', 'password' => 'Norjannah!2026'],
            ['email' => 'weak.4@s.msumain.edu.ph', 'password' => 'Haron!2026'],
            ['email' => 'new.user@s.msumain.edu.ph', 'password' => 'new.user!2026'],
        ];

        foreach ($cases as $case) {
            // These cases exercise password validation, not the per-IP route
            // throttle, so reset the limiter between requests.
            Cache::flush();

            $this->postJson('/api/register', $this->payload([
                'email' => $case['email'],
                'password' => $case['password'],
            ]))
                ->assertStatus(422)
                ->assertJsonValidationErrors('password');
        }

        $this->assertDatabaseCount('users', 0);
    }

    public function test_program_leader_can_approve_a_pending_account_and_assign_a_role(): void
    {
        $leader = $this->userWithRole('program-leader');

        $this->postJson('/api/register', $this->payload())->assertCreated();

        $pending = User::where('email', 'new.user@s.msumain.edu.ph')->firstOrFail();

        $this->actingAs($leader)
            ->getJson('/api/program/registrations')
            ->assertOk()
            ->assertJsonCount(1, 'users')
            ->assertJsonPath('users.0.email', 'new.user@s.msumain.edu.ph');

        $this->actingAs($leader)
            ->postJson("/api/program/registrations/{$pending->id}/decision", ['decision' => 'approved', 'role' => 'project-leader'])
            ->assertOk()
            ->assertJsonPath('user.role', 'PL');

        $pending->refresh();
        $this->assertNotNull($pending->role_id);
        $this->assertTrue($pending->is_active);

        $this->postJson('/api/logout')->assertNoContent();

        $this->postJson('/api/login', [
            'email' => 'new.user@s.msumain.edu.ph',
            'password' => 'Str0ng!Pass2026',
        ])
            ->assertOk()
            ->assertJsonPath('user.role', 'PL');
    }

    public function test_a_taken_email_gets_the_same_response_and_saves_nothing(): void
    {
        $role = Role::where('slug', 'program-leader')->firstOrFail();

        User::create([
            'name' => 'Existing User',
            'email' => 'new.user@s.msumain.edu.ph',
            'password' => Hash::make('password123'),
            'role_id' => $role->id,
            'is_active' => true,
        ]);

        // Same status and body as a new request: whether an account exists is not revealed.
        $this->postJson('/api/register', $this->payload(['email' => 'New.User@S.MSUmain.edu.ph']))
            ->assertCreated()
            ->assertExactJson([
                'pending' => true,
                'message' => \App\Http\Controllers\AuthController::REGISTRATION_RECEIVED_MESSAGE,
            ]);

        $this->assertDatabaseCount('users', 1);
    }
}
