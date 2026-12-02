<?php

namespace Tests\Feature;

use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

class ApiRateLimitTest extends TestCase
{
    use RefreshDatabase;

    /**
     * Clicking quickly through pages (about 5 API calls each) must not hit
     * 429 for a signed-in user.
     */
    public function test_a_signed_in_user_is_not_rate_limited_at_100_requests_a_minute(): void
    {
        $user = User::create([
            'name' => 'Rate Limit User',
            'email' => 'rate.limit@msumain.edu.ph',
            'password' => Hash::make('password123'),
            'role_id' => Role::where('slug', 'researcher')->firstOrFail()->id,
            'is_active' => true,
        ]);

        $this->actingAs($user);

        for ($i = 1; $i <= 100; $i++) {
            $response = $this->getJson('/api/me');

            $this->assertNotSame(429, $response->status(), "Request {$i} was rate limited.");
            $response->assertOk();
        }
    }

    /**
     * Guests stay at 60 a minute by IP. Uses /api/logout: it is open to guests
     * and has no limiter of its own. (On auth:sanctum routes a guest gets 401
     * first, since Laravel runs authentication before throttling.)
     */
    public function test_guests_are_still_limited_to_60_requests_a_minute(): void
    {
        for ($i = 1; $i <= 60; $i++) {
            $this->postJson('/api/logout')->assertStatus(204);
        }

        $this->postJson('/api/logout')->assertStatus(429);
    }
}
