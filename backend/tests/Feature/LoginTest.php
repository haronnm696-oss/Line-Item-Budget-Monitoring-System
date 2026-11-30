<?php

namespace Tests\Feature;

use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

class LoginTest extends TestCase
{
    use RefreshDatabase;

    /**
     * Every role must be able to sign in with email + password. The backend,
     * not a role dropdown, decides which dashboard the account lands on.
     */
    public function test_every_role_can_sign_in_with_email_and_password(): void
    {
        $accounts = [
            'program-leader' => 'PRG',
            'project-leader' => 'PL',
            'research-assistant' => 'RA',
            'researcher' => 'RES',
            'finance-admin' => 'FIN',
        ];

        foreach ($accounts as $slug => $code) {
            $role = Role::where('slug', $slug)->firstOrFail();
            $email = 'login.' . str_replace('-', '.', $slug) . '@msumain.edu.ph';

            User::create([
                'name' => ucfirst($slug) . ' User',
                'email' => $email,
                'password' => Hash::make('password123'),
                'role_id' => $role->id,
                'is_active' => true,
            ]);

            $this->postJson('/api/login', [
                'email' => $email,
                'password' => 'password123',
            ])
                ->assertOk()
                ->assertJsonPath('user.email', $email)
                ->assertJsonPath('user.role', $code)
                ->assertJsonPath('user.role_slug', $slug)
                ->assertJsonPath('user.status', 'Active');

            $this->postJson('/api/logout')->assertNoContent();
        }
    }

    public function test_any_valid_email_domain_can_sign_in(): void
    {
        $role = Role::where('slug', 'researcher')->firstOrFail();

        foreach (['student@s.msumain.edu.ph', 'staff@msumain.edu.ph', 'personal@gmail.com', 'personal@yahoo.com'] as $email) {
            User::create([
                'name' => 'Domain Test User',
                'email' => $email,
                'password' => Hash::make('password123'),
                'role_id' => $role->id,
                'is_active' => true,
            ]);

            $this->postJson('/api/login', [
                'email' => $email,
                'password' => 'password123',
            ])
                ->assertOk()
                ->assertJsonPath('user.email', $email);

            $this->postJson('/api/logout')->assertNoContent();
        }
    }

    private function makeResearcher(string $email): User
    {
        return User::create([
            'name' => 'Remember Test User',
            'email' => $email,
            'password' => Hash::make('password123'),
            'role_id' => Role::where('slug', 'researcher')->firstOrFail()->id,
            'is_active' => true,
        ]);
    }

    public function test_keep_me_signed_in_sets_the_remember_cookie(): void
    {
        $user = $this->makeResearcher('remember.me@msumain.edu.ph');
        $cookie = Auth::guard('web')->getRecallerName();

        $this->postJson('/api/login', [
            'email' => 'remember.me@msumain.edu.ph',
            'password' => 'password123',
            'remember' => true,
        ])
            ->assertOk()
            ->assertCookie($cookie);

        $this->assertNotNull($user->fresh()->remember_token);
    }

    public function test_unchecked_keep_me_signed_in_sets_no_remember_cookie(): void
    {
        $this->makeResearcher('no.remember@msumain.edu.ph');
        $cookie = Auth::guard('web')->getRecallerName();

        $this->postJson('/api/login', [
            'email' => 'no.remember@msumain.edu.ph',
            'password' => 'password123',
            'remember' => false,
        ])
            ->assertOk()
            ->assertCookieMissing($cookie);

        $this->postJson('/api/logout')->assertNoContent();

        // Leaving the field out keeps the plain session login too.
        $this->postJson('/api/login', [
            'email' => 'no.remember@msumain.edu.ph',
            'password' => 'password123',
        ])
            ->assertOk()
            ->assertCookieMissing($cookie);
    }

    public function test_remember_must_be_a_boolean(): void
    {
        $this->makeResearcher('bad.remember@msumain.edu.ph');

        $this->postJson('/api/login', [
            'email' => 'bad.remember@msumain.edu.ph',
            'password' => 'password123',
            'remember' => 'forever',
        ])
            ->assertStatus(422)
            ->assertJsonValidationErrors('remember');
    }

    public function test_deactivated_account_cannot_sign_in(): void
    {
        $role = Role::where('slug', 'researcher')->firstOrFail();

        User::create([
            'name' => 'Inactive User',
            'email' => 'inactive.user@msumain.edu.ph',
            'password' => Hash::make('password123'),
            'role_id' => $role->id,
            'is_active' => false,
        ]);

        $this->postJson('/api/login', [
            'email' => 'inactive.user@msumain.edu.ph',
            'password' => 'password123',
        ])
            ->assertForbidden()
            ->assertJsonPath('message', 'This account is deactivated. Contact your administrator.');
    }
}
