import { moneyNumber } from './moneyInput.js';

/**
 * The optional Form B computation of a line item, mirroring the server
 * (backend/app/Support/LineItemComputation.php):
 *
 *   quantity x rate [per month|quarter] x periods = amount
 *   1 x 8,800/mo x 12 = 105,600
 *   "One (1) Project Leader @ ₱8,800.00/mo. x 12 mos."
 *
 * A computation is present when quantity and rate are both filled; periods
 * defaults to 1 and the rate period is optional (older rows may have none).
 * The line item dialog's own rules and wording: lib/lineItemForm.js.
 */

const PERIOD_WORDS = {
  month: ['/mo.', 'mo.', 'mos.'],
  quarter: ['/qtr.', 'qtr.', 'qtrs.'],
};

const filled = (value) => value !== null && value !== undefined && String(value).trim() !== '';

export function hasComputation(row) {
  return filled(row?.quantity) && filled(row?.rate);
}

/** quantity x rate x periods (rounded to centavos), or null without a computation. */
export function computedAmount(row) {
  if (!hasComputation(row)) return null;
  const quantity = Math.trunc(Number(row.quantity));
  // The rate is a peso field: "8,800.00" and "₱ 8,800" are accepted (lib/moneyInput).
  const rate = moneyNumber(row.rate);
  const periods = filled(row.periods) ? Math.trunc(Number(row.periods)) : 1;
  if (!Number.isFinite(quantity) || !Number.isFinite(rate) || !Number.isFinite(periods)) return null;
  return Math.round(quantity * rate * periods * 100) / 100;
}

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

/** English words for a whole number (0 – 999,999,999). */
export function numberWords(n) {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : '');
  if (n < 1000) return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${numberWords(n % 100)}` : ''}`;
  for (const [size, name] of [[1000000, 'million'], [1000, 'thousand']]) {
    if (n >= size) return `${numberWords(Math.floor(n / size))} ${name}${n % size ? ` ${numberWords(n % size)}` : ''}`;
  }
  return String(n);
}

const money = (value) => Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// "One (1)", "Twenty-one (21)", "One hundred (100)" at the start of an item
// name, followed by the rest of the name (after a space) or nothing.
const LEADING_COUNT = /^([A-Za-z]+(?:[ -][A-Za-z]+)*) \((\d{1,9})\)(?=\s|$)/;

/**
 * The count an item name starts with ("One (1) Project Leader" ->
 * { text: 'One (1)', count: 1, rest: 'Project Leader' }), or null. The word
 * must be the number in words (any case), so "Laptop (2) units" is not a
 * count. Mirrors LineItemComputation::leadingCount().
 */
export function leadingCount(name) {
  const text = String(name ?? '').trim();
  const match = LEADING_COUNT.exec(text);
  if (!match) return null;
  const count = Number(match[2]);
  if (match[1].toLowerCase() !== numberWords(count)) return null;
  return { text: match[0], count, rest: text.slice(match[0].length).trim() };
}

/**
 * The item name as printed after the computed count: a leading "<Word>
 * (<n>) " that matches the quantity is dropped so Form B never says "One
 * (1) One (1) Project Leader". Stored names are not changed.
 */
export function unitAfterCount(unit, quantity) {
  const text = String(unit ?? '').trim();
  const lead = leadingCount(text);
  return lead && lead.rest !== '' && lead.count === quantity ? lead.rest : text;
}

/** The Add/Edit line item dialog's muted hint when the name starts with a count, else null. */
export function leadingCountHint(name) {
  const lead = leadingCount(name);
  return lead ? `The count is added from Quantity — you can remove '${lead.text}' from the name.` : null;
}

/** "One (1) Project Leader @ ₱8,800.00/mo. x 12 mos.", or null. */
export function describeComputation(row) {
  if (!hasComputation(row)) return null;
  const quantity = Math.trunc(Number(row.quantity));
  const unit = unitAfterCount(row.unit_description, quantity);
  const words = PERIOD_WORDS[row.rate_period] ?? ['', '', ''];
  const word = numberWords(quantity);
  let text = `${word.charAt(0).toUpperCase()}${word.slice(1)} (${quantity})${unit ? ` ${unit}` : ''} @ ₱${money(row.rate)}${words[0]}`;
  if (filled(row.periods)) {
    const periods = Math.trunc(Number(row.periods));
    const unitWord = row.rate_period ? ` ${periods === 1 ? words[1] : words[2]}` : '';
    text += ` x ${periods}${unitWord}`;
  }
  return text;
}
