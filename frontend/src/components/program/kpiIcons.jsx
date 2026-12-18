/** A percent held to 0–100 for a progress bar's width. */
export function clampPct(value) {
  return Math.max(0, Math.min(100, Number(value) || 0));
}

const stroke = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.7,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
};

const clock = (
  <svg viewBox="0 0 24 24" {...stroke} aria-hidden="true">
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5V12l3 2" />
  </svg>
);

/** The KpiCard icons (decorative: the label says what the card is). */
export const KPI_ICONS = {
  budget: (
    <svg viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <rect x="3" y="6" width="18" height="12" rx="2.5" />
      <circle cx="12" cy="12" r="2.4" />
      <path d="M6.5 12h.01M17.5 12h.01" />
    </svg>
  ),
  spent: (
    <svg viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" />
      <path d="M9 15l6-6M10 9h5v5" />
    </svg>
  ),
  remaining: (
    <svg viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M4 7.5h13.5a2.5 2.5 0 0 1 2.5 2.5v7a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17V7.5Z" />
      <path d="M4 7.5 15 4.5v3M16 13.5h.01" />
    </svg>
  ),
  // Funds received from the funder (an arrow into a tray).
  released: (
    <svg viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M12 4v10M8 10l4 4 4-4" />
      <path d="M4 14v3.5A2.5 2.5 0 0 0 6.5 20h11a2.5 2.5 0 0 0 2.5-2.5V14" />
    </svg>
  ),
  approvals: clock,
  time: clock,
  waiting: clock,
  review: (
    <svg viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <rect x="5" y="4.5" width="14" height="16" rx="2.5" />
      <path d="M9 4.5h6v2.5H9zM9 13l2 2 4-4" />
    </svg>
  ),
  verified: (
    <svg viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" />
      <path d="M8.5 12.2l2.4 2.4 4.6-4.8" />
    </svg>
  ),
  receipt: (
    <svg viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M6 3.5h12v17l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4-2 1.4v-17Z" />
      <path d="M9 8.5h6M9 12h6M9 15.5h3.5" />
    </svg>
  ),
  returned: (
    <svg viewBox="0 0 24 24" {...stroke} aria-hidden="true">
      <path d="M9 14 4.5 9.5 9 5" />
      <path d="M4.5 9.5H14a5.5 5.5 0 0 1 0 11h-3" />
    </svg>
  ),
};
