<?php

namespace App\Http\Controllers;

use App\Http\Controllers\Controller;
use App\Models\AuditTrail;
use App\Models\Role;
use App\Models\User;
use App\Notifications\PasswordChangedNotification;
use App\Notifications\PasswordResetCodeNotification;
use App\Rules\StrongPassword;
use App\Services\AvatarStorage;
use App\Services\PasswordResetCodeService;
use App\Services\ProgramUserService;
use App\Services\RegistrationService;
use App\Support\AcademicUnits;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Notification;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

class AuthController extends Controller
{
    public const SLUG_TO_CODE = [
        'program-leader' => 'PRG',
        'project-leader' => 'PL',
        'researcher' => 'RES',
        'research-assistant' => 'RA',
        'finance-admin' => 'FIN',
    ];

    public static function toUserPayload(User $user): array
    {
        $user->loadMissing('primaryRole');
        $slug = $user->primaryRole?->slug;
        $code = $slug ? (self::SLUG_TO_CODE[$slug] ?? null) : null;
        $label = $user->primaryRole?->name ?? 'No role assigned';

        return [
            'id' => $user->id,
            'name' => $user->name,
            // Name parts (Profile shows them); null on older accounts.
            'first_name' => $user->first_name,
            'middle_name' => $user->middle_name,
            'last_name' => $user->last_name,
            'email' => $user->email,
            'employee_id' => $user->employee_id,
            'role' => $code,
            'role_slug' => $slug,
            'roleLabel' => $label,
            'status' => $user->role_id === null ? 'Pending' : ($user->is_active ? 'Active' : 'Inactive'),
            'is_active' => (bool) $user->is_active,
            'avatar_initials' => self::initials($user->name),
            'avatar_url' => AvatarStorage::url($user),
            // Projects the user works on, with their role on each (the
            // workspace switcher); empty for the Program Leader.
            'workspaces' => $user->workspaces(),
        ];
    }

    protected static function initials(?string $name): string
    {
        $parts = preg_split('/\s+/', trim((string) $name));
        $parts = array_values(array_filter($parts));
        if (count($parts) === 0) return 'U';
        if (count($parts) === 1) return strtoupper(substr($parts[0], 0, 2));
        return strtoupper(substr($parts[0], 0, 1) . substr(end($parts), 0, 1));
    }

    public function login(Request $request)
    {
        $data = $request->validate([
            'email' => ['required', 'email:rfc', 'max:255'],
            'password' => ['required', 'string', 'min:8'],
            // "Keep me signed in": checked sets Laravel's remember-me cookie;
            // missing or false keeps the plain session login.
            'remember' => ['nullable', 'boolean'],
        ]);

        $email = strtolower(trim($data['email']));
        $remember = (bool) ($data['remember'] ?? false);

        $user = User::where('email', $email)->first();
        if ($user && $user->registration_rejected_at !== null) {
            return response()->json([
                'message' => 'Your registration was not approved. Contact the Program Leader.',
            ], 403);
        }
        if ($user && $user->role_id === null) {
            return response()->json([
                'message' => 'Your account is awaiting Program Leader approval.',
            ], 403);
        }
        if ($user && ! $user->is_active) {
            return response()->json([
                'message' => 'This account is deactivated. Contact your administrator.',
            ], 403);
        }

        if (! Auth::guard('web')->attempt(['email' => $email, 'password' => $data['password']], $remember)) {
            throw ValidationException::withMessages([
                'email' => ['Invalid email or password.'],
            ]);
        }

        $request->session()->regenerate();

        $authenticated = Auth::guard('web')->user();
        $authenticated->forceFill(['last_login_at' => now()])->save();

        return response()->json(['user' => self::toUserPayload($authenticated)]);
    }

    public function register(Request $request)
    {
        // Normalize before validation so the stored address is always
        // lowercase and a case-only duplicate is found (RegistrationService).
        $request->merge([
            'email' => strtolower(trim((string) $request->input('email'))),
        ]);

        // College / department: one list (config/academic_units.php), checked with the other fields.
        // Strings are trimmed by the TrimStrings middleware. Names are capped
        // so "first last" fits the 255-character name column.
        // The email is NOT checked for uniqueness here: a taken address gets
        // the same response as a new one (no account enumeration), below.
        // Validation errors never depend on whether the address is taken.
        $data = AcademicUnits::validateRequest($request, [
            'first_name' => User::nameRules(100),
            'middle_name' => User::optionalNameRules(100),
            'last_name' => User::nameRules(100),
            'email' => ['required', 'email:rfc', 'max:255'],
            'password' => [
                'required',
                'string',
                new StrongPassword(
                    (string) $request->input('first_name'),
                    (string) $request->input('last_name'),
                    (string) $request->input('email'),
                    (string) $request->input('middle_name')
                ),
            ],
            'contact_number' => User::contactNumberRules(required: true),
            // The applicant's role on the research project. Never Program
            // Leader (one per system, moved only by transfer).
            'role' => ['bail', 'required', 'string', Rule::in(ProgramUserService::ASSIGNABLE_ROLES)],
        ], [
            'contact_number.required' => 'Contact number is required.',
            'role.required' => self::CHOOSE_ROLE_MESSAGE,
            'role.string' => self::CHOOSE_ROLE_MESSAGE,
            'role.in' => self::CHOOSE_ROLE_MESSAGE,
        ] + User::nameMessages() + User::contactNumberMessages());

        $email = $data['email'];
        $requestedRoleId = Role::where('slug', $data['role'])->value('id');
        if ($requestedRoleId === null) {
            throw ValidationException::withMessages(['role' => self::CHOOSE_ROLE_MESSAGE]);
        }

        // Per-email limit on top of the per-IP route throttle. Applied to every
        // valid address, taken or not, so the limit is no enumeration signal.
        $emailKey = 'register-email:' . hash('sha256', $email);
        if (RateLimiter::tooManyAttempts($emailKey, self::REGISTER_EMAIL_ATTEMPTS)) {
            $retryAfter = max(1, RateLimiter::availableIn($emailKey));

            return response()->json([
                'message' => 'Too many requests. Please wait and try again later.',
                'retry_after' => $retryAfter,
            ], 429)->header('Retry-After', $retryAfter);
        }
        RateLimiter::hit($emailKey, 3600);

        // Same work before the response in every case: the password is hashed
        // even when the address turns out to be taken, and the address is not
        // looked up until after the response. So neither the body, the status
        // nor the response time tells whether an account exists.
        // Create account does not collect an employee ID; one sent anyway is
        // ignored. Public registration never assigns a role: the chosen one is
        // only requested (requested_role_id); role_id stays NULL, which keeps
        // the request pending until a Program Leader approves it.
        $fields = [
            'name' => User::displayName($data['first_name'], $data['middle_name'] ?? null, $data['last_name']),
            'first_name' => $data['first_name'],
            // Always set: a reopened (rejected) request without one clears the old one.
            'middle_name' => $data['middle_name'] ?? null,
            'last_name' => $data['last_name'],
            'password' => Hash::make($data['password']),
            'contact_number' => $data['contact_number'] ?? null,
            'college' => $data['college'] ?? null,
            'department' => $data['department'] ?? null,
            // Create account no longer asks for a position (the column is
            // nullable); a reopened request clears an old one.
            'position' => null,
            'requested_role_id' => $requestedRoleId,
        ];

        // New, reopened (was rejected) or taken: RegistrationService decides,
        // saves and sends the emails after the response (no queue worker).
        self::afterResponse(fn () => app(RegistrationService::class)->submit($email, $fields));

        return $this->registrationReceived();
    }

    public const CHOOSE_ROLE_MESSAGE = 'Choose your role.';
    public const REGISTER_EMAIL_ATTEMPTS = 3;
    public const REGISTRATION_RECEIVED_MESSAGE = 'Request received. If it can be accepted, the Program Leader will review it and you will get an email.';

    /**
     * Run $work once, after the response has been sent (the app's terminate
     * phase; no queue worker needed). A failure is logged without the
     * exception text, which could carry the query bindings (password hash).
     */
    public static function afterResponse(callable $work): void
    {
        // terminating() callbacks are kept for the app's lifetime (several
        // requests in one test), so each one runs only the first time.
        $done = false;
        app()->terminating(function () use (&$done, $work) {
            if ($done) {
                return;
            }
            $done = true;

            try {
                $work();
            } catch (\Throwable $e) {
                Log::error('Registration could not be completed after the response.', ['exception' => get_class($e)]);
            }
        });
    }

    /**
     * One response for a new request, a rejected one reopened and a taken
     * address (no enumeration). Content-Length lets the client treat the
     * response as complete while the after-response work still runs under
     * Apache mod_php, which has no fastcgi_finish_request().
     */
    private function registrationReceived()
    {
        $response = response()->json([
            'pending' => true,
            'message' => self::REGISTRATION_RECEIVED_MESSAGE,
        ], 201);

        return $response->header('Content-Length', (string) strlen($response->getContent()));
    }

    public function me(Request $request)
    {
        $user = $request->user();
        if (! $user) {
            return response()->json(['message' => 'Unauthenticated.'], 401);
        }

        return response()->json(['user' => self::toUserPayload($user)]);
    }

    public function logout(Request $request)
    {
        Auth::guard('web')->logout();
        $request->session()->invalidate();
        $request->session()->regenerateToken();

        return response()->json(null, 204);
    }

    /**
     * Step 1 of the password reset: email a 6-digit code. The response is the
     * same whether or not the account exists (no enumeration).
     */
    public function forgotPassword(Request $request, PasswordResetCodeService $codes)
    {
        $data = $request->validate([
            'email' => ['required', 'email:rfc', 'max:255'],
        ]);

        $email = strtolower(trim($data['email']));

        // Apply the per-email limits to every valid email, whether or not an
        // account exists. That keeps throttling from becoming an enumeration
        // signal.
        $emailKey = 'password-reset-email:' . hash('sha256', $email);
        $cooldownKey = 'password-reset-cooldown:' . hash('sha256', $email);

        if (RateLimiter::tooManyAttempts($emailKey, 3)) {
            return $this->passwordResetThrottleResponse(RateLimiter::availableIn($emailKey));
        }

        if (RateLimiter::tooManyAttempts($cooldownKey, 1)) {
            $retryAfter = RateLimiter::availableIn($cooldownKey);

            // Allow the request when the cooldown is within the final second.
            // The UI countdown and the server clock can disagree by a fraction
            // of a second, which would otherwise turn a valid 60-second resend
            // into a false 429.
            if ($retryAfter > 1) {
                return $this->passwordResetThrottleResponse($retryAfter);
            }
        }

        RateLimiter::hit($emailKey, 3600);
        RateLimiter::hit($cooldownKey, 60);

        $user = User::where('email', $email)->first();

        if (PasswordResetCodeService::isEligible($user)) {
            // Create the code and send the mail after the response has gone
            // out, so active and unknown addresses take the same time. A new
            // code replaces the previous one.
            app()->terminating(function () use ($user, $codes) {
                static $sent = false;

                if ($sent) {
                    return;
                }

                $sent = true;

                try {
                    $user->notify(new PasswordResetCodeNotification($codes->issue($user)));
                } catch (\Throwable $e) {
                    // Never log the code or whether the address exists.
                    Log::error('Password reset code notification failed.');
                }
            });
        }

        return response()->json([
            'message' => self::RESET_CODE_SENT_MESSAGE,
            'code_expires_in' => PasswordResetCodeService::CODE_TTL_MINUTES * 60,
            'resend_in' => 60,
        ], 202);
    }

    /** Step 2: exchange the right code for a short-lived, single-use reset token. */
    public function verifyResetCode(Request $request, PasswordResetCodeService $codes)
    {
        $data = $request->validate([
            'email' => ['required', 'email:rfc', 'max:255'],
            'code' => ['required', 'string', 'max:32'],
        ]);

        $email = strtolower(trim($data['email']));
        $code = preg_replace('/\s+/', '', $data['code']);

        $token = $codes->verify(User::where('email', $email)->first(), $code);

        if ($token === null) {
            throw ValidationException::withMessages([
                'code' => [self::INVALID_CODE_MESSAGE],
            ]);
        }

        return response()->json([
            'reset_token' => $token,
            'expires_in' => PasswordResetCodeService::TOKEN_TTL_MINUTES * 60,
        ]);
    }

    /** Step 3: set the new password with the reset token from step 2. */
    public function resetPassword(Request $request, PasswordResetCodeService $codes)
    {
        $data = $request->validate([
            'email' => ['required', 'email:rfc', 'max:255'],
            'reset_token' => ['required', 'string', 'max:128'],
        ]);

        $email = strtolower(trim($data['email']));
        $token = $data['reset_token'];
        $user = User::where('email', $email)->first();

        // Check the token before the password policy so a bad, expired, or
        // already-used token always sends the user back to request a new code.
        if (! $codes->checkToken($user, $token)) {
            throw ValidationException::withMessages([
                'reset_token' => [self::INVALID_RESET_TOKEN_MESSAGE],
            ]);
        }

        $data = $request->validate([
            'password' => [
                'required',
                'string',
                'confirmed',
                new StrongPassword(
                    $user->first_name ?? '',
                    $user->last_name ?? '',
                    $email,
                    $user->middle_name ?? ''
                ),
            ],
        ]);

        $reset = DB::transaction(function () use ($user, $token, $data, $codes) {
            // Spend the token under a row lock so two parallel requests
            // cannot both use it.
            if (! $codes->checkToken($user, $token, true)) {
                return false;
            }

            $user->forceFill([
                'password' => Hash::make($data['password']),
                'remember_token' => Str::random(60),
            ])->save();

            $codes->clear($user);
            $this->revokeUserSessionsAndTokens($user);
            // No code, token or password in the entry.
            AuditTrail::record($user, 'Password reset', $user, [], [], 'Password reset via emailed code');

            return true;
        });

        if (! $reset) {
            throw ValidationException::withMessages([
                'reset_token' => [self::INVALID_RESET_TOKEN_MESSAGE],
            ]);
        }

        try {
            $user->notify(new PasswordChangedNotification());
        } catch (\Throwable $e) {
            Log::error('Password changed notification failed.');
        }

        return response()->json([
            'message' => 'Your password has been reset. You can now sign in.',
        ], 200);
    }

    public const RESET_CODE_SENT_MESSAGE = 'If an account exists for that address, we sent a 6-digit code to it.';
    public const INVALID_CODE_MESSAGE = 'Invalid or expired code';
    public const INVALID_RESET_TOKEN_MESSAGE = 'Your reset session has expired. Request a new code.';

    private function passwordResetThrottleResponse(int $retryAfter)
    {
        return response()->json([
            'message' => 'Too many reset requests. Please wait before requesting another code.',
            'retry_after' => max(1, $retryAfter),
        ], 429)->header('Retry-After', max(1, $retryAfter));
    }

    private function revokeUserSessionsAndTokens(User $user): void
    {
        if (Schema::hasTable('sessions')) {
            DB::table('sessions')->where('user_id', $user->id)->delete();
        }

        if (Schema::hasTable('personal_access_tokens')) {
            $user->tokens()->delete();
        }
    }
}
