import { moneyError, moneyNumber, moneyText, parseMoney } from './moneyInput.js';
import { sourceLabels } from './fundingSource.js';

/**
 * The Add / Edit line item dialog (components/program/ProjectSetup.jsx
 * LineItemDialog), as plain functions: labels, the starting form, the live
 * result and budget summary, early checks and the request body.
 *
 * The funder share is ALWAYS quantity x rate x periods. The server
 * (ProjectSetupService, LineItemComputation::checked) computes it again and
 * enforces every rule here; the request never carries a funder amount.
 * The standard expense groups come from the server (setup.expense_groups,
 * backend App\Support\ExpenseGroups), the one shared list.
 */

/** Same limits as backend LineItemComputation / LibController. */
export const LIMITS = { quantity: 9999, rate: 99999999.99, periods: 120, name: 150, other: 80 };

/** The select value of "Other…" (then a text box holds the group). */
export const OTHER = '__other__';

export const CATEGORY_OPTIONS = [
  { value: 'PS', label: 'Personal Services' },
  { value: 'MOOE', label: 'Maintenance and Other Operating Expenses' },
];

export const COST_TYPE_OPTIONS = [
  { value: 'Direct', label: 'Direct cost' },
  { value: 'Indirect', label: 'Indirect cost (Implementing Agency)' },
];

/** "Paid" options; one time is stored as no rate period (''). */
export const PAID_OPTIONS = [
  { value: '', label: 'One time' },
  { value: 'month', label: 'Monthly' },
  { value: 'quarter', label: 'Quarterly' },
];

const EMPTY_LISTS = { groups: { PS: [], MOOE: [] }, subgroups: {}, other_max: LIMITS.other };

/** setup.expense_groups, or empty lists (only "Other…" is offered then). */
export function groupLists(setup) {
  const lists = setup?.expense_groups;
  return lists && typeof lists === 'object' ? { ...EMPTY_LISTS, ...lists } : EMPTY_LISTS;
}

/** The unit beside the rate. */
export function rateUnit(ratePeriod) {
  if (ratePeriod === 'month') return '₱ per month';
  if (ratePeriod === 'quarter') return '₱ per quarter';
  return '₱ each';
}

/** The periods field for Monthly / Quarterly, or null for One time (counts as 1). */
export function periodsField(ratePeriod) {
  if (ratePeriod === 'month') return { label: 'Number of months', unit: 'months', one: 'month' };
  if (ratePeriod === 'quarter') return { label: 'Number of quarters', unit: 'quarters', one: 'quarter' };
  return null;
}

/**
 * The words of the dialog, from the project's labels (the funder's short
 * name, e.g. "MOST R&D", and the implementing agency's, e.g. "MSU"); never
 * a built-in funder.
 */
export function lineItemLabels(labels) {
  const names = sourceLabels(labels);
  const funder = names.funder;
  const agency = names.implementing_agency;
  return {
    funder,
    agency,
    funderShare: `${funder} share`,
    counterpart: `${agency} counterpart funding`,
    // The dialog's FormField adds " (optional)" after the label.
    counterpartField: `${agency} counterpart funding`,
    // A counterpart-only item (rate ₱0): the funder share is ₱0.00.
    fundedOnly: `Funded by ${agency} only`,
    counterpartHint: `Amount ${agency} itself shoulders for this item, e.g. the leader's regular salary or utilities. Leave blank if none.`,
  };
}

const text = (value) => (value == null ? '' : String(value));
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

/** Options of a select: the standard names, plus a saved name that is not one of them (shown as saved). */
function withSaved(list, saved) {
  const names = [...(list ?? [])];
  const value = text(saved).trim();
  if (value !== '' && !names.some((name) => same(name, value))) names.push(value);
  return names;
}

/** Expense group options for a category (the saved group included). */
export function groupOptions(category, lists, saved = '') {
  return withSaved(lists.groups?.[category], saved);
}

/** Sub-group options for a group (the saved sub-group included). */
export function subgroupOptions(group, lists, saved = '') {
  const key = Object.keys(lists.subgroups ?? {}).find((name) => same(name, text(group)));
  return withSaved(key ? lists.subgroups[key] : [], saved);
}

/** The select value for a saved name: the matching option, '' when blank. */
function choiceFor(value, options) {
  const name = text(value).trim();
  if (name === '') return '';
  return options.find((option) => same(option, name)) ?? name;
}

/** The expense group and sub-group the form stands for (trimmed; '' when none). */
export function chosenGroups(form) {
  const group = form.group_choice === OTHER ? form.group_other.trim() : form.group_choice;
  const subgroup = form.subgroup_choice === OTHER ? form.subgroup_other.trim() : form.subgroup_choice;
  return { group, subgroup };
}

/**
 * The starting form for a line item (null = a new one) and an optional
 * notice. Older line items that do not fit the computation are shown as an
 * equal one, so nothing changes until the user saves:
 *   - no computation: 1 x the saved funder share, one time;
 *   - one time with a count above 1: the count folded into the quantity;
 *   - monthly / quarterly without a count: 1 period (as before).
 */
export function initialLineItemForm(item, lists) {
  const category = item?.type === 'PS' ? 'PS' : 'MOOE';
  const groups = groupOptions(category, lists, item?.group);
  const group = choiceFor(item?.group, groups);
  const subgroups = subgroupOptions(group, lists, item?.subgroup);
  const form = {
    category_type: category,
    cost_type: item?.cost_type === 'Indirect' ? 'Indirect' : 'Direct',
    group_choice: group,
    group_other: '',
    subgroup_choice: choiceFor(item?.subgroup, subgroups),
    subgroup_other: '',
    line_item_name: text(item?.name),
    quantity: item ? text(item.quantity) : '1',
    rate: moneyText(item?.rate),
    rate_period: item?.rate_period === 'month' || item?.rate_period === 'quarter' ? item.rate_period : '',
    periods: text(item?.periods),
    implementing_agency_amount: item && Number(item.implementing_agency_amount) > 0 ? moneyText(item.implementing_agency_amount) : '',
  };
  let notice = null;
  if (item && (item.quantity == null || item.rate == null)) {
    const funder = Number(item.funder_amount) || 0;
    const counterpartOnly = funder <= 0 && Number(item.implementing_agency_amount) > 0;
    form.quantity = '1';
    // Counterpart only: 1 × ₱0.00, the counterpart as saved (same amounts).
    form.rate = funder > 0 ? moneyText(funder) : (counterpartOnly ? '0.00' : '');
    form.rate_period = '';
    form.periods = '';
    if (funder > 0) {
      notice = 'This item was saved without a computation, so it is shown as 1 × its saved amount, one time. Its amounts stay as saved unless you change them.';
    } else if (!counterpartOnly) {
      notice = 'This item was saved with no amounts. Enter a rate or a counterpart funding amount to save them.';
    }
  } else if (item && form.rate_period === '' && Number(item.periods) > 1) {
    const folded = Number(item.quantity) * Number(item.periods);
    notice = `This item was saved as ${item.quantity} × ${item.periods} times. It is shown as a quantity of ${folded}, one time (same amount).`;
    form.quantity = String(folded);
    form.periods = '';
  } else if (form.rate_period === '') {
    form.periods = '';
  } else if (form.periods === '') {
    form.periods = '1';
  }
  return { form, notice };
}

/** The form after choosing a category: a group not offered there is cleared. */
export function withCategory(form, category, lists, savedGroup = '') {
  const options = groupOptions(category, lists, savedGroup);
  const keep = form.group_choice === OTHER || form.group_choice === '' || options.includes(form.group_choice);
  return keep ? { ...form, category_type: category } : { ...form, category_type: category, group_choice: '', subgroup_choice: '', subgroup_other: '' };
}

/** The form after choosing a group: a sub-group not offered there is cleared. */
export function withGroupChoice(form, choice, lists, savedSubgroup = '') {
  const next = { ...form, group_choice: choice };
  const options = subgroupOptions(chosenGroups(next).group, lists, savedSubgroup);
  const keep = form.subgroup_choice === '' || form.subgroup_choice === OTHER || options.includes(form.subgroup_choice);
  return keep ? next : { ...next, subgroup_choice: '', subgroup_other: '' };
}

/** The form after choosing Paid: One time has no periods field (counts as 1). */
export function withRatePeriod(form, ratePeriod) {
  if (ratePeriod === '') return { ...form, rate_period: '', periods: '' };
  return { ...form, rate_period: ratePeriod, periods: form.periods === '' ? '1' : form.periods };
}

const WHOLE = /^\d+$/;
const wholeIn = (value, max) => {
  const raw = text(value).trim();
  if (!WHOLE.test(raw)) return null;
  const number = Number(raw);
  return number >= 1 && number <= max ? number : null;
};
const round2 = (value) => Math.round(value * 100) / 100;
const money = (value) => Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * The amounts the form gives: funder = quantity x rate x periods (null
 * until all three are valid), counterpart (blank = 0) and allocated, and
 * the formula line ("1 × ₱8,800.00 × 12 months").
 */
export function computeLineItem(form) {
  const quantity = wholeIn(form.quantity, LIMITS.quantity);
  const parsed = parseMoney(form.rate);
  // ₱0 is a counterpart-only item (lineItemErrors requires a counterpart then).
  const rate = !parsed.blank && !parsed.error && parsed.value >= 0 && parsed.value <= LIMITS.rate ? parsed.value : null;
  const field = periodsField(form.rate_period);
  const periods = field ? wholeIn(form.periods, LIMITS.periods) : 1;
  const counterpartParsed = parseMoney(form.implementing_agency_amount);
  const counterpart = counterpartParsed.value ?? 0;
  const ready = quantity != null && rate != null && periods != null;
  const funder = ready ? round2(quantity * rate * periods) : null;
  let formula = null;
  if (ready) {
    formula = `${quantity} × ₱${money(rate)}`;
    formula += field ? ` × ${periods} ${periods === 1 ? field.one : field.unit}` : ' (one time)';
  }
  return {
    quantity, rate, periods, funder, counterpart, allocated: round2((funder ?? 0) + counterpart), formula,
    // Rate ₱0 with a counterpart: "Funded by MSU only".
    counterpartOnly: funder === 0 && counterpart > 0,
  };
}

/**
 * The budget after this item. `item` is the line item being edited (its
 * saved amounts are replaced), null when adding.
 */
export function lineItemSummary(computed, setup, item = null) {
  const total = Number(setup?.total_budget) || 0;
  const others = round2((Number(setup?.allocated) || 0) - (item ? Number(item.allocated) || 0 : 0));
  const allocatedAfter = round2(others + computed.allocated);
  const left = round2(total - allocatedAfter);
  const funderOthers = round2((Number(setup?.funding_totals?.funder) || 0) - (item ? Number(item.funder_amount) || 0 : 0));
  const funderAfter = round2(funderOthers + (computed.funder ?? 0));
  const grant = setup?.funder_grant != null && Number(setup.funder_grant) > 0 ? Number(setup.funder_grant) : null;
  return {
    total,
    others,
    allocatedAfter,
    left,
    over: left < -0.001,
    leftBefore: Math.max(0, round2(total - others)),
    percent: total > 0 ? Math.min(100, Math.max(0, (allocatedAfter / total) * 100)) : 0,
    funderAfter,
    grant,
    funderOver: grant != null && funderAfter > grant + 0.001,
  };
}

// Control characters and bidirectional overrides (backend App\Rules\PlainText).
// eslint-disable-next-line no-control-regex
const NOT_PLAIN = /[\u0000-\u001F\u007F-\u009F‪-‮⁦-⁩]/;
const PLAIN_ERROR = 'Use letters, numbers and punctuation only (no line breaks or special characters).';

function textError(value, max, blankError) {
  const trimmed = text(value).trim();
  if (trimmed === '') return blankError;
  if (trimmed.length > max) return `Use ${max} characters or fewer.`;
  if (NOT_PLAIN.test(trimmed)) return PLAIN_ERROR;
  return null;
}

/**
 * Early, clear messages (the server checks the same); {} when the form can
 * be sent. `words` (lineItemLabels) names the counterpart in the message
 * for a row with neither a funder share nor a counterpart.
 */
export function lineItemErrors(form, computed, summary, words = lineItemLabels(null)) {
  const errors = {};
  const set = (key, message) => { if (message) errors[key] = message; };
  if (!CATEGORY_OPTIONS.some((option) => option.value === form.category_type)) set('category_type', 'Choose PS or MOOE.');
  if (!COST_TYPE_OPTIONS.some((option) => option.value === form.cost_type)) set('cost_type', 'Choose the cost type.');
  if (form.group_choice === '') set('expense_group', 'Choose the expense group.');
  else if (form.group_choice === OTHER) set('expense_group', textError(form.group_other, LIMITS.other, 'Type the expense group.'));
  else set('expense_group', textError(form.group_choice, LIMITS.other, 'Choose the expense group.'));
  if (form.subgroup_choice === OTHER) set('expense_subgroup', textError(form.subgroup_other, LIMITS.other, 'Type the sub-group, or choose None.'));
  else if (form.subgroup_choice !== '') set('expense_subgroup', textError(form.subgroup_choice, LIMITS.other, null));
  set('line_item_name', textError(form.line_item_name, LIMITS.name, 'Enter the item.'));
  if (computed.quantity == null) set('quantity', 'Enter a whole number from 1 to 9,999.');
  const rateError = moneyError(form.rate);
  if (rateError) set('rate', rateError);
  else if (moneyNumber(form.rate) > LIMITS.rate) set('rate', 'The rate cannot be more than ₱99,999,999.99.');
  if (periodsField(form.rate_period) && computed.periods == null) set('periods', 'Enter a whole number from 1 to 120.');
  const counterpartError = moneyError(form.implementing_agency_amount, { required: false });
  set('implementing_agency_amount', counterpartError);
  // Rate ₱0 only for a counterpart-only item: never both shares at zero.
  if (!rateError && !counterpartError && computed.rate === 0 && !(computed.counterpart > 0)) {
    set('rate', `Enter a rate or an ${words.counterpart} amount.`);
  }
  if (Object.keys(errors).length === 0) {
    if (!(summary.total > 0)) {
      set('funder_amount', "The project's total budget is not set yet. Ask the Program Leader to set it.");
    } else if (summary.over) {
      set('funder_amount', `Line items would total ₱${money(summary.allocatedAfter)}, more than the total budget of ₱${money(summary.total)}. ₱${money(summary.leftBefore)} is left to allocate.`);
    }
  }
  return errors;
}

/** The request body (never a funder or allocated amount: the server computes them). */
export function lineItemBody(form) {
  const { group, subgroup } = chosenGroups(form);
  const counterpart = parseMoney(form.implementing_agency_amount);
  return {
    category_type: form.category_type,
    cost_type: form.cost_type,
    expense_group: group,
    expense_subgroup: subgroup || null,
    line_item_name: form.line_item_name.trim(),
    quantity: Number(form.quantity),
    rate: moneyNumber(form.rate),
    rate_period: form.rate_period || null,
    periods: periodsField(form.rate_period) ? Number(form.periods) : null,
    implementing_agency_amount: counterpart.value ?? 0,
  };
}

/** The same fields as saved on the line item being edited. */
function savedBody(item) {
  const number = (value) => (value == null || value === '' ? null : Number(value));
  return {
    category_type: item.type,
    cost_type: item.cost_type || 'Direct',
    expense_group: text(item.group).trim(),
    expense_subgroup: text(item.subgroup).trim() || null,
    line_item_name: text(item.name).trim(),
    quantity: number(item.quantity),
    rate: number(item.rate),
    rate_period: item.rate_period || null,
    periods: number(item.periods),
    implementing_agency_amount: number(item.implementing_agency_amount) ?? 0,
  };
}

export const AMOUNT_FIELDS = ['quantity', 'rate', 'rate_period', 'periods', 'implementing_agency_amount'];

// ------------------------------------------------------------- faster entry

/** The CLASSIFICATION section's fields, kept by "Save and add another". */
export const CLASSIFICATION_FIELDS = ['category_type', 'cost_type', 'group_choice', 'group_other', 'subgroup_choice', 'subgroup_other'];

/**
 * The form for the next item after "Save and add another": the
 * classification (PS / MOOE, cost type, expense group and sub-group) is
 * kept; the item, quantity, rate, Paid, periods and counterpart are cleared.
 */
export function formForNextItem(form) {
  return {
    ...Object.fromEntries(CLASSIFICATION_FIELDS.map((key) => [key, form[key]])),
    line_item_name: '',
    quantity: '',
    rate: '',
    rate_period: '',
    periods: '',
    implementing_agency_amount: '',
  };
}

/** True when two forms have the same classification (the "(kept)" mark). */
export function sameClassification(a, b) {
  return Boolean(a && b) && CLASSIFICATION_FIELDS.every((key) => a[key] === b[key]);
}

/** The green line at the top of the dialog after "Save and add another". */
export function savedNextText(name) {
  return `✓ Saved: ${String(name ?? '').trim()} — add the next one`;
}

/**
 * What the dialog does after a save. A failed save keeps every typed value
 * (the same form) and stays open. "Add" closes. "Save and add another"
 * stays open with formForNextItem and the saved line.
 */
export function afterLineItemSave(form, { ok, another = false, name = '' }) {
  if (!ok) return { form, close: false, flash: null };
  if (!another) return { form, close: true, flash: null };
  return { form: formForNextItem(form), close: false, flash: savedNextText(name) };
}

const COPY_SUFFIX = ' (copy)';

/**
 * The Add dialog's starting form for "Duplicate": the item's values with
 * " (copy)" added to its name (kept within the 150-character limit).
 * Nothing is saved until the user confirms Add.
 */
export function duplicateLineItemForm(item, lists) {
  const { form } = initialLineItemForm(item, lists);
  const name = form.line_item_name.trim().slice(0, LIMITS.name - COPY_SUFFIX.length).trimEnd();
  return { form: { ...form, line_item_name: `${name}${COPY_SUFFIX}` }, notice: null };
}

/**
 * The first required field that is empty, in the dialog's order (its
 * input id is `ps-li-<field>`); the item name when all are filled.
 */
export function firstEmptyField(form) {
  const blank = (value) => text(value).trim() === '';
  if (blank(form.group_choice)) return 'expense_group';
  if (form.group_choice === OTHER && blank(form.group_other)) return 'group_other';
  if (form.subgroup_choice === OTHER && blank(form.subgroup_other)) return 'subgroup_other';
  if (blank(form.line_item_name)) return 'line_item_name';
  if (blank(form.quantity)) return 'quantity';
  if (blank(form.rate)) return 'rate';
  if (periodsField(form.rate_period) && blank(form.periods)) return 'periods';
  return 'line_item_name';
}

const SINGLE_LINE_TYPES = ['', 'text', 'number', 'search', 'tel', 'email', 'url', 'radio'];

/**
 * The dialog's keys: Enter in a single-line field = 'save' ("Add" / "Save
 * line item"); Ctrl+Enter (Cmd+Enter on Mac) = 'another' ("Save and add
 * another") when adding, 'save' when editing. Null for anything else
 * (Enter in a select or on a button keeps its own meaning).
 */
export function lineItemKeyAction(event, { adding }) {
  if (event?.key !== 'Enter' || event.isComposing || event.altKey || event.shiftKey) return null;
  if (event.ctrlKey || event.metaKey) return adding ? 'another' : 'save';
  const target = event.target ?? {};
  const tag = String(target.tagName ?? '').toUpperCase();
  const type = String(target.type ?? '').toLowerCase();
  return tag === 'INPUT' && SINGLE_LINE_TYPES.includes(type) ? 'save' : null;
}

/** The muted hint beside the buttons ("Ctrl+Enter = add another", ⌘ on a Mac). */
export function anotherShortcutHint(platform = '') {
  return /mac|iphone|ipad/i.test(String(platform)) ? '⌘+Enter = add another' : 'Ctrl+Enter = add another';
}

/**
 * True when an amount field differs from the form the dialog opened with.
 * An edit that leaves them alone neither checks nor sends them, so an older
 * line item that does not fit the rules (e.g. counterpart only) can still
 * be renamed or regrouped; its amounts stay as saved.
 */
export function amountsEdited(form, startForm) {
  return AMOUNT_FIELDS.some((key) => form[key] !== startForm[key]);
}

/**
 * What an edit sends: the changed fields; when any amount field changed,
 * all of them (the server checks the computation as a whole). With
 * `amountLocked` (verified expenses) the amount fields are never sent.
 */
export function lineItemChanges(body, item, { amountLocked = false } = {}) {
  const before = savedBody(item);
  const changes = Object.fromEntries(Object.entries(body).filter(([key, value]) => value !== before[key]));
  const amountChanged = AMOUNT_FIELDS.some((key) => key in changes);
  for (const key of AMOUNT_FIELDS) {
    if (amountLocked) delete changes[key];
    else if (amountChanged) changes[key] = body[key];
  }
  return changes;
}
