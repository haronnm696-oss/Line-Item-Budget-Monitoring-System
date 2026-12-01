import { CONTACT_NUMBER_LENGTH, formatContactNumber, pasteContactNumber, sanitizeContactNumber } from '../lib/authValidation';

/**
 * Contact number input: digits only (spaces, dashes and letters are dropped
 * as the user types or pastes), at most 11, numeric keypad on phones.
 * `onValueChange` receives the cleaned value. The counter ("7/11") and the
 * error message are rendered by the form around it. `formatted` shows the
 * digits grouped as "0917 123 4567" (the value passed on stays digits only).
 */
export default function ContactNumberInput({ value, onValueChange, formatted = false, ...props }) {
  const current = String(value ?? '');
  const shown = formatted ? formatContactNumber(current) : current;
  return (
    <input
      type="tel"
      inputMode="numeric"
      autoComplete="tel"
      placeholder={formatted ? '0917 123 4567' : '09171234567'}
      {...props}
      // Room for the two spaces of the grouped form.
      maxLength={formatted ? CONTACT_NUMBER_LENGTH + 2 : CONTACT_NUMBER_LENGTH}
      value={shown}
      onChange={(event) => onValueChange(sanitizeContactNumber(event.target.value))}
      onPaste={(event) => {
        // Clean the pasted text before the browser's maxLength cuts it.
        event.preventDefault();
        const field = event.currentTarget;
        onValueChange(pasteContactNumber(shown, event.clipboardData?.getData('text'), field.selectionStart, field.selectionEnd));
      }}
    />
  );
}
