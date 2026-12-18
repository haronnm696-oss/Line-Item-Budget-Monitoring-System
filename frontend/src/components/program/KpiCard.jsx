import { Link } from 'react-router-dom';
import { clampPct } from './kpiIcons';

// The icons and clampPct live in kpiIcons.jsx so this file only defines a
// component (fast refresh); the icons are re-exported for the pages' imports.
export { KPI_ICONS } from './kpiIcons';

/**
 * The one KPI card used on every Overview and on the Program Leader's
 * project page: icon + label, value, muted line, optional progress bar.
 *
 * - `featured`: the maroon card (its bar is gold).
 * - `value`: what to show, already formatted (AnimatedNumber or text).
 * - `bar`: a percent (0–100) for the thin progress bar; omitted = no bar.
 * - `to`: the whole card opens that page. With `split`, only the value
 *   and the line under it are the link (for a label holding a Tip button,
 *   since a link cannot hold a button).
 * - `alert`: the value and its line in the risk color.
 * - `className`: an extra class (the KPI row marks each card, e.g. kpi-budget).
 */
export default function KpiCard({
  label, icon = null, value, sub = null, bar = null, barLabel,
  featured = false, alert = false, to = null, split = false, className: extraClass = '',
}) {
  const className = `program-card pl-kpi${to ? ' ra-kpi' : ''}${split ? ' ra-kpi-split' : ''}${featured ? ' pl-kpi-hero' : ''}${alert ? ' ra-kpi-alert' : ''}${extraClass ? ` ${extraClass}` : ''}`;
  const head = (
    <div className="pl-kpi-head">
      {icon && <span className="pl-kpi-ic">{icon}</span>}
      <span className="pl-kpi-label">{label}</span>
    </div>
  );
  const figure = (
    <>
      <div className="pl-kpi-value">{value}</div>
      {sub != null && sub !== '' && <div className="pl-kpi-sub">{sub}</div>}
    </>
  );
  const track = bar == null ? null : (
    <div
      className={`pl-track${featured ? ' pl-track-gold' : ''}`}
      {...(barLabel ? {
        role: 'progressbar',
        'aria-label': barLabel,
        'aria-valuemin': 0,
        'aria-valuemax': 100,
        'aria-valuenow': Math.round(clampPct(bar)),
      } : {})}
    >
      <span style={{ width: `${clampPct(bar)}%` }} />
    </div>
  );

  if (to && split) {
    return (
      <div className={className}>
        {head}
        <Link to={to} className="ra-kpi-link">{figure}</Link>
        {track}
      </div>
    );
  }
  if (to) {
    return <Link to={to} className={className}>{head}{figure}{track}</Link>;
  }
  return <section className={className}>{head}{figure}{track}</section>;
}
