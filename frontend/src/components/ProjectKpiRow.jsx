import KpiCard, { KPI_ICONS } from './program/KpiCard';
import Tip, { SPENT_RULE } from './Tip';
import { peso } from './money';
import { RELEASES_TIP, projectKpiCards } from '../lib/projectKpiRow';

const ICONS = {
  budget: KPI_ICONS.budget,
  spent: KPI_ICONS.spent,
  remaining: KPI_ICONS.remaining,
  releases: KPI_ICONS.released,
  routing: KPI_ICONS.time,
};

const TIPS = { spent: SPENT_RULE, releases: RELEASES_TIP };

/**
 * The one KPI row under the project header on every project page, for every
 * role (ProjectHeader renders it): Total budget (the maroon card), Total
 * spent, Remaining balance, Available from releases, In routing. Data: GET
 * /projects/:id/balancing -> kpis and releases (useReleases); texts:
 * lib/projectKpiRow.js. Figures are the exact server values, never a
 * counting animation.
 *
 * `links`: optional { budget, spent, remaining, routing } pages the cards
 * open (the Overviews). `more`: one more card in the same grid (the Program
 * Leader's Time elapsed: 6 cards, 3 + 3, or 6 in a row at ≥1440px).
 * `extra`: the Overview's own cards (KpiCard), a second row of compact
 * cards (icon, label and value on one line).
 */
export default function ProjectKpiRow({ kpis, releases, links = null, more = null, extra = null }) {
  const cards = projectKpiCards(kpis, releases);
  return (
    <div className="project-kpis">
      <div className={`pl-kpi-grid project-kpi-row${more ? ' has-more' : ''}`} role="group" aria-label="Project budget at a glance">
        {cards.map((card) => {
          const to = links?.[card.key] ?? null;
          const label = card.tip ? <Tip text={TIPS[card.tip]}>{card.label}</Tip> : card.label;
          const value = card.text
            ?? (card.amount != null ? peso(card.amount) : card.count != null ? Number(card.count).toLocaleString('en-PH') : '—');
          return (
            <KpiCard
              key={card.key}
              className={`kpi-${card.key}`}
              featured={card.featured}
              icon={ICONS[card.key]}
              label={label}
              value={value}
              sub={card.sub}
              bar={card.bar}
              to={to}
              // A Tip is a button: only the figure is the link then.
              split={Boolean(to && card.tip)}
            />
          );
        })}
        {more}
      </div>
      {extra && <div className="pl-kpi-grid project-kpi-extra">{extra}</div>}
    </div>
  );
}
