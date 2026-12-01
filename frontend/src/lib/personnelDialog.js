import { moneyText, parseMoney } from './moneyInput.js';
import { personnelForm } from './personnel.js';

/*
 * Display helpers for the Add / Edit personnel dialog (PersonnelSection.jsx).
 * UI only: they never change what is validated (lib/personnel.js) or sent.
 * Every prefill is a suggestion the user can still change.
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The form a dialog starts with. Adding: Effective from / to start as the
 * project's start and end dates (when known). Editing: the record's values.
 */
export function startPersonnelForm(record, period) {
  const form = personnelForm(record);
  if (record) return form;
  return { ...form, effective_from: period?.start ?? '', effective_to: period?.end ?? '' };
}

/**
 * PS line items of form_b (GET programProject / lib), by id:
 * { name, rate, rate_period, allocated, funder } (funder = the funder share,
 * which payroll is charged to). Empty when form_b is not given.
 */
export function psLineItemDetails(formB) {
  const found = {};
  const take = (items) => {
    for (const item of items ?? []) {
      found[String(item.id)] = {
        name: item.name,
        rate: item.rate ?? null,
        rate_period: item.rate_period ?? null,
        allocated: item.allocated ?? null,
        funder: item.funder_amount ?? null,
      };
    }
  };
  for (const section of formB?.sections ?? []) {
    if (section.type !== 'PS') continue;
    for (const cost of section.cost_types ?? []) {
      for (const group of cost.groups ?? []) {
        take(group.items);
        for (const sub of group.subgroups ?? []) take(sub.items);
      }
    }
  }
  return found;
}

/** The line item's monthly rate (paid "Monthly" with a rate above zero), or null. */
export function monthlyRate(detail) {
  const rate = Number(detail?.rate);
  return detail?.rate_period === 'month' && detail?.rate !== null && rate > 0 ? rate : null;
}

/**
 * Choosing a PS line item. choice = { id, name, monthlyRate }.
 * Position takes the line item's name, and Monthly honorarium its monthly
 * rate, when the field is empty or still holds the previous prefill (a value
 * the user typed is never overwritten). `prefill` remembers what was filled
 * in: { position, monthly_honorarium }. Returns { form, prefill, touched }
 * (touched = the fields that changed).
 */
export function withLineItem(form, prefill, choice) {
  const next = { ...form, lib_category_id: String(choice?.id ?? '') };
  const used = { ...prefill };
  const touched = ['lib_category_id'];
  const free = (key) => String(form[key] ?? '').trim() === '' || form[key] === prefill?.[key];

  if (choice?.name && free('position')) {
    next.position = choice.name;
    used.position = choice.name;
    touched.push('position');
  }
  const rateText = choice?.monthlyRate != null ? moneyText(choice.monthlyRate) : '';
  if (rateText && free('monthly_honorarium')) {
    next.monthly_honorarium = rateText;
    used.monthly_honorarium = rateText;
    touched.push('monthly_honorarium');
  }
  return { form: next, prefill: used, touched };
}

/**
 * Whole months in an effective period, both dates included:
 * Jan 1 – Dec 31 = 12; Jan 15 – Feb 14 = 1; Jan 1 – Jan 20 = 0.
 * 0 when a date is missing or the period runs backwards.
 */
export function wholeMonths(from, to) {
  if (!DATE.test(String(from ?? '')) || !DATE.test(String(to ?? '')) || to < from) return 0;
  const [y1, m1, d1] = from.split('-').map(Number);
  const [y2, m2, d2] = to.split('-').map(Number);
  const after = new Date(Date.UTC(y2, m2 - 1, d2 + 1)); // the day after the end
  let months = (after.getUTCFullYear() - y1) * 12 + (after.getUTCMonth() + 1 - m1);
  if (after.getUTCDate() < d1) months -= 1;
  return Math.max(0, months);
}

const round2 = (value) => Math.round(value * 100) / 100;

/**
 * What the other personnel records on a line item already take: each one's
 * monthly honorarium × whole months in its period. `exceptId` = the record
 * being edited (left out). Records without a line item never count.
 */
export function otherPersonnelTotal(records, lineItemId, exceptId = null) {
  if (lineItemId === null || lineItemId === undefined || String(lineItemId) === '') return 0;
  let sum = 0;
  for (const record of records ?? []) {
    if (exceptId !== null && String(record.id) === String(exceptId)) continue;
    if (record.lib_category_id === null || record.lib_category_id === undefined || String(record.lib_category_id) !== String(lineItemId)) continue;
    const rate = Number(record.monthly_honorarium);
    if (!(rate > 0)) continue;
    sum += rate * wholeMonths(record.effective_from, record.effective_to);
  }
  return round2(sum);
}

/**
 * The read-only box under Pay: honorarium × whole months = total, against
 * the line item's FUNDER share (payroll is charged to it). null unless the
 * honorarium is a valid amount above zero and the period has at least one
 * whole month. `line` = { name, funder, funderLabel, taken } (taken = what
 * other personnel on the line already take; funder null/absent = not known:
 * no "of …" or "left" part, never over).
 * Display only: the server's rules are unchanged.
 */
export function honorariumPreview(honorarium, from, to, line) {
  const parsed = parseMoney(honorarium);
  if (parsed.blank || parsed.error || !(parsed.value > 0)) return null;
  const months = wholeMonths(from, to);
  if (months < 1) return null;
  const total = round2(parsed.value * months);
  const raw = line?.funder;
  const known = raw !== null && raw !== undefined && raw !== '' && Number.isFinite(Number(raw));
  const funder = known ? Number(raw) : null;
  const left = known ? round2(funder - (Number(line?.taken) || 0)) : null;
  return {
    rate: parsed.value,
    months,
    total,
    funder,
    funderLabel: line?.funderLabel || 'Funder',
    left,
    name: line?.name ?? null,
    over: left !== null && total > left + 0.001,
  };
}
