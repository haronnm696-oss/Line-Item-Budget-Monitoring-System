<?php

namespace Tests\Feature;

use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Notification;
use Tests\TestCase;

/**
 * Name rule (every request that saves one): letters, spaces, periods, commas,
 * apostrophes and hyphens, with at least one letter. A saved name that does
 * not match is kept while unchanged. There is no profile form for the name:
 * Edit details is the only way to change it.
 */
class PersonNameTest extends TestCase
{
    use RefreshDatabase;

    private const MESSAGE = 'Use letters, spaces, periods, commas, apostrophes and hyphens only.';
    private const VALID = ['Ma. Cristina', 'Dela Cruz', 'Dela Cruz, Jr.', 'Juan Cruz, PhD', "O'Neil", 'O’Neil', 'Niño', 'Ñiza', 'José', "Nin\u{0303}o", 'Al-Rashid'];
    private const INVALID = ['Hafsah333???', 'Ga(4556)??', '...', ',,,', '123', "-'-", 'Ana_Cruz', 'Ana@Cruz', "Ana\nCruz"];

    private function person(string $slug, string $name): User
    {
        return User::create([
            'name' => $name,
            'email' => $slug . '.' . uniqid() . '@msumain.edu.ph',
            'password' => Hash::make('password123'),
            'role_id' => Role::where('slug', $slug)->value('id'),
            'college' => 'College of Law',
            'is_active' => true,
            'email_verified_at' => now(),
        ]);
    }

    private function registration(array $extra): array
    {
        return array_merge([
            'first_name' => 'Ana', 'last_name' => 'Cruz', 'email' => 'user.' . uniqid() . '@s.msumain.edu.ph',
            'password' => 'Str0ng!Pass2026', 'contact_number' => '09171234567',
            'college' => 'College of Business Administration and Accountancy',
            'department' => 'Accountancy', 'position' => 'Instructor',
        ], $extra);
    }

    private function newUser(array $extra): array
    {
        return array_merge([
            'first_name' => 'New', 'last_name' => 'Person', 'email' => 'new.' . uniqid() . '@msumain.edu.ph',
            'position' => 'Staff', 'college' => 'College of Natural Sciences and Mathematics',
            'department' => 'Mathematics', 'role' => 'researcher',
        ], $extra);
    }

    public function test_create_account_checks_the_first_and_last_name(): void
    {
        foreach (['first_name', 'last_name'] as $field) {
            foreach (self::VALID as $name) {
                Cache::flush(); // the register route is throttled
                $this->postJson('/api/register', $this->registration([$field => $name]))->assertCreated();
                $this->assertDatabaseHas('users', [$field => $name]);
            }
            foreach (self::INVALID as $name) {
                Cache::flush();
                $this->postJson('/api/register', $this->registration([$field => $name]))
                    ->assertStatus(422)
                    ->assertJsonPath("errors.{$field}.0", self::MESSAGE);
            }
        }
    }

    public function test_create_account_asks_for_the_contact_number_in_english(): void
    {
        $this->postJson('/api/register', $this->registration(['contact_number' => '']))
            ->assertStatus(422)
            ->assertJsonPath('errors.contact_number.0', 'Contact number is required.');
    }

    public function test_add_user_checks_the_first_and_last_name(): void
    {
        Notification::fake();
        $this->actingAs($this->person('program-leader', 'Program Leader'));

        foreach (['first_name', 'last_name'] as $field) {
            foreach (self::VALID as $name) {
                $this->postJson('/api/program/users', $this->newUser([$field => $name]))->assertCreated();
            }
            foreach (self::INVALID as $name) {
                $this->postJson('/api/program/users', $this->newUser([$field => $name]))
                    ->assertStatus(422)
                    ->assertJsonPath("errors.{$field}.0", self::MESSAGE);
            }
        }
    }

    public function test_edit_details_checks_a_changed_name_and_keeps_an_unchanged_one(): void
    {
        $this->actingAs($this->person('program-leader', 'Program Leader'));
        $legacy = $this->person('researcher', 'Hafsah333???');
        $save = fn (string $name, string $position = 'Staff') => $this->patchJson("/api/program/users/{$legacy->id}", [
            'name' => $name, 'email' => $legacy->email, 'position' => $position,
        ]);

        // A saved name is not rechecked: the other details can still be edited.
        $save('Hafsah333???', 'Analyst')->assertOk();
        $this->assertSame('Analyst', $legacy->fresh()->position);

        foreach (self::INVALID as $name) {
            if ($name === $legacy->name) {
                continue;
            }
            $save($name)->assertStatus(422)->assertJsonPath('errors.name.0', self::MESSAGE);
        }
        $this->assertSame('Hafsah333???', $legacy->fresh()->name);

        foreach (self::VALID as $name) {
            $save($name)->assertOk()->assertJsonPath('user.name', $name);
        }
        // Changing back to the old invalid name is a new input.
        $save('Hafsah333???')->assertStatus(422);
    }

    public function test_the_create_program_leader_command_checks_the_name(): void
    {
        $this->artisan('lib:create-program-leader', ['--first-name' => 'Ga(4556)??', '--last-name' => 'Dimaporo', '--email' => 'amina@example.edu'])
            ->expectsQuestion('Password (hidden)', 'Strong#Pass2026')
            ->expectsQuestion('Confirm password (hidden)', 'Strong#Pass2026')
            ->expectsOutput(self::MESSAGE)
            ->assertExitCode(1);

        $this->assertSame(0, User::count());
    }
}
