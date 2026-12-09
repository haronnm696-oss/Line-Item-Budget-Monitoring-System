import { useState } from 'react';
import {
  contactNumberCounter,
  contactNumberError,
  isEmailFormat,
  MIDDLE_NAME_HINT,
  MIDDLE_NAME_MAX,
  middleNameError,
  nameError,
} from '../../lib/authValidation';
import ContactNumberInput from '../ContactNumberInput';
import AcademicUnitFields from '../AcademicUnitFields';
import ErrorSummary from '../ErrorSummary';
import { FieldError, FormLabel, RequiredNote } from '../FormField';
import { academicUnitErrors, academicUnitPayload } from '../../lib/academicUnits';
import { errorList } from '../../lib/formErrors';
import { useAcademicUnits } from '../../lib/useAcademicUnits';
import { useSubmitErrors } from '../../lib/useSubmitErrors';
import { ACCOUNT_ROLE_OPTIONS } from '../../lib/roles';

// Never Program Leader (one Program Leader; see lib/roles.js).
const ROLES = ACCOUNT_ROLE_OPTIONS.map((option) => [option.slug, option.label]);

// One message for every empty required field, written once under the fields.
const REQUIRED_MESSAGE = 'First name, last name, email, position and role are required.';

export default function ProgramAddUserModal({ open, busy = false, onSave, onClose }) {
  const [form, setForm] = useState({
    firstName: '',
    middleName: '',
    lastName: '',
    email: '',
    position: '',
    college: '',
    department: '',
    officeName: '',
    contactNumber: '',
    role: '',
  });
  const [contactTouched, setContactTouched] = useState(false);
  const units = useAcademicUnits();
  const unitsReady = units.status === 'ready';

  // Keys as the server names them, so its field errors land on the same fields.
  const values = {
    first_name: form.firstName,
    middle_name: form.middleName,
    last_name: form.lastName,
    email: form.email,
    position: form.position,
    role: form.role,
    college: form.college,
    department: form.department,
    office_name: form.officeName,
    contact_number: form.contactNumber,
  };

  function validate() {
    const next = {};
    for (const key of ['first_name', 'last_name', 'email', 'position', 'role']) {
      if (!values[key]) next[key] = REQUIRED_MESSAGE;
    }
    for (const key of ['first_name', 'last_name']) {
      const message = nameError(values[key]);
      if (message) next[key] = message;
    }
    // Optional: blank is fine.
    const middle = middleNameError(values.middle_name);
    if (middle) next.middle_name = middle;
    if (!next.email && !isEmailFormat(form.email.trim())) next.email = 'Enter a valid email address.';
    if (unitsReady) Object.assign(next, academicUnitErrors(form, units.data));
    else next.units = 'The list of colleges and units has not loaded yet.';
    const contact = contactNumberError(form.contactNumber);
    if (contact) next.contact_number = contact;
    return next;
  }

  const problems = useSubmitErrors(values, validate);
  const { errors } = problems;
  // Also shown once the field is left; optional, so empty is fine.
  const contactError = errors.contact_number || (contactTouched ? contactNumberError(form.contactNumber) : '');
  const requiredMissing = Object.values(errors).includes(REQUIRED_MESSAGE);

  if (!open) return null;

  const a11y = (id, key) => ({
    id,
    'aria-invalid': Boolean(errors[key]) || undefined,
    'aria-describedby': errors[key] ? (errors[key] === REQUIRED_MESSAGE ? 'pu-required-error' : `${id}-error`) : undefined,
  });
  const ownError = (id, key) => errors[key] !== REQUIRED_MESSAGE && <FieldError id={id} message={errors[key]} />;

  function close() {
    if (busy) return;
    problems.reset();
    onClose();
  }

  function handleSubmit(event) {
    event.preventDefault();
    if (busy || !problems.check()) return;

    onSave({
      first_name: form.firstName.trim(),
      middle_name: form.middleName.trim() || null,
      last_name: form.lastName.trim(),
      email: form.email.trim().toLowerCase(),
      position: form.position.trim(),
      ...academicUnitPayload(form, units.data),
      contact_number: form.contactNumber || null,
      role: form.role,
    }, problems.fail);
  }

  return (
    <div className="program-modal-overlay" onClick={close} role="dialog" aria-modal="true" aria-labelledby="program-add-user-title">
      <div className="program-modal wide" onClick={(event) => event.stopPropagation()}>
        <div className="program-modal-head">
          <div>
            <div className="program-modal-title" id="program-add-user-title">Add user</div>
            <p className="program-card-sub">The Program Leader creates the account; the user sets a password by email.</p>
          </div>
          <button type="button" className="program-icon-btn" onClick={close} aria-label="Close">×</button>
        </div>

        <form onSubmit={handleSubmit} noValidate>
          <RequiredNote />
          <div className="program-form-grid">
            <div className="program-name-row full">
              <div className="program-field">
                <FormLabel htmlFor="pu-first" required>First name</FormLabel>
                <input {...a11y('pu-first', 'first_name')} className="program-input" value={form.firstName} disabled={busy} onChange={(event) => setForm({ ...form, firstName: event.target.value })} placeholder="Juan" autoComplete="given-name" />
                {ownError('pu-first', 'first_name')}
              </div>
              <div className="program-field">
                <FormLabel htmlFor="pu-middle" optional>Middle name</FormLabel>
                <input
                  id="pu-middle"
                  className="program-input"
                  value={form.middleName}
                  disabled={busy}
                  onChange={(event) => setForm({ ...form, middleName: event.target.value })}
                  placeholder="Santos"
                  autoComplete="additional-name"
                  maxLength={MIDDLE_NAME_MAX}
                  aria-invalid={Boolean(errors.middle_name) || undefined}
                  aria-describedby={errors.middle_name ? 'pu-middle-error pu-middle-hint' : 'pu-middle-hint'}
                />
                <div className="ld-hint" id="pu-middle-hint">{MIDDLE_NAME_HINT}</div>
                {ownError('pu-middle', 'middle_name')}
              </div>
              <div className="program-field">
                <FormLabel htmlFor="pu-last" required>Last name</FormLabel>
                <input {...a11y('pu-last', 'last_name')} className="program-input" value={form.lastName} disabled={busy} onChange={(event) => setForm({ ...form, lastName: event.target.value })} placeholder="Dela Cruz" autoComplete="family-name" />
                {ownError('pu-last', 'last_name')}
              </div>
            </div>
            <div className="program-field">
              <FormLabel htmlFor="pu-email" required>Email address</FormLabel>
              <input {...a11y('pu-email', 'email')} className="program-input" type="email" value={form.email} disabled={busy} onChange={(event) => setForm({ ...form, email: event.target.value })} placeholder="name@example.com" autoComplete="email" />
              {ownError('pu-email', 'email')}
            </div>
            <div className="program-field">
              <FormLabel htmlFor="pu-position" required>Position</FormLabel>
              <input {...a11y('pu-position', 'position')} className="program-input" value={form.position} disabled={busy} onChange={(event) => setForm({ ...form, position: event.target.value })} placeholder="Professor VI, CNSM" />
              {ownError('pu-position', 'position')}
            </div>
            <div className="program-field">
              {/* Not "pu-role": that is the page's role filter. */}
              <FormLabel htmlFor="pu-new-role" required>Default role</FormLabel>
              <select {...a11y('pu-new-role', 'role')} className="program-select" value={form.role} disabled={busy} onChange={(event) => setForm({ ...form, role: event.target.value })}>
                <option value="">Select a role</option>
                {ROLES.map(([slug, label]) => (
                  <option key={slug} value={slug}>{label}</option>
                ))}
              </select>
              {ownError('pu-new-role', 'role')}
            </div>
            <AcademicUnitFields
              units={units}
              form={form}
              onChange={setForm}
              errors={errors}
              disabled={busy}
              idPrefix="pu"
            />
            <div className="program-field full">
              <FormLabel htmlFor="pu-contact" optional>Contact number</FormLabel>
              <ContactNumberInput
                id="pu-contact"
                className="program-input"
                value={form.contactNumber}
                disabled={busy}
                onValueChange={(value) => setForm({ ...form, contactNumber: value })}
                onBlur={() => setContactTouched(true)}
                aria-invalid={Boolean(contactError) || undefined}
                aria-describedby={contactError ? 'pu-contact-error pu-contact-count' : 'pu-contact-count'}
              />
              <div className="ld-hint" id="pu-contact-count">{contactNumberCounter(form.contactNumber)}</div>
              <FieldError id="pu-contact" message={contactError} />
            </div>
          </div>

          {requiredMissing && <FieldError id="pu-required" message={REQUIRED_MESSAGE} />}
          <ErrorSummary
            errors={errorList([
              ['first_name', 'pu-first', 'First name'],
              ['middle_name', 'pu-middle', 'Middle name'],
              ['last_name', 'pu-last', 'Last name'],
              ['email', 'pu-email', 'Email address'],
              ['position', 'pu-position', 'Position'],
              ['role', 'pu-new-role', 'Default role'],
              ...(unitsReady ? [
                ['college', 'pu-college', 'College or unit'],
                ['department', 'pu-department', 'Department'],
                ['office_name', 'pu-office', 'Office or unit name'],
              ] : []),
              ['contact_number', 'pu-contact', 'Contact number'],
            ], errors)}
            message={problems.message}
            attempt={problems.attempt}
            busy={busy}
          />

          <div className="program-modal-actions">
            <button type="button" className="program-btn" onClick={close} disabled={busy}>Cancel</button>
            <button type="submit" className="program-btn primary" disabled={busy}>
              {busy ? 'Creating…' : 'Add user'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
