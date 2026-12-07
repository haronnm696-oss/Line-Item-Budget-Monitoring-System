<?php

namespace App\Http\Controllers;

use App\Models\AuditTrail;
use App\Models\User;
use App\Notifications\PasswordChangedNotification;
use App\Rules\StrongPassword;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

/**
 * Change password from the Profile page (every role). Same password rules
 * as registration and reset (StrongPassword). The user's other sessions
 * are signed out; the current one stays signed in.
 */
class ProfilePasswordController extends Controller
{
    public const WRONG_CURRENT = 'Your current password is incorrect.';
    public const SAME_AS_CURRENT = 'Choose a new password that is different from your current one.';

    /** POST /api/profile/password: current_password, password, password_confirmation. */
    public function update(Request $request)
    {
        /** @var User $user */
        $user = $request->user();

        $request->validate([
            'current_password' => ['required', 'string'],
        ], [
            'current_password.required' => 'Enter your current password.',
        ]);

        if (! Hash::check((string) $request->input('current_password'), (string) $user->password)) {
            throw ValidationException::withMessages(['current_password' => [self::WRONG_CURRENT]]);
        }

        $data = $request->validate([
            'password' => [
                'required',
                'string',
                'confirmed',
                new StrongPassword($user->first_name ?? '', $user->last_name ?? '', (string) $user->email, $user->middle_name ?? ''),
            ],
        ]);

        if (Hash::check($data['password'], (string) $user->password)) {
            throw ValidationException::withMessages(['password' => [self::SAME_AS_CURRENT]]);
        }

        $currentSession = $request->hasSession() ? $request->session()->getId() : null;

        DB::transaction(function () use ($user, $data, $currentSession) {
            // A new remember token ends "Keep me signed in" on other devices.
            $user->forceFill([
                'password' => Hash::make($data['password']),
                'remember_token' => Str::random(60),
            ])->save();

            // Other database sessions and API tokens are signed out.
            if (Schema::hasTable('sessions')) {
                DB::table('sessions')
                    ->where('user_id', $user->id)
                    ->when($currentSession, fn ($q) => $q->where('id', '!=', $currentSession))
                    ->delete();
            }
            if (Schema::hasTable('personal_access_tokens')) {
                $user->tokens()->delete();
            }

            // No password data in the entry.
            AuditTrail::record($user, 'Password changed', $user, [], [], 'Changed from the Profile page');
        });

        // This device keeps its remember-me cookie, with the new token.
        $guard = Auth::guard('web');
        if ($guard->check() && $request->cookies->has($guard->getRecallerName())) {
            $guard->login($user->fresh(), true);
        }

        try {
            $user->notify(new PasswordChangedNotification());
        } catch (\Throwable $e) {
            Log::error('Password changed notification failed.');
        }

        return response()->json(['message' => 'Your password was changed.']);
    }
}
