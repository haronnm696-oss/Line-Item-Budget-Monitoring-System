// Project Leader Overview wording that depends on the project's setup.

// The Project Leader prepares the LIB (Form B) and submits it for approval.
export const NO_LINE_ITEMS_TEXT = 'The line-item budget has no line items yet. Prepare the LIB on the Line-item budget page.';

const BURN_PILL = {
  ok: ['healthy', '✓'],
  warn: ['watch', '⚠'],
  over: ['risk', '✕'],
  neutral: ['neutral', '•'],
};

/** Same as ProgramPill's "Awaiting release". */
const AWAITING_RELEASE_PILL = ['neutral', '◷'];

/**
 * The "Spending against time" alert. With no line items there is no budget
 * to spend against, so it gives no verdict (no Under-spending / At risk):
 * { setUp: false, message }. Otherwise the burn rate with its pill:
 * { setUp: true, label, tone, icon, spentPct, elapsedPct, message }.
 * `line_item_count` missing (older payload) counts as set up.
 */
export function spendingAlert(alerts) {
  if (Number(alerts?.line_item_count) === 0) {
    return { setUp: false, message: NO_LINE_ITEMS_TEXT };
  }
  const burn = alerts?.burn_rate ?? {};
  // Nothing released yet: the same neutral pill as the Program Leader's health.
  const [tone, icon] = burn.status === 'awaiting_release'
    ? AWAITING_RELEASE_PILL
    : (BURN_PILL[burn.tone] ?? BURN_PILL.neutral);
  return {
    setUp: true,
    label: burn.status_label,
    tone,
    icon,
    spentPct: Number(burn.spent_pct) || 0,
    elapsedPct: Number(burn.elapsed_pct) || 0,
    message: burn.message,
  };
}
