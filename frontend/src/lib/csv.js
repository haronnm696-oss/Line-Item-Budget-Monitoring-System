/**
 * CSV cells built in the browser (Reports, Audit log), the same way as
 * the server's App\Support\Csv: RFC 4180 quoting, and a guard against
 * formula injection: Excel and Sheets run a cell that starts with = + - @
 * (or a tab / carriage return) as a formula, so such text (a line item
 * named "=HYPERLINK(...)") gets a leading apostrophe and shows as text.
 * Indented text is checked after its spaces; plain numbers stay as they are.
 */

const NUMBER = /^[+-]?\d+(\.\d+)?$/;
const FORMULA = /^\s*[=+\-@]|^[\t\r]/;

/** Text that a spreadsheet would run as a formula, made plain text. */
export function guardFormula(text) {
  const value = String(text);
  if (NUMBER.test(value)) return value;
  return FORMULA.test(value) ? `'${value}` : value;
}

/** One CSV cell: blank for null, numbers as is, text guarded and quoted when needed. */
export function csvCell(value) {
  if (value === null || value === undefined) return '';
  const textValue = typeof value === 'number' ? String(value) : guardFormula(value);
  return /[",\r\n]/.test(textValue) ? `"${textValue.replace(/"/g, '""')}"` : textValue;
}

/** Rows of objects as CSV, one column per header (header row first). */
export function csvRows(rows, headers) {
  return [headers.map(csvCell).join(','), ...rows.map((row) => headers.map((header) => csvCell(row[header])).join(','))].join('\n');
}
