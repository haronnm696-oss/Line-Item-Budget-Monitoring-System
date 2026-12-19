// Loading placeholders shaped like the content they stand in for, built from
// the real card, KPI and table classes so they take the same size: nothing
// moves when the data arrives. Each block is one status for screen readers
// (its label, e.g. "Loading transactions…"); the grey shapes are hidden.

const WIDTHS = ['72%', '48%', '86%', '60%', '38%', '66%'];

/** One grey shape. */
export function Skeleton({ width = '100%', height = 16, radius, block = false, className = '' }) {
  return (
    <span
      className={`skel${block ? ' skel-block' : ''}${className ? ` ${className}` : ''}`}
      style={{ width, height, borderRadius: radius }}
      aria-hidden="true"
    />
  );
}

function Status({ label, className = '', children }) {
  return (
    <div className={`skel-group${className ? ` ${className}` : ''}`} role="status" aria-busy="true">
      <span className="pa-sr-only">{label}</span>
      <div aria-hidden="true">{children}</div>
    </div>
  );
}

function CardHead({ action = false }) {
  return (
    <div className="program-card-head">
      <div className="skel-lines">
        <Skeleton width={180} height={20} />
        <Skeleton width={120} height={14} />
      </div>
      {action && <Skeleton width={112} height={44} radius={10} />}
    </div>
  );
}

/** KPI cards (the project KPI row: same grid and card size). */
export function SkeletonKpis({ count = 4, label = 'Loading…' }) {
  return (
    <Status label={label}>
      <div className="pl-kpi-grid">
        {Array.from({ length: count }, (_, index) => (
          <div className="program-card pl-kpi" key={index}>
            <div className="pl-kpi-head">
              <Skeleton width={30} height={30} radius={9} />
              <Skeleton width="55%" height={14} />
            </div>
            <Skeleton width="78%" height={34} />
            <Skeleton width="62%" height={13} />
          </div>
        ))}
      </div>
    </Status>
  );
}

/** A table in a card (title, column heads, rows). */
export function SkeletonTable({ rows = 5, columns = 4, label = 'Loading…', action = false }) {
  return (
    <Status label={label}>
      <section className="program-card">
        <CardHead action={action} />
        <div className="program-scroll">
          <table className="program-table skel-table">
            <thead>
              <tr>
                {Array.from({ length: columns }, (_, column) => (
                  <th key={column} scope="col"><Skeleton width={column === 0 ? 70 : 90} height={12} /></th>
                ))}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: rows }, (_, row) => (
                <tr key={row}>
                  {Array.from({ length: columns }, (_, column) => (
                    <td key={column}><Skeleton width={WIDTHS[(row + column) % WIDTHS.length]} height={16} /></td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </Status>
  );
}

/** List rows inside a card or panel that is already on screen (no card of its own). */
export function SkeletonRows({ rows = 4, label = 'Loading…' }) {
  return (
    <Status label={label} className="skel-rows">
      {Array.from({ length: rows }, (_, row) => (
        <div className="skel-row" key={row}>
          <Skeleton width={WIDTHS[row % WIDTHS.length]} height={16} />
          <Skeleton width={90} height={16} />
        </div>
      ))}
    </Status>
  );
}

/** Cards side by side (an Overview's rows of cards). */
export function SkeletonCards({ count = 2, lines = 4, label = 'Loading…' }) {
  return (
    <Status label={label} className="skel-cards">
      {Array.from({ length: Math.ceil(count / 2) }, (_, row) => (
        <div className="pl-row pl-row-main" key={row}>
          {Array.from({ length: Math.min(2, count - row * 2) }, (_, index) => (
            <section className="program-card skel-card" key={index}>
              <CardHead />
              <div className="skel-lines">
                {Array.from({ length: lines }, (_, line) => (
                  <Skeleton key={line} width={WIDTHS[(line + index) % WIDTHS.length]} height={16} />
                ))}
              </div>
            </section>
          ))}
        </div>
      ))}
    </Status>
  );
}

/** A whole page: title, KPI row and a table (a page whose code is still loading). */
export function SkeletonPage({ label = 'Loading the page…' }) {
  return (
    <Status label={label} className="skel-page">
      <div className="skel-lines skel-page-head">
        <Skeleton width={140} height={14} />
        <Skeleton width="42%" height={30} />
        <Skeleton width="28%" height={14} />
      </div>
      <div className="pl-kpi-grid">
        {[0, 1, 2, 3].map((index) => (
          <div className="program-card pl-kpi" key={index}>
            <Skeleton width="55%" height={14} />
            <Skeleton width="78%" height={34} />
          </div>
        ))}
      </div>
      <section className="program-card">
        <CardHead />
        <div className="skel-lines">
          {WIDTHS.map((width) => <Skeleton key={width} width={width} height={16} />)}
        </div>
      </section>
    </Status>
  );
}

/** The skeleton LoadState shows for `kind` ('table' | 'cards' | 'kpis' | 'page'). */
export function SkeletonFor({ kind = 'table', label }) {
  if (kind === 'cards') return <SkeletonCards label={label} />;
  if (kind === 'kpis') return <SkeletonKpis label={label} />;
  if (kind === 'page') return <SkeletonPage label={label} />;
  return <SkeletonTable label={label} />;
}

export default Skeleton;
