<?php

namespace Tests\Feature;

use App\Models\Role;
use App\Models\User;
use App\Rules\StrongPassword;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Notification;
use Tests\TestCase;

/**
 * Optional middle name: the "First M. Last" display name, registration with
 * and without one, Add / Edit user, the API payloads, the password policy
 * and the lib:recompute-user-names command.
 */
class MiddleNameTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        Notification::fake();
        Cache::flush(); // the register route is throttled
    }

    // ---- Display name format --------------------------------------------

    public function test_the_display_name_is_first_middle_initial_last(): void
    {
        $this->assertSame('Juan D. Dela Cruz', User::displayName('Juan', 'Domingo', 'Dela Cruz'));
        $this->assertSame('Juan Dela Cruz', User::displayName('Juan', null, 'Dela Cruz'));
        $this->assertSame('Juan Dela Cruz', User::displayName('Juan', '', 'Dela Cruz'));
        $this->assertSame('Juan Dela Cruz', User::displayName('Juan', '   ', 'Dela Cruz'));
        // Two-word middle name: the first letter only.
        $this->assertSame('Maria D. Santos', User::displayName('Maria', 'De la Paz', 'Santos'));
        // Lowercase or accented first letter: uppercased, accent kept.
        $this->assertSame('Ana É. Reyes', User::displayName('Ana', 'élan', 'Reyes'));
        // Extra spaces collapse.
        $this->assertSame('Ana Maria R. Lim', User::displayName('  Ana  Maria ', ' reyes ', ' Lim '));
    }

    // ---- Registration ---------------------------------------------------

    public function test_register_with_a_middle_name_saves_it_and_builds_the_name(): void
    {
        $this->postJson('/api/register', $this->registerPayload(['middle_name' => 'Domingo']))->assertCreated();

        $user = User::where('email', 'juan.applicant@example.com')->firstOrFail();
        $this->assertSame('Domingo', $user->middle_name);
        $this->assertSame('Juan D. Dela Cruz', $user->name);
    }

    public function test_register_without_a_middle_name_still_works(): void
    {
        $this->postJson('/api/register', $this->registerPayload())->assertCreated();
        $this->postJson('/api/register', $this->registerPayload(['email' => 'blank@example.com', 'middle_name' => '']))->assertCreated();

        foreach (['juan.applicant@example.com', 'blank@example.com'] as $email) {
            $user = User::where('email', $email)->firstOrFail();
            $this->assertNull($user->middle_name);
            $this->assertSame('Juan Dela Cruz', $user->name);
        }
    }

    public function test_a_middle_name_with_invalid_characters_is_refused(): void
    {
        foreach (['D0mingo', 'Domingo!', '1234', '...'] as $i => $bad) {
            $this->postJson('/api/register', $this->registerPayload(['email' => "bad{$i}@example.com", 'middle_name' => $bad]))
                ->assertStatus(422)
                ->assertJsonPath('errors.middle_name.0', User::NAME_MESSAGE);
        }

        $this->postJson('/api/register', $this->registerPayload(['email' => 'long@example.com', 'middle_name' => str_repeat('a', 101)]))
            ->assertStatus(422)
            ->assertJsonValidationErrors('middle_name');

        $this->assertSame(0, User::count());
    }

    public function test_a_password_containing_the_middle_name_is_refused(): void
    {
        $this->postJson('/api/register', $this->registerPayload([
            'middle_name' => 'Domingo',
            'password' => 'Xdomingo#2026',
        ]))->assertStatus(422)->assertJsonValidationErrors('password');

        // Two-word middle name, typed without spaces.
        $this->postJson('/api/register', $this->registerPayload([
            'email' => 'paz@example.com',
            'middle_name' => 'De la Paz',
            'password' => 'Qdelapaz#2026',
        ]))->assertStatus(422)->assertJsonValidationErrors('password');

        $this->assertFalse((new StrongPassword('Juan', 'Dela Cruz', 'juan@example.com', 'Domingo'))->passes('password', 'Domingo!2026x'));
        $this->assertTrue((new StrongPassword('Juan', 'Dela Cruz', 'juan@example.com', 'Domingo'))->passes('password', 'Vq7#mLp2!xRt9z'));
        // Without a middle name the rule behaves as before.
        $this->assertTrue((new StrongPassword('Juan', 'Dela Cruz', 'juan@example.com'))->passes('password', 'Domingo!2026x'));
    }

    public function test_a_rejected_request_resubmitted_without_a_middle_name_clears_it(): void
    {
        $this->postJson('/api/register', $this->registerPayload(['middle_name' => 'Domingo']))->assertCreated();
        $user = User::where('email', 'juan.applicant@example.com')->firstOrFail();
        $user->forceFill(['registration_rejected_at' => now()])->save();

        Cache::flush();
        $this->postJson('/api/register', $this->registerPayload())->assertCreated();

        $user->refresh();
        $this->assertNull($user->middle_name);
        $this->assertSame('Juan Dela Cruz', $user->name);
    }

    // ---- Program Leader: Add user, Edit user, payloads -------------------

    public function test_add_user_accepts_an_optional_middle_name(): void
    {
        $this->actingAs($this->person('program-leader'));

        $this->postJson('/api/program/users', $this->newUser(['middle_name' => 'Domingo']))
            ->assertCreated()
            ->assertJsonPath('user.name', 'Juan D. Dela Cruz')
            ->assertJsonPath('user.middle_name', 'Domingo');

        $this->postJson('/api/program/users', $this->newUser(['email' => 'no.middle@msumain.edu.ph']))
            ->assertCreated()
            ->assertJsonPath('user.name', 'Juan Dela Cruz')
            ->assertJsonPath('user.middle_name', null);

        $this->postJson('/api/program/users', $this->newUser(['email' => 'bad@msumain.edu.ph', 'middle_name' => 'D0mingo']))
            ->assertStatus(422)
            ->assertJsonPath('errors.middle_name.0', User::NAME_MESSAGE);
    }

    public function test_edit_user_saves_the_name_parts_and_rebuilds_the_name(): void
    {
        $leader = $this->person('program-leader');
        $person = $this->person('researcher', ['first_name' => 'Juan', 'last_name' => 'Dela Cruz', 'name' => 'Juan Dela Cruz']);
        $this->actingAs($leader);

        $details = fn (array $extra) => array_merge([
            'first_name' => 'Juan', 'last_name' => 'Dela Cruz', 'email' => $person->email, 'position' => 'Staff',
            'college' => $person->college, 'department' => $person->department,
        ], $extra);

        $this->patchJson("/api/program/users/{$person->id}", $details(['middle_name' => 'Domingo']))
            ->assertOk()
            ->assertJsonPath('user.name', 'Juan D. Dela Cruz')
            ->assertJsonPath('user.first_name', 'Juan')
            ->assertJsonPath('user.middle_name', 'Domingo')
            ->assertJsonPath('user.last_name', 'Dela Cruz');

        // Cleared again.
        $this->patchJson("/api/program/users/{$person->id}", $details(['middle_name' => '']))
            ->assertOk()
            ->assertJsonPath('user.name', 'Juan Dela Cruz')
            ->assertJsonPath('user.middle_name', null);

        $this->patchJson("/api/program/users/{$person->id}", $details(['middle_name' => 'D0mingo']))
            ->assertStatus(422)
            ->assertJsonPath('errors.middle_name.0', User::NAME_MESSAGE);

        $this->patchJson("/api/program/users/{$person->id}", $details(['first_name' => '']))
            ->assertStatus(422)
            ->assertJsonValidationErrors('first_name');
    }

    public function test_an_older_client_sending_only_the_full_name_still_works(): void
    {
        $leader = $this->person('program-leader');
        $person = $this->person('researcher', ['middle_name' => 'Domingo']);
        $this->actingAs($leader);

        $this->patchJson("/api/program/users/{$person->id}", [
            'name' => 'Renamed Person', 'email' => $person->email, 'position' => 'Staff',
            'college' => $person->college, 'department' => $person->department,
        ])->assertOk()->assertJsonPath('user.name', 'Renamed Person');

        // The name parts were not sent, so they are left as they were.
        $this->assertSame('Domingo', $person->fresh()->middle_name);
    }

    public function test_the_api_returns_the_name_parts(): void
    {
        $leader = $this->person('program-leader', ['first_name' => 'Rahana', 'middle_name' => 'Mangotara', 'last_name' => 'Bayabao', 'name' => 'Rahana M. Bayabao']);
        $this->actingAs($leader);

        $this->getJson('/api/me')
            ->assertOk()
            ->assertJsonPath('user.first_name', 'Rahana')
            ->assertJsonPath('user.middle_name', 'Mangotara')
            ->assertJsonPath('user.last_name', 'Bayabao');

        $row = collect($this->getJson('/api/program/users')->assertOk()->json('users'))->firstWhere('id', $leader->id);
        $this->assertSame('Mangotara', $row['middle_name']);
        $this->assertSame('Rahana', $row['first_name']);
        $this->assertSame('Bayabao', $row['last_name']);
    }

    // ---- lib:recompute-user-names ----------------------------------------

    public function test_recompute_rebuilds_only_names_of_users_with_a_middle_name(): void
    {
        $withMiddle = $this->person('researcher', ['first_name' => 'Juan', 'middle_name' => 'Domingo', 'last_name' => 'Dela Cruz', 'name' => 'Juan Dela Cruz']);
        $withoutMiddle = $this->person('researcher', ['first_name' => 'Ana', 'last_name' => 'Reyes', 'name' => 'Dr. Ana Reyes']);
        $legacy = $this->person('researcher', ['first_name' => null, 'middle_name' => 'Santos', 'last_name' => null, 'name' => 'Legacy Person']);

        // Dry run: nothing saved.
        $this->artisan('lib:recompute-user-names')->assertExitCode(0);
        $this->assertSame('Juan Dela Cruz', $withMiddle->fresh()->name);

        $this->artisan('lib:recompute-user-names', ['--apply' => true])->assertExitCode(0);
        $this->assertSame('Juan D. Dela Cruz', $withMiddle->fresh()->name);
        $this->assertSame('Dr. Ana Reyes', $withoutMiddle->fresh()->name);
        $this->assertSame('Legacy Person', $legacy->fresh()->name);
    }

    // ---- Helpers -----------------------------------------------------------

    private function registerPayload(array $overrides = []): array
    {
        return array_merge([
            'first_name' => 'Juan',
            'last_name' => 'Dela Cruz',
            'email' => 'juan.applicant@example.com',
            'password' => 'Vq7#mLp2!xRt9z',
            'contact_number' => '09171234567',
            'position' => 'Instructor I',
            'college' => 'College of Natural Sciences and Mathematics',
            'department' => 'Mathematics',
        ], $overrides);
    }

    private function newUser(array $overrides = []): array
    {
        return array_merge([
            'first_name' => 'Juan',
            'last_name' => 'Dela Cruz',
            'email' => 'juan.new@msumain.edu.ph',
            'position' => 'Staff',
            'role' => 'researcher',
            'college' => 'College of Natural Sciences and Mathematics',
            'department' => 'Mathematics',
        ], $overrides);
    }

    private function person(string $slug, array $overrides = []): User
    {
        return User::create(array_merge([
            'name' => 'Test Person',
            'first_name' => 'Test',
            'last_name' => 'Person',
            'email' => $slug . '.' . uniqid() . '@msumain.edu.ph',
            'password' => Hash::make('password123'),
            'position' => 'Staff',
            'college' => 'College of Natural Sciences and Mathematics',
            'department' => 'Mathematics',
            'role_id' => Role::where('slug', $slug)->value('id'),
            'is_active' => true,
            'email_verified_at' => now(),
        ], $overrides));
    }
}
