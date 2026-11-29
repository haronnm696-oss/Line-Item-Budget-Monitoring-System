import { Fragment } from 'react';
import { amountOrDash, formBFull, formBSummary, groupLabel, itemComputationText } from '../../lib/libChecks';
import { sourceLabels } from '../../lib/fundingSource';
import { peso } from '../money';

/**
 * One small check card: label, value and its state as text plus icon
 * ("✓ Matches" / "✗ Off by ₱X"), never color alone. `tile` comes from
 * libCheckTiles. `compact` (the review modal): one row, label and amount
 * on the left, the state on the right.
 */
export function CheckTile({ tile, compact = false }) {
  if (compact) {
    return (
      <div className={`lib-check is-compact is-${tile.state}`}>
        <div className="lib-check-main">
          <div className="lib-check-label">{tile.label}</div>
          <div className="lib-check-value">{tile.value}</div>
        </div>
        <div className="lib-check-status">{tile.status}</div>
      </div>
    );
  }
  return (
    <div className={`lib-check is-${tile.state}`}>
      <div className="lib-check-label">{tile.label}</div>
      <div className="lib-check-value">{tile.value}</div>
      <div className="lib-check-status">{tile.status}</div>
    </div>
  );
}

/** The row of check tiles (stacks on mobile). */
export function CheckTiles({ compact = false, children }) {
  return <div className={`lib-checks${compact ? ' is-compact' : ''}`}>{children}</div>;
}

/** Counterpart / funder / total cells; zero amounts show "—". */
function AmountCells({ totals }) {
  return (
    <>
      <td className="num">{amountOrDash(totals.implementing_agency, peso)}</td>
      <td className="num">{amountOrDash(totals.funder, peso)}</td>
      <td className="num">{amountOrDash(totals.total, peso)}</td>
    </>
  );
}

/** The column headers (sticky inside the review modal's scroll area). */
function AmountHead({ first, labels }) {
  return (
    <thead>
      <tr>
        <th scope="col">{first}</th>
        <th scope="col" className="num">{labels.implementing_agency}</th>
        <th scope="col" className="num">{labels.funder}</th>
        <th scope="col" className="num">Total</th>
      </tr>
    </thead>
  );
}

function GrandTotal({ totals }) {
  if (!totals) return null;
  return (
    <tfoot>
      <tr className="lib-sum-grand">
        <th scope="row">Grand total</th>
        <AmountCells totals={totals} />
      </tr>
    </tfoot>
  );
}

/**
 * Summary tab of the review modal: PS / MOOE rows, one row per expense
 * group with its item count, and the grand total. The items themselves are
 * on the Full Form B tab. The caller provides the scroll container.
 */
export function FormBSummaryTable({ formB }) {
  const summary = formBSummary(formB);
  const labels = sourceLabels(formB?.labels);
  return (
    <table className="program-table lib-sum-table">
      <caption className="pa-sr-only">Line-item budget summary by expense group</caption>
      <AmountHead first={`Summary · ${summary.itemCount} line ${summary.itemCount === 1 ? 'item' : 'items'}`} labels={labels} />
      <tbody>
        {summary.sections.map((section) => (
          <Fragment key={section.key}>
            <tr className="lib-sum-section">
              <th scope="row">{section.type}{section.label ? <span className="lib-sum-muted"> · {section.label}</span> : null}</th>
              <AmountCells totals={section.totals} />
            </tr>
            {section.groups.map((group) => (
              <tr key={group.key} className="lib-sum-group">
                <th scope="row">{groupLabel(group)}</th>
                <AmountCells totals={group.totals} />
              </tr>
            ))}
          </Fragment>
        ))}
      </tbody>
      <GrandTotal totals={summary.grandTotal} />
    </table>
  );
}

/**
 * Full Form B tab of the review modal: every line item, grouped as
 * category · cost type → expense group → items. Each item shows its
 * computation ("1 × ₱10,000.00 × 10 months") under its name. Read-only.
 */
export function FormBFullTable({ formB }) {
  const full = formBFull(formB);
  const labels = sourceLabels(formB?.labels);
  return (
    <table className="program-table lib-sum-table lib-full-table">
      <caption className="pa-sr-only">Full line-item budget (Form B), every line item</caption>
      <AmountHead first={`Particulars · ${full.itemCount} line ${full.itemCount === 1 ? 'item' : 'items'}`} labels={labels} />
      <tbody>
        {full.blocks.map((block) => (
          <Fragment key={block.key}>
            <tr className="lib-sum-section">
              <th scope="row">{block.label}</th>
              <AmountCells totals={block.totals} />
            </tr>
            {block.groups.map((group) => (
              <Fragment key={group.key}>
                <tr className="lib-sum-group">
                  <th scope="row">{group.name}</th>
                  <AmountCells totals={group.totals} />
                </tr>
                {group.items.map((item, index) => {
                  const computation = itemComputationText(item, peso);
                  return (
                    <tr key={item.id ?? index} className="lib-sum-item">
                      <th scope="row">
                        <div className="lib-item-name">{item.name}</div>
                        {computation && <div className="lib-item-computation">{computation}</div>}
                      </th>
                      <td className="num">{amountOrDash(item.implementing_agency_amount, peso)}</td>
                      <td className="num">{amountOrDash(item.funder_amount, peso)}</td>
                      <td className="num">{amountOrDash(item.allocated, peso)}</td>
                    </tr>
                  );
                })}
              </Fragment>
            ))}
          </Fragment>
        ))}
      </tbody>
      <GrandTotal totals={full.grandTotal} />
    </table>
  );
}
