import { useState } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { ROUTE_BY_ROLE } from '../routes/access';
import { useAuth } from '../context/AuthContext';
import {
  AuthAlert,
  AuthField,
  AuthHead,
  AuthPage,
  AuthPillButton,
} from '../components/auth/AuthPage';
import ErrorSummary from '../components/ErrorSummary';
import OrbitBackground from '../components/OrbitBackground';
import ColdStartHint from '../components/auth/ColdStartHint';
import { errorList } from '../lib/formErrors';

function getDashboardPath(roleCode) {
  return ROUTE_BY_ROLE[roleCode] || '/dashboard';
}

const BRAND = {
  cta: { to: '/register', label: 'Request access' },
};

export default function Login() {
  const navigate = useNavigate();
  const location = useLocation();
  const { signIn } = useAuth();
  // Set by the password reset page after a successful reset.
  const notice = typeof location.state?.notice === 'string' ? location.state.notice : '';

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [capsLockOn, setCapsLockOn] = useState(false);
  const [error, setError] = useState('');
  // The browser's own messages for the two fields (required, email format).
  const [fieldErrors, setFieldErrors] = useState({});
  const [attempt, setAttempt] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [keepSignedIn, setKeepSignedIn] = useState(false);
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [lockoutUntil, setLockoutUntil] = useState(null);

  function isLocked() {
    return Boolean(lockoutUntil && Date.now() < lockoutUntil);
  }

  function updateCapsLock(event) {
    if (typeof event.getModifierState === 'function') {
      setCapsLockOn(event.getModifierState('CapsLock'));
    }
  }

  /** After a submit, a field keeps its error until it is fixed. */
  function recheck(key, input) {
    if (fieldErrors[key]) setFieldErrors({ ...fieldErrors, [key]: input.validationMessage });
  }

  async function handleLogin(e) {
    e.preventDefault();
    if (submitting) return;

    const { email: emailInput, password: passwordInput } = e.currentTarget.elements;
    const found = { email: emailInput.validationMessage, password: passwordInput.validationMessage };
    setAttempt(attempt + 1);
    setFieldErrors(found);
    setError('');
    if (found.email || found.password) return;

    if (isLocked()) {
      const seconds = Math.max(1, Math.ceil((lockoutUntil - Date.now()) / 1000));
      setError(`Too many failed attempts. Please try again in ${seconds}s.`);
      return;
    }

    setSubmitting(true);

    try {
      const user = await signIn(email.trim(), password, keepSignedIn);
      setFailedAttempts(0);
      setLockoutUntil(null);
      // The last chosen workspace (project + role), else the account role's home.
      navigate(user?.home || getDashboardPath(user?.role), { replace: true });
    } catch (err) {
      const message = (err?.message || '').toLowerCase();

      if (message.includes('awaiting') || message.includes('pending') || message.includes('approval')) {
        setError('Your account is awaiting approval.');
      } else if (message.includes('too many')) {
        setError('Too many sign-in attempts. Please wait a minute and try again.');
      } else {
        setError('Invalid email or password.');
        const nextAttempts = failedAttempts + 1;
        setFailedAttempts(nextAttempts);
        if (nextAttempts >= 5) {
          setLockoutUntil(Date.now() + 30_000);
        }
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthPage brand={BRAND} backdrop={<OrbitBackground />}>
      <AuthHead eyebrow="Welcome back" title="Sign in">
        Use your email address to continue.
      </AuthHead>

      {!error && notice && <AuthAlert tone="success">{notice}</AuthAlert>}

      <form className="signin-form" onSubmit={handleLogin} noValidate>
        <AuthField id="login-email" label="Email address" required icon="mail" error={fieldErrors.email}>
          <input
            id="login-email"
            name="email"
            className="signin-input"
            type="email"
            value={email}
            onChange={(e) => { setEmail(e.target.value); recheck('email', e.target); }}
            placeholder="name@example.com"
            autoComplete="email"
            aria-invalid={Boolean(fieldErrors.email) || undefined}
            aria-describedby={fieldErrors.email ? 'login-email-error' : undefined}
            required
          />
        </AuthField>

        <AuthField
          id="login-password"
          label="Password"
          required
          icon="lock"
          error={fieldErrors.password}
          hint={capsLockOn ? 'Caps Lock is on.' : ''}
          hintId="login-caps-lock"
          hintLive
        >
          <input
            id="login-password"
            name="password"
            className="signin-input signin-input--password"
            type={showPassword ? 'text' : 'password'}
            value={password}
            onChange={(e) => { setPassword(e.target.value); recheck('password', e.target); }}
            onKeyDown={updateCapsLock}
            onKeyUp={updateCapsLock}
            onBlur={() => setCapsLockOn(false)}
            placeholder="Enter your password"
            autoComplete="current-password"
            aria-invalid={Boolean(fieldErrors.password) || undefined}
            aria-describedby={[fieldErrors.password && 'login-password-error', capsLockOn && 'login-caps-lock'].filter(Boolean).join(' ') || undefined}
            required
          />
          <button
            type="button"
            className="signin-reveal"
            onClick={() => setShowPassword((value) => !value)}
            aria-pressed={showPassword}
            aria-controls="login-password"
          >
            {showPassword ? 'Hide' : 'Show'}
          </button>
        </AuthField>

        <div className="signin-row">
          <label className="signin-check" htmlFor="login-keep-signed-in">
            <input
              id="login-keep-signed-in"
              type="checkbox"
              checked={keepSignedIn}
              onChange={(e) => setKeepSignedIn(e.target.checked)}
            />
            <span>Keep me signed in</span>
          </label>

          <Link to="/forgot-password" className="signin-link">Forgot password?</Link>
        </div>

        <ErrorSummary
          errors={errorList([['email', 'login-email', 'Email address'], ['password', 'login-password', 'Password']], fieldErrors)}
          message={error}
          attempt={attempt}
          busy={submitting}
        />
        <AuthPillButton type="submit" disabled={submitting}>
          {submitting ? 'Signing in…' : 'Sign in'}
        </AuthPillButton>
        <ColdStartHint pending={submitting} />
      </form>
    </AuthPage>
  );
}
