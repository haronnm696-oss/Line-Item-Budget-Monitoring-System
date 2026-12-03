import { useState } from 'react';
import ErrorSummary from './ErrorSummary';
import { FieldError, FormLabel } from './FormField';
import { changePassword } from '../api/profile';
import { failureMessage } from '../lib/apiResult';
import { errorList, fieldRows } from '../lib/formErrors';
import { useSubmitErrors } from '../lib/useSubmitErrors';
import {
  EMPTY_PASSWORD_FORM, PASSWORD_CHANGED_TEXT, PASSWORD_FIELDS, changePasswordErrors, newPasswordRules, serverPasswordErrors,
} from '../lib/changePassword';

/**
 * Profile page "Change password" card (every role): current, new and
 * confirm, each with Show. On success the other sessions are signed out
 * (the server) and this one stays signed in.
 */
export default function ChangePasswordCard({ user, onChanged }) {
  const [form, setForm] = useState(EMPTY_PASSWORD_FORM);
  const [shown, setShown] = useState({});
  const [saving, setSaving] = useState(false);
  const problems = useSubmitErrors(form, () => changePasswordErrors(form, user));
  const { errors } = problems;

  const set = (key) => (event) => {
    const value = event.target.value;
    setForm((current) => ({ ...current, [key]: value }));
  };

  async function submit(event) {
    event.preventDefault();
    if (saving || !problems.check()) return;

    setSaving(true);
    try {
      await changePassword(form);
      setForm(EMPTY_PASSWORD_FORM);
      problems.reset();
      setShown({});
      onChanged?.(PASSWORD_CHANGED_TEXT);
    } catch (err) {
      const fields = serverPasswordErrors(err);
      const response = err?.cause?.response;
      problems.fail(fields, Object.keys(fields).length > 0
        ? ''
        : failureMessage(response?.data, response?.status ?? err?.status ?? 0, 'Could not change the password. Please try again.'));
    } finally {
      setSaving(false);
    }
  }

  const rules = newPasswordRules(form.password, user);

  return (
    <section className="program-card profile-card profile-password" aria-labelledby="profile-password-title">
      <h2 className="program-card-title" id="profile-password-title">Change password</h2>

      <form className="profile-password-form" onSubmit={submit} noValidate>
        {PASSWORD_FIELDS.map(({ key, label, autoComplete }) => {
          const id = `profile-${key}`;
          const error = errors[key];
          const hintId = key === 'password' ? `${id}-rules` : undefined;
          const describedBy = [error ? `${id}-error` : null, hintId].filter(Boolean).join(' ') || undefined;
          return (
            <div className="program-field" key={key}>
              <FormLabel htmlFor={id} required>{label}</FormLabel>
              <div className="profile-password-row">
                <input
                  id={id}
                  className="program-input"
                  type={shown[key] ? 'text' : 'password'}
                  value={form[key]}
                  onChange={set(key)}
                  autoComplete={autoComplete}
                  aria-invalid={Boolean(error) || undefined}
                  aria-describedby={describedBy}
                  disabled={saving}
                />
                <button
                  type="button"
                  className="program-btn"
                  onClick={() => setShown((current) => ({ ...current, [key]: !current[key] }))}
                  aria-pressed={Boolean(shown[key])}
                  aria-controls={id}
                  aria-label={`${shown[key] ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
                >
                  {shown[key] ? 'Hide' : 'Show'}
                </button>
              </div>
              {key === 'password' && (
                <ul className="profile-password-rules" id={hintId}>
                  {rules.map((rule) => (
                    <li key={rule.key} className={rule.met ? 'is-met' : ''}>
                      <span aria-hidden="true">{rule.met ? '✓' : '•'}</span> {rule.label}
                      <span className="pa-sr-only">{rule.met ? ' (done)' : ' (not yet)'}</span>
                    </li>
                  ))}
                </ul>
              )}
              <FieldError id={id} message={error} />
            </div>
          );
        })}

        <ErrorSummary
          errors={errorList(fieldRows('profile-', PASSWORD_FIELDS.map(({ key, label }) => [key, label])), errors)}
          message={problems.message}
          attempt={problems.attempt}
          busy={saving}
        />
        <div className="profile-actions">
          <button type="submit" className="program-btn primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </section>
  );
}
