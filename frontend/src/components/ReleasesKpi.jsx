import KpiCard, { KPI_ICONS } from './program/KpiCard';
import Tip from './Tip';
import { RELEASES_TIP, releaseKpi } from '../lib/projectHeader';

/**
 * The funder's releases as one KPI card on the Overviews and the Program
 * Leader's project page, beside Total budget / Spent / Remaining:
 * "Available from releases" with "Released by <funder>: ₱…" under it. Its
 * label explains that these count only what was released, not the whole
 * budget (the project header leaves its summary bar out on these pages, so
 * no number is shown twice). `releases`: useReleases().releases (null until
 * loaded: "—").
 */
export default function ReleasesKpi({ releases, funder = null }) {
  const kpi = releaseKpi(releases, funder);
  return (
    <KpiCard
      icon={KPI_ICONS.released}
      label={<Tip text={RELEASES_TIP}>{kpi.label}</Tip>}
      value={kpi.value}
      sub={kpi.sub}
    />
  );
}
