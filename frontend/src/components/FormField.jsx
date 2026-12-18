import { Children, cloneElement, isValidElement } from 'react';

/*
 * One form field style for every form and modal (Login, Register and Forgot
 * password keep their own auth styles):
 *   - label in sentence case, 13px semibold;
 *   - a red "*" after the label when the field is required;
 *   - " (optional)" in grey, normal weight, when it is optional;
 *   - helper text (file types, sizes, examples) as grey 12px text UNDER the
 *     control, never inside the label.
 * Display only: it never changes validation, `required` attributes or
 * what is sent.
 */

/**
 * The red " *" after a required field's label, with "(required)" for screen
 * readers. The one marker for every label (FormLabel, the sign-in pages'
 * AuthField, legends), so it always looks the same.
 */
export function RequiredMark() {
  return <><span className="form-label-required" aria-hidden="true"> *</span><span className="pa-sr-only"> (required)</span></>;
}

/** "Fields marked * are required." above a long form, in the helper text style. */
export function RequiredNote({ className = 'form-hint' }) {
  return (
    <p className={`${className} form-required-note`}>
      Fields marked <span className="form-label-required" aria-hidden="true">*</span><span className="pa-sr-only">with an asterisk</span> are required.
    </p>
  );
}

/** The label alone, for fields whose layout is built by hand. */
export function FormLabel({ htmlFor, required = false, optional = false, as: Tag = 'label', className = '', id, children }) {
  return (
    <Tag htmlFor={Tag === 'label' ? htmlFor : undefined} id={id} className={`form-label${className ? ` ${className}` : ''}`}>
      {children}
      {required && <RequiredMark />}
      {optional && <span className="form-label-optional"> (optional)</span>}
    </Tag>
  );
}

/** Grey 12px helper text under a control. */
export function FormHint({ id, children }) {
  if (children == null || children === false || children === '') return null;
  return <p className="form-hint" id={id}>{children}</p>;
}

/**
 * The error under a hand-built field; its control gets invalidProps(id, message)
 * (lib/formErrors). The ErrorSummary announces it, so this is not a live region.
 */
export function FieldError({ id, message }) {
  if (!message) return null;
  return <p className="program-error" id={`${id}-error`}>{message}</p>;
}

/**
 * What still needs fixing on a saved line item (LibIssueService), under its
 * field: the same red text and ⚠ as the red rows of Form B (.fb-issues).
 */
export function FieldIssues({ id, messages }) {
  if (!messages || messages.length === 0) return null;
  return (
    <ul className="fb-issues" id={`${id}-issue`}>
      {messages.map((message) => (
        <li key={message}><span aria-hidden="true">⚠ </span><span className="pa-sr-only">Needs fixing: </span>{message}</li>
      ))}
    </ul>
  );
}

/**
 * Label + control + helper text + error. `children` is either the control
 * itself or a function receiving `{ id, aria-invalid, aria-describedby }`
 * to spread on the control. `issue`: messages of what needs fixing on the
 * saved value (FieldIssues), also in aria-describedby.
 */
export default function FormField({ id, label, required = false, optional = false, hint, error, issue = null, full = false, className = '', children }) {
  const issues = Array.isArray(issue) ? issue : (issue ? [issue] : []);
  const describedBy = [error ? `${id}-error` : (hint ? `${id}-hint` : null), issues.length > 0 ? `${id}-issue` : null]
    .filter(Boolean).join(' ') || undefined;
  const a11y = { id, 'aria-invalid': Boolean(error) || undefined, 'aria-describedby': describedBy };
  let control;
  if (typeof children === 'function') {
    control = children(a11y);
  } else {
    // A single control element gets the error state, and the helper or error text as its description.
    const only = Children.count(children) === 1 && isValidElement(children) ? children : null;
    control = only && describedBy
      ? cloneElement(only, {
        'aria-invalid': only.props['aria-invalid'] ?? a11y['aria-invalid'],
        'aria-describedby': only.props['aria-describedby'] ?? describedBy,
      })
      : children;
  }
  return (
    <div className={`program-field form-field${full ? ' full' : ''}${className ? ` ${className}` : ''}`}>
      <FormLabel htmlFor={id} required={required} optional={optional}>{label}</FormLabel>
      {control}
      {hint && !error && <FormHint id={`${id}-hint`}>{hint}</FormHint>}
      {error && <p className="program-error" id={`${id}-error`}>{error}</p>}
      <FieldIssues id={id} messages={issues} />
    </div>
  );
}
