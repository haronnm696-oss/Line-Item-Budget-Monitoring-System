import { compactPeso, formatPct, peso } from '../money';
import { QUARTERLY_COLORS, quarterSeries, quarterSeriesLabel, spentBar } from '../../lib/quarterlyReport';

const BAR_HEIGHT = 14;

/**
 * "Spent and remaining": one horizontal bar each for PS and MOOE, spent up
 * to the end of the quarter (maroon) and what is left (light tan).
 */
export function SpentRemainingChart({ rows, quarterLabel }) {
  return (
    <section className="qr-chart" aria-labelledby="qr-spent-title">
      <h4 className="qr-chart-title" id="qr-spent-title">Spent and remaining</h4>
      <p className="qr-chart-sub">Up to the end of {quarterLabel}</p>
      <div className="qr-bars">
        {rows.map((row) => {
          const bar = spentBar(row);
          const label = `${row.label}: ${peso(bar.spent)} spent of ${peso(bar.allocated)}, ${formatPct(row.used_percent)} spent, `
            + (bar.over ? `${peso(-bar.remaining)} over the allocation.` : `${peso(bar.remaining)} remaining.`);
          return (
            <div className="qr-bar" key={row.key}>
              <div className="qr-bar-top">
                <b>{row.label}</b>
                <span><b>{peso(bar.spent)}</b> of {peso(bar.allocated)}</span>
              </div>
              <svg className="qr-bar-svg" width="100%" height={BAR_HEIGHT} role="img" aria-label={label}>
                <rect x="0" y="0" width="100%" height={BAR_HEIGHT} rx="4" fill={QUARTERLY_COLORS.remaining} />
                {bar.share > 0 && (
                  <rect x="0" y="0" width={`${bar.share}%`} height={BAR_HEIGHT} rx="4" fill={QUARTERLY_COLORS.ps} />
                )}
              </svg>
              <div className="qr-bar-meta">
                <span>{formatPct(row.used_percent)} spent</span>
                <span>{bar.over
                  ? <><span aria-hidden="true">⚠ </span>{peso(-bar.remaining)} over</>
                  : <>{peso(bar.remaining)} remaining</>}
                </span>
              </div>
            </div>
          );
        })}
      </div>
      <ul className="qr-legend" aria-label="Legend">
        <li><span className="qr-swatch" style={{ background: QUARTERLY_COLORS.ps }} aria-hidden="true" />Spent</li>
        <li><span className="qr-swatch" style={{ background: QUARTERLY_COLORS.remaining }} aria-hidden="true" />Remaining</li>
      </ul>
    </section>
  );
}

// The plot keeps a full label-height of empty space above the tallest marker,
// so the top marker's value never crowds the card's top edge.
const MAX_BAR = 150;
const TOP_BAND = 40;
const BASELINE = TOP_BAND + MAX_BAR;
const HEIGHT = BASELINE + 30;
const BAR_WIDTH = 8; // percent of the chart width, per bar
const FADED = 0.3;

/**
 * "Spending per quarter": PS (maroon) and MOOE (gold) spent in each quarter
 * of the year, and the cumulative of the year (a line). Quarters after the
 * selected one are faded; the selected quarter's label is bold. Bars and the
 * line share one peso scale.
 */
export function QuarterTrendChart({ report, quarter }) {
  const series = quarterSeries(report, quarter);
  const { quarters, top } = series;
  const center = (index) => ((index + 0.5) / quarters.length) * 100;
  const y = (amount) => (top > 0 ? BASELINE - (amount / top) * MAX_BAR : BASELINE);
  const height = (amount) => (amount > 0 ? Math.max(3, (amount / top) * MAX_BAR) : 0);
  const selected = quarters.find((q) => q.selected);
  // Keep the selected point's label inside the plot at both ends, away from
  // the top-scale label on the left.
  const selectedAnchor = selected?.quarter === 1 ? 'start' : selected?.quarter === 4 ? 'end' : 'middle';
  const selectedDx = selected?.quarter === 1 ? 7 : selected?.quarter === 4 ? -7 : 0;

  return (
    <section className="qr-chart" aria-labelledby="qr-trend-title">
      <h4 className="qr-chart-title" id="qr-trend-title">Spending per quarter</h4>
      <p className="qr-chart-sub">{report?.year}</p>
      {top <= 0 ? (
        <div className="qr-chart-empty">No spending recorded in {report?.year}.</div>
      ) : (
        <svg className="qr-trend-svg" width="100%" height={HEIGHT} role="img" aria-label={quarterSeriesLabel(series, report?.year, peso)}>
          <line x1="0" x2="100%" y1={BASELINE + 0.5} y2={BASELINE + 0.5} stroke="#EDE4D6" strokeWidth="1" />
          <line x1="0" x2="100%" y1={TOP_BAND + 0.5} y2={TOP_BAND + 0.5} stroke="#F3ECE1" strokeWidth="1" strokeDasharray="3 4" />
          <text className="qr-axis" x="0" y={TOP_BAND - 8}>{compactPeso(top)}</text>
          {quarters.map((q, index) => {
            const c = center(index);
            const opacity = q.later ? FADED : 1;
            return (
              <g key={q.label}>
                <g opacity={opacity}>
                  {q.ps > 0 && (
                    <rect x={`${c - BAR_WIDTH - 0.5}%`} y={BASELINE - height(q.ps)} width={`${BAR_WIDTH}%`} height={height(q.ps)} rx="2" fill={QUARTERLY_COLORS.ps} />
                  )}
                  {q.mooe > 0 && (
                    <rect x={`${c + 0.5}%`} y={BASELINE - height(q.mooe)} width={`${BAR_WIDTH}%`} height={height(q.mooe)} rx="2" fill={QUARTERLY_COLORS.mooe} />
                  )}
                </g>
                <text
                  className={`qr-quarter${q.selected ? ' is-selected' : ''}`}
                  x={`${c}%`}
                  y={BASELINE + 19}
                  textAnchor="middle"
                  opacity={q.later ? 0.55 : 1}
                >
                  {q.label}
                </text>
              </g>
            );
          })}
          {/* The cumulative line: segments between quarter centers (percent x keeps it in step with the bars). */}
          {quarters.slice(1).map((q, i) => (
            <line
              key={`seg-${q.label}`}
              x1={`${center(i)}%`}
              x2={`${center(i + 1)}%`}
              y1={y(quarters[i].cumulative)}
              y2={y(q.cumulative)}
              stroke={QUARTERLY_COLORS.cumulative}
              strokeWidth="2"
              opacity={q.later ? FADED : 1}
            />
          ))}
          {quarters.map((q, index) => (
            <circle
              key={`pt-${q.label}`}
              cx={`${center(index)}%`}
              cy={y(q.cumulative)}
              r={q.selected ? 5 : 3.5}
              fill="#fff"
              stroke={QUARTERLY_COLORS.cumulative}
              strokeWidth="2"
              opacity={q.later ? FADED : 1}
            />
          ))}
          {selected && (
            <text
              className="qr-point-value"
              x={`${center(selected.quarter - 1)}%`}
              dx={selectedDx}
              y={y(selected.cumulative) - 12}
              textAnchor={selectedAnchor}
            >
              {compactPeso(selected.cumulative)}
            </text>
          )}
        </svg>
      )}
      <ul className="qr-legend" aria-label="Legend">
        <li><span className="qr-swatch" style={{ background: QUARTERLY_COLORS.ps }} aria-hidden="true" />PS</li>
        <li><span className="qr-swatch" style={{ background: QUARTERLY_COLORS.mooe }} aria-hidden="true" />MOOE</li>
        <li>
          <span className="qr-swatch qr-swatch-line" style={{ background: QUARTERLY_COLORS.cumulative }} aria-hidden="true">
            <span className="qr-swatch-dot" />
          </span>
          Cumulative
        </li>
      </ul>
      {top > 0 && selected && selected.quarter < 4 && (
        <p className="qr-chart-foot">Quarters after {selected.label} are faded.</p>
      )}
    </section>
  );
}
