<?php

namespace Tests\Feature;

use App\Http\Controllers\ProfilePasswordController;
use App\Models\AuditTrail;
use App\Models\Role;
use App\Models\User;
use App\Notifications\PasswordChangedNotification;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Notification;
use Tests\TestCase;

/** POST /api/profile/password: change password from the Profile page (every role). */
class ProfilePasswordTest extends TestCase
{
    use RefreshDatabase;

    private const OLD = 'Old-pass1!';
    private const NEW = 'Fresh-pass2!';

    private function user(string $slug = 'researcher'): User
    {
        return User::create([
            'name' => 'Ana Cruz', 'first_name' => 'Ana', 'last_name' => 'Cruz',
            'email' => 'ana.' . $slug . '@msumain.edu.ph',
            'password' => Hash::make(self::OLD),
            'role_id' => Role::where('slug', $slug)->value('id'),
            'is_active' => true,
            'remember_token' => 'old-remember-token',
        ]);
    }

    private function change(User $user, array $body)
    {
        return $this->actingAs($user)->postJson('/api/profile/password', $body);
    }

    public function test_every_role_can_change_their_password(): void
    {
        Notification::fake();
        foreach (['program-leader', 'project-leader', 'researcher', 'research-assistant', 'finance-admin'] as $slug) {
            $user = $this->user($slug);
            $this->change($user, ['current_password' => self::OLD, 'password' => self::NEW, 'password_confirmation' => self::NEW])
                ->assertOk()->assertJsonPath('message', 'Your password was changed.');
            $this->assertTrue(Hash::check(self::NEW, $user->fresh()->password), $slug);
        }
    }

    public function test_success_writes_an_audit_entry_without_password_data_and_sends_the_email(): void
    {
        Notification::fake();
        $user = $this->user();

        $this->change($user, ['current_password' => self::OLD, 'password' => self::NEW, 'password_confirmation' => self::NEW])->assertOk();

        $entry = AuditTrail::where('action', 'Password changed')->firstOrFail();
        $this->assertSame($user->id, (int) $entry->user_id);
        $stored = json_encode([$entry->old_values, $entry->new_values, $entry->reason]);
        $this->assertStringNotContainsString(self::NEW, $stored);
        $this->assertStringNotContainsString(self::OLD, $stored);
        $this->assertStringNotContainsStringIgnoringCase('$2y$', $stored);

        Notification::assertSentTo($user, PasswordChangedNotification::class, function ($notification) use ($user) {
            $mail = $notification->toMail($user);
            $text = json_encode([$mail->subject, $mail->introLines, $mail->outroLines]);
            $this->assertStringNotContainsString(self::NEW, $text);

            return str_contains($mail->subject, 'password was changed');
        });
    }

    public function test_a_wrong_current_password_is_refused(): void
    {
        Notification::fake();
        $user = $this->user();

        $this->change($user, ['current_password' => 'Wrong-pass9!', 'password' => self::NEW, 'password_confirmation' => self::NEW])
            ->assertStatus(422)
            ->assertJsonPath('errors.current_password.0', 'Your current password is incorrect.');

        $this->assertTrue(Hash::check(self::OLD, $user->fresh()->password));
        $this->assertSame(0, AuditTrail::where('action', 'Password changed')->count());
        Notification::assertNothingSent();
    }

    public function test_the_new_password_follows_the_registration_rules_and_differs_from_the_current_one(): void
    {
        // More than five attempts here: the rate limit has its own test.
        $this->withoutMiddleware(\Illuminate\Routing\Middleware\ThrottleRequests::class);
        $user = $this->user();
        $send = fn (string $new, ?string $confirm = null) => $this->change($user, [
            'current_password' => self::OLD, 'password' => $new, 'password_confirmation' => $confirm ?? $new,
        ]);

        $send('short1!')->assertStatus(422)->assertJsonValidationErrors('password');        // too short
        $send('NoSymbol123')->assertStatus(422)->assertJsonValidationErrors('password');    // no symbol
        $send('Ana-secret1!')->assertStatus(422)->assertJsonValidationErrors('password');   // contains the name
        $send(self::NEW, 'Different-9!')->assertStatus(422)->assertJsonValidationErrors('password'); // confirmation
        $send(self::OLD)->assertStatus(422)
            ->assertJsonPath('errors.password.0', ProfilePasswordController::SAME_AS_CURRENT);
        $this->change($user, ['password' => self::NEW, 'password_confirmation' => self::NEW])
            ->assertStatus(422)->assertJsonValidationErrors('current_password');

        $this->assertTrue(Hash::check(self::OLD, $user->fresh()->password));
    }

    public function test_other_sessions_are_signed_out_and_the_current_one_stays(): void
    {
        Notification::fake();
        $user = $this->user();
        $other = $this->user('finance-admin');
        $row = fn (string $id, int $userId) => ['id' => $id, 'user_id' => $userId, 'payload' => '', 'last_activity' => now()->timestamp];
        DB::table('sessions')->insert([
            $row(str_repeat('a', 40), $user->id),     // another device
            $row(str_repeat('b', 40), $user->id),     // another device
            $row(str_repeat('c', 40), $other->id),    // someone else: untouched
        ]);

        $this->change($user, ['current_password' => self::OLD, 'password' => self::NEW, 'password_confirmation' => self::NEW])->assertOk();

        $this->assertSame(0, DB::table('sessions')->where('user_id', $user->id)->count());
        $this->assertSame(1, DB::table('sessions')->where('user_id', $other->id)->count());
        // "Keep me signed in" on other devices no longer works.
        $this->assertNotSame('old-remember-token', $user->fresh()->remember_token);
        // The current session is still signed in.
        $this->getJson('/api/me')->assertOk();
    }

    public function test_the_current_database_session_is_kept(): void
    {
        Notification::fake();
        $user = $this->user();
        $current = str_repeat('d', 40);
        DB::table('sessions')->insert([
            ['id' => $current, 'user_id' => $user->id, 'payload' => '', 'last_activity' => now()->timestamp],
            ['id' => str_repeat('e', 40), 'user_id' => $user->id, 'payload' => '', 'last_activity' => now()->timestamp],
        ]);

        // A first-party SPA request carrying the current session cookie
        // (stateful domain set here, not taken from the local .env).
        config(['sanctum.stateful' => ['localhost']]);
        $this->withHeader('Referer', 'http://localhost')
            ->withCredentials()
            ->withCookie(config('session.cookie'), $current);
        $this->change($user, ['current_password' => self::OLD, 'password' => self::NEW, 'password_confirmation' => self::NEW])->assertOk();

        $this->assertSame([$current], DB::table('sessions')->where('user_id', $user->id)->pluck('id')->all());
    }

    public function test_guests_and_deactivated_users_cannot_change_a_password(): void
    {
        $this->postJson('/api/profile/password', [])->assertUnauthorized();

        $user = $this->user();
        $user->forceFill(['is_active' => false])->save();
        // active.account signs a deactivated user out (401), as on every route.
        $this->change($user, ['current_password' => self::OLD, 'password' => self::NEW, 'password_confirmation' => self::NEW])
            ->assertUnauthorized();
        $this->assertTrue(Hash::check(self::OLD, $user->fresh()->password));
    }

    public function test_the_route_is_throttled_to_five_a_minute(): void
    {
        $user = $this->user();
        for ($i = 0; $i < 5; $i++) {
            $this->change($user, ['current_password' => 'Wrong-pass9!', 'password' => self::NEW, 'password_confirmation' => self::NEW])->assertStatus(422);
        }
        $this->change($user, ['current_password' => 'Wrong-pass9!', 'password' => self::NEW, 'password_confirmation' => self::NEW])->assertStatus(429);
    }
}
