// The one KPI row under the project header on every project page, for every
// role (components/ProjectKpiRow.jsx): Total budget (the maroon card), Total
// spent, Remaining balance, Available from releases, In routing.
//
// Every figure comes from one request, GET /projects/:id/balancing ->
// kpis (ProjectKpiService) and -> releases; nothing is computed here except
// the remaining percent for display. Kept free of JSX so it can be tested.

import { formatPct, peso } from '../components/money.js';
import { RELEASES_TIP, releaseKpi } from './projectHeader.js';

export { RELEASES_TIP };

/** "DOST ₱X + MSU counterpart ₱Y" (names from the server; plain words when missing). */
export function budgetSplit(kpis) {
  const funder = String(kpis?.funder ?? '').trim() || 'Funder';
  const agency = String(kpis?.implementing_agency ?? '').trim() || 'Implementing agency';
  return `${funder} ${peso(kpis?.funder_share)} + ${agency} counterpart ${peso(kpis?.counterpart)}`;
}

/** Remaining as a percent of the budget (display only). */
export function remainingPercent(kpis) {
  const budget = Number(kpis?.total_budget) || 0;
  return budget > 0 ? ((Number(kpis?.remaining) || 0) / budget) * 100 : 0;
}

/**
 * The five cards, in order. `kpis` and `releases` are null until loaded:
 * the values then read "—" and the lines are left out. `amount`: a peso
 * figure; `count`: a whole number. `tip`: the label explains itself.
 */
export function projectKpiCards(kpis, releases) {
  const loaded = Boolean(kpis);
  const utilization = Number(kpis?.utilization_pct) || 0;
  const inRouting = Number(kpis?.in_routing) || 0;
  const release = releaseKpi(releases, kpis?.funder ?? null);

  return [
    {
      key: 'budget',
      featured: true,
      label: 'Total budget',
      amount: loaded ? Number(kpis.total_budget) || 0 : null,
      sub: loaded ? budgetSplit(kpis) : null,
      bar: loaded ? utilization : null,
    },
    {
      key: 'spent',
      label: 'Total spent',
      tip: 'spent',
      amount: loaded ? Number(kpis.total_spent) || 0 : null,
      sub: loaded ? `${formatPct(utilization)} of budget` : null,
      bar: loaded ? utilization : null,
    },
    {
      key: 'remaining',
      label: 'Remaining balance',
      amount: loaded ? Number(kpis.remaining) || 0 : null,
      sub: loaded ? `${formatPct(remainingPercent(kpis))} still available` : null,
    },
    {
      key: 'releases',
      label: release.label,
      tip: 'releases',
      text: release.value,
      sub: releases ? release.sub : null,
    },
    {
      key: 'routing',
      label: 'In routing',
      count: loaded ? routingCount(inRouting, kpis) : null,
      sub: loaded ? routingSub(inRouting, kpis) : null,
    },
  ];
}

/**
 * The In routing value: what moves through the offices plus the older
 * expenses waiting for their check, so "0" never shows while something
 * waits (the line under it splits the two). Both 0: "0".
 */
export function routingCount(inRouting, kpis) {
  return inRouting + (Number(kpis?.awaiting_check) || 0);
}

/**
 * The In routing line. Older expenses waiting for their check are named
 * too ("0 moving through the offices · 2 waiting for the check"), so the
 * card agrees with the Research Assistant's Tracking count.
 */
export function routingSub(inRouting, kpis) {
  const waiting = Number(kpis?.awaiting_check) || 0;
  if (waiting > 0) {
    return `${inRouting.toLocaleString('en-PH')} moving through the offices · ${waiting.toLocaleString('en-PH')} waiting for the check`;
  }
  return inRouting > 0 ? `${peso(kpis.in_routing_amount)} moving through the offices` : 'Nothing moving through the offices';
}
