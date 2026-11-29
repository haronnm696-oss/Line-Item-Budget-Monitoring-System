import { Fragment, useState } from 'react';
import { amountOrDash, formBSummary, groupLabel, toggleGroup } from '../../lib/libChecks';
import { sourceLabels } from '../../lib/fundingSource';
import { peso } from '../money';

/**
 * One small check card: label, value and its state as text plus icon
 * ("✓ Matches" / "✗ Off by ₱X"), never color alone. `tile` comes from
 * libCheckTiles. `children` replaces the value/status (Signed Form B).
 */
export function CheckTile({ tile, label, tone, children }) {
  const state = tone ?? tile?.state;
  return (
    <div className={`lib-check${state ? ` is-${state}` : ''}`}>
      <div className="lib-check-label">{label ?? tile.label}</div>
      {children ?? (
        <>
          <div className="lib-check-value">{tile.value}</div>
          <div className="lib-check-status">{tile.status}</div>
        </>
      )}
    </div>
  );
}

/** The row of check tiles (stacks on mobile). */
export function CheckTiles({ children }) {
  return <div className="lib-checks">{children}</div>;
}

/**
 * Compact Form B for the review modal: PS / MOOE rows, one row per expense
 * group with its item count (collapsed; a button expands its line items),
 * and the grand total. Zero amounts show "—".
 */
export function FormBSummaryTable({ formB }) {
  const summary = formBSummary(formB);
  const labels = sourceLabels(formB?.labels);
  const [open, setOpen] = useState(() => new Set());

  const toggle = (key) => setOpen((current) => toggleGroup(current, key));

  const cells = (totals) => (
    <>
      <td className="num">{amountOrDash(totals.implementing_agency, peso)}</td>
      <td className="num">{amountOrDash(totals.funder, peso)}</td>
      <td className="num">{amountOrDash(totals.total, peso)}</td>
    </>
  );

  return (
    <div className="program-scroll">
      <table className="program-table lib-sum-table">
        <caption className="pa-sr-only">Line-item budget summary by expense group</caption>
        <thead>
          <tr>
            <th scope="col">Summary · {summary.itemCount} line {summary.itemCount === 1 ? 'item' : 'items'}</th>
            <th scope="col" className="num">{labels.implementing_agency}</th>
            <th scope="col" className="num">{labels.funder}</th>
            <th scope="col" className="num">Total</th>
          </tr>
        </thead>
        <tbody>
          {summary.sections.map((section) => (
            <Fragment key={section.key}>
              <tr className="lib-sum-section">
                <th scope="row">{section.type}{section.label ? <span className="lib-sum-muted"> · {section.label}</span> : null}</th>
                {cells(section.totals)}
              </tr>
              {section.groups.map((group) => {
                const expanded = open.has(group.key);
                return (
                  <Fragment key={group.key}>
                    <tr className="lib-sum-group">
                      <th scope="row">
                        <button type="button" className="lib-sum-toggle" aria-expanded={expanded} onClick={() => toggle(group.key)}>
                          <span className="lib-sum-caret" aria-hidden="true">{expanded ? '▾' : '▸'}</span>
                          {groupLabel(group)}
                        </button>
                      </th>
                      {cells(group.totals)}
                    </tr>
                    {expanded && group.items.map((item, index) => (
                      <tr key={item.id ?? index} className="lib-sum-item">
                        <td>
                          <div>{item.name}</div>
                          {item.computation && <div className="fb-computation">{item.computation}</div>}
                        </td>
                        <td className="num">{amountOrDash(item.implementing_agency_amount, peso)}</td>
                        <td className="num">{amountOrDash(item.funder_amount, peso)}</td>
                        <td className="num">{amountOrDash(item.allocated, peso)}</td>
                      </tr>
                    ))}
                  </Fragment>
                );
              })}
            </Fragment>
          ))}
        </tbody>
        {summary.grandTotal && (
          <tfoot>
            <tr className="lib-sum-grand">
              <th scope="row">Grand total</th>
              {cells(summary.grandTotal)}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
