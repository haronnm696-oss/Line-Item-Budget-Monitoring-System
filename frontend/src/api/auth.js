import client from './client';
import { apiCache } from './cache';
import { ENDPOINTS } from './endpoints';
import { ROLE_MAP, normalizeRole } from '../lib/roles';
import { displayName } from '../lib/displayName';
import {
  isValidLoginEmail,
  isEmailFormat,
  mapRegisterFieldErrors,
  sanitizeContactNumber,
} from '../lib/authValidation';

const USE_MOCK = import.meta.env.VITE_USE_MOCK === 'true';

export function normalizeEmail(raw) {
  return (raw || '').trim().toLowerCase();
}

export function isValidEmail(raw) {
  // the student (@s.) and faculty/staff MSU domains.
  return isValidLoginEmail(normalizeEmail(raw));
}

// Demo accounts used only when VITE_USE_MOCK=true. Passwords are verified
// here so mock mode behaves like the real backend.
const MOCK_USERS = [
  { email: 'program.leader@gmail.com', password: 'password123', code: 'PRG' },
  { email: 'project.leader@gmail.com', password: 'password123', code: 'PL' },
  { email: 'researcher@gmail.com', password: 'password123', code: 'RES' },
  { email: 'assistant@gmail.com', password: 'password123', code: 'RA' },
  { email: 'finance@gmail.com', password: 'password123', code: 'FIN' },
  // Demo / sample accounts (default demo password: Password123!)
  { email: 'ilham.gaml@msumain.edu.ph', password: 'Password123!', code: 'PRG' },
  { email: 'project.leader@msumain.edu.ph', password: 'Password123!', code: 'PL' },
  { email: 'ra.sample@msumain.edu.ph', password: 'Password123!', code: 'RA' },
  { email: 'researcher.sample@msumain.edu.ph', password: 'Password123!', code: 'RES' },
];

// Display names for the demo login only (VITE_USE_MOCK=true).
const MOCK_NAMES = {
  PRG: ['Dr. Rahana Bayabao', 'RB'],
  PL: ['Dr. Aminah Macarambon', 'AM'],
  RES: ['Sittie Dimaporo', 'SD'],
  RA: ['Norjannah Haron', 'NH'],
  FIN: ['Faisal Sarip', 'FS'],
};

function toMockUser(code, email) {
  const role = ROLE_MAP[code];
  const [name, initials] = MOCK_NAMES[code];
  return { id: 0, name, email, role: code, role_slug: role.slug, roleLabel: role.label, avatar_initials: initials };
}

export async function login(email, password, remember = false) {
  const cleanEmail = normalizeEmail(email);
  if (!cleanEmail || !isValidEmail(cleanEmail)) {
    throw new Error('Enter a valid email address.');
  }
  if (!password || password.length < 8) {
    throw new Error('Password must be at least 8 characters.');
  }

  if (USE_MOCK) {
    const found = MOCK_USERS.find((u) => u.email === cleanEmail);
    if (!found || found.password !== password) {
      throw new Error('Invalid email or password.');
    }
    return toMockUser(found.code, cleanEmail);
  }

  try {
    await client.get(ENDPOINTS.csrf); // prime the XSRF cookie for Sanctum SPA auth
    const res = await client.post(ENDPOINTS.login, {
      email: cleanEmail,
      password,
      remember: Boolean(remember),
    });
    const user = res.data.user;
    const code = normalizeRole(user);
    if (!code) throw new Error('Your account has no role assigned. Contact your administrator.');
    return { ...user, email: cleanEmail, role: code };
  } catch (err) {
    if (err.message === 'Your account has no role assigned. Contact your administrator.') throw err;
    const status = err.response?.status;
    if (status === 422) {
      const firstError = err.response?.data?.errors
        ? Object.values(err.response.data.errors).flat()[0]
        : null;
      throw new Error(firstError || err.response?.data?.message || 'Invalid email or password.');
    }
    if (status === 403) throw new Error(err.response?.data?.message || 'This account is deactivated.');
    if (status === 429) throw new Error('Too many sign-in attempts. Please wait a minute and try again.');
    if (status === 401) throw new Error('Invalid email or password.');
    throw new Error(err.response?.data?.message || 'Sign in failed. Check your connection and try again.');
  }
}

export async function register({ name: _name, email, password, first_name, middle_name, last_name, employee_id, contact_number, college, department, office_name, role } = {}) {
  const cleanEmail = normalizeEmail(email);
  const cleanFirstName = (first_name || '').trim();
  const cleanMiddleName = (middle_name || '').trim();
  const cleanLastName = (last_name || '').trim();
  const cleanName = displayName(cleanFirstName, cleanMiddleName, cleanLastName);

  if (!cleanFirstName || !cleanLastName) {
    throw new Error('First and last name are required.');
  }
  if (!cleanEmail || !isEmailFormat(cleanEmail)) {
    throw new Error('Enter a valid email address.');
  }
  if (!password || password.length < 8) {
    throw new Error('Password must be at least 8 characters.');
  }

  const cleanContact = contact_number ? sanitizeContactNumber(contact_number) : '';

  if (USE_MOCK) {
    if (MOCK_USERS.find((u) => u.email === cleanEmail)) {
      throw Object.assign(new Error('An account with this email already exists.'), {
        fieldErrors: { email: 'An account with this email already exists.' },
      });
    }
    const initials = (cleanName.match(/\b\w/g) || []).slice(0, 2).join('').toUpperCase() || 'U';
    return {
      pending: true,
      message: 'Account submitted. A Program Leader must approve it and assign a role before you can sign in.',
      user: {
        id: Date.now(),
        name: cleanName,
        email: cleanEmail,
        role: null,
        role_slug: null,
        roleLabel: 'Pending approval',
        status: 'Pending',
        is_active: false,
        avatar_initials: initials,
      },
    };
  }

  try {
    await client.get(ENDPOINTS.csrf); // prime the XSRF cookie for Sanctum SPA auth
    const res = await client.post(ENDPOINTS.register, {
      first_name: cleanFirstName,
      // Optional: blank is sent as '' and saved as no middle name.
      middle_name: cleanMiddleName,
      last_name: cleanLastName,
      email: cleanEmail,
      password,
      employee_id: employee_id || undefined,
      contact_number: cleanContact || undefined,
      college: college || undefined,
      department: department || undefined,
      office_name: office_name || undefined,
      // Role on the project (a role slug); the Program Leader confirms it.
      role: role || undefined,
    });
    return res.data;
  } catch (err) {
    const status = err.response?.status;
    const rawFieldErrors = err.response?.data?.errors || null;
    const fieldErrors = rawFieldErrors ? mapRegisterFieldErrors(rawFieldErrors) : null;
    const serverMessage = err.response?.data?.message;
    const safeServerMessage = serverMessage && !/server error/i.test(serverMessage)
      ? serverMessage
      : 'Registration failed. Check your connection and try again.';

    if (status === 422) {
      const firstError = fieldErrors ? Object.values(fieldErrors)[0] : null;
      const error = new Error(firstError || safeServerMessage || 'Registration failed.');
      error.fieldErrors = fieldErrors;
      error.status = status;
      throw error;
    }
    if (status === 409) {
      const message = err.response?.data?.message || 'An account with this email already exists.';
      const error = new Error(message);
      error.fieldErrors = { email: 'An account with this email already exists.' };
      error.status = status;
      throw error;
    }
    const error = new Error(safeServerMessage || 'Registration failed. Check your connection and try again.');
    error.status = status;
    throw error;
  }
}

function authError(message, err) {
  const error = new Error(message);
  error.status = err?.response?.status;
  error.errors = err?.response?.data?.errors;
  const retryAfter = Number(err?.response?.data?.retry_after || err?.response?.headers?.['retry-after']);
  if (retryAfter > 0) error.retryAfter = retryAfter;
  return error;
}

function firstFieldError(err) {
  const errors = err?.response?.data?.errors;
  return errors ? Object.values(errors).flat()[0] : null;
}

// Step 1 of the password reset: email a 6-digit code. The reply is the same
// whether or not the address has an account.
export async function forgotPassword(email) {
  const cleanEmail = normalizeEmail(email);
  if (!cleanEmail || !isValidLoginEmail(cleanEmail)) {
    throw new Error('Enter a valid email address.');
  }

  if (USE_MOCK) {
    // Mock mode: don't reveal whether the email exists. Any 6 digits verify.
    return {
      message: 'If an account exists for that address, we sent a 6-digit code to it.',
      code_expires_in: 600,
      resend_in: 60,
    };
  }

  try {
    await client.get(ENDPOINTS.csrf);
    const res = await client.post(ENDPOINTS.forgotPassword, { email: cleanEmail });
    return res.data;
  } catch (err) {
    const status = err.response?.status;
    if (status === 422) {
      throw authError(firstFieldError(err) || err.response?.data?.message || 'Enter a valid email address.', err);
    }
    if (status === 429) {
      throw authError('Too many reset requests. Please wait before requesting another code.', err);
    }
    throw authError('We could not send the code. Check your connection and try again.', err);
  }
}

// Step 2: exchange the emailed code for a short-lived reset token.
export async function verifyResetCode({ email, code }) {
  const cleanEmail = normalizeEmail(email);
  const cleanCode = String(code ?? '').replace(/\D/g, '');

  if (USE_MOCK) {
    if (!/^\d{6}$/.test(cleanCode)) {
      throw Object.assign(new Error('Invalid or expired code'), { status: 422, errors: { code: ['Invalid or expired code'] } });
    }
    return { reset_token: 'mock-reset-token', expires_in: 600 };
  }

  try {
    await client.get(ENDPOINTS.csrf);
    const res = await client.post(ENDPOINTS.verifyResetCode, { email: cleanEmail, code: cleanCode });
    return res.data;
  } catch (err) {
    const status = err.response?.status;
    if (status === 422) throw authError('Invalid or expired code', err);
    if (status === 429) throw authError('Too many attempts. Please wait a minute and try again.', err);
    throw authError('We could not check the code. Check your connection and try again.', err);
  }
}

// Step 3: set the new password with the reset token from step 2.
export async function resetPassword({ email, resetToken, password, passwordConfirmation }) {
  const cleanEmail = normalizeEmail(email);
  if (!cleanEmail || !isValidLoginEmail(cleanEmail) || !resetToken) {
    throw Object.assign(new Error('Your reset session has expired. Request a new code.'), {
      status: 422,
      errors: { reset_token: ['Your reset session has expired. Request a new code.'] },
    });
  }
  if (!password) {
    throw new Error('Enter a new password.');
  }

  if (USE_MOCK) {
    const found = MOCK_USERS.find((u) => u.email === cleanEmail);
    if (found) found.password = password;
    return { message: 'Your password has been reset. You can now sign in.' };
  }

  try {
    await client.get(ENDPOINTS.csrf);
    const res = await client.post(ENDPOINTS.resetPassword, {
      email: cleanEmail,
      reset_token: resetToken,
      password,
      password_confirmation: passwordConfirmation ?? password,
    });
    return res.data;
  } catch (err) {
    const status = err.response?.status;
    if (status === 422) {
      throw authError(firstFieldError(err) || err.response?.data?.message || 'Your reset session has expired. Request a new code.', err);
    }
    if (status === 429) throw authError('Too many requests. Please wait before trying again.', err);
    throw authError('We could not reset your password. Check your connection and try again.', err);
  }
}

export async function logout() {
  if (USE_MOCK) return;
  try {
    await client.post(ENDPOINTS.logout);
  } catch {
    // best-effort — clearing local session state still happens in AuthContext
  }
}

export async function fetchCurrentUser() {
  if (USE_MOCK) return null;
  try {
    // Through the GET cache (api/cache.js): callers at the same moment share one request.
    const data = await apiCache.get(ENDPOINTS.me, () => client.get(ENDPOINTS.me).then((res) => res.data));
    const user = data.user;
    const code = normalizeRole(user);
    if (!code) return null;
    return { ...user, role: code };
  } catch {
    return null;
  }
}
