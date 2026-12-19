import { peso } from '../money';
import { canResubmit, rowHint, stagePill } from '../../lib/assistantStatus';
import { preparedByText } from '../../lib/sharedRecords';
import HintBadge from '../common/HintBadge';

/**
 * A compact list of the project's records: Reference, Description, Amount,
 * Prepared by, Status. One line of description and one line of line item ·
 * payee, cut with "…" (the full text is the cell's title and in the side
 * panel). The status is a badge only; the row's next step or the
 * reviewer's reason is its tooltip, and what each status means is said
 * once above the table (StatusNotes).
 *
 * Clicking the row or its reference opens the record's side panel (onOpen).
 * A returned record its maker may edit shows "Edit and resubmit" (onResubmit).
 * `pillType` = 'purchase_request' uses the purchase request stage names.
 * `showStage` = false hides the status badge (a tab that holds one status says it).
 * `whereOf(item)`: one short line under the badge (Tracking: the office and
 * since when); `hintOf(item)` replaces the tooltip.
 */
export default function SubmissionTable({
  items, onOpen, onResubmit, busyKey = null, showType = false, pillType = null, caption, showStage = true,
  whereOf = null, hintOf = rowHint,
}) {
  return (
    <div className="ra-table-wrap">
      <table className="program-table ld-table ra-table is-compact">
        {caption && <caption className="pa-sr-only">{caption}</caption>}
        <thead>
          <tr>
            <th scope="col">Reference</th>
            <th scope="col">Description</th>
            <th scope="col" className="num">Amount</th>
            <th scope="col">Prepared by</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const pill = stagePill(item.workflow_status, pillType ?? (['purchase_request', 'expense'].includes(item.type) ? item.type : null), item.fulfilment);
            const where = whereOf ? whereOf(item) : null;
            return (
              <tr
                key={item.key}
                className="ra-row"
                // The whole row opens the record; buttons inside keep their own action.
                onClick={(event) => { if (!event.target.closest('button, a')) onOpen(item); }}
              >
                <td data-label="Reference" className="ra-ref">
                  {/* A reference wider than 220px ends in "…"; the full one is its title. */}
                  <button type="button" className="ld-link" title={item.reference} onClick={() => onOpen(item)}>{item.reference}</button>
                  {showType && <div className="ra-type" title={item.type_label}>{item.type_label}</div>}
                </td>
                <td data-label="Description" className="ra-desc-cell">
                  <div className="ra-desc" title={item.title}>{item.title}</div>
                  {item.details && <div className="ra-details" title={item.details}>{item.details}</div>}
                </td>
                <td data-label="Amount" className="num ld-amount">{item.amount != null ? peso(item.amount) : ''}</td>
                <td data-label="Prepared by"><div className="ra-by" title={preparedByText(item)}>{preparedByText(item)}</div></td>
                <td data-label="Status" className="ra-status">
                  {showStage && <HintBadge label={pill.label} tone={pill.tone} icon={pill.icon} hint={hintOf(item)} />}
                  {where && <div className="ra-where" title={where}>{where}</div>}
                  {onResubmit && canResubmit(item) && (
                    <div className="fin-row-actions ra-row-resubmit">
                      <button type="button" className="program-btn sm primary" disabled={busyKey === item.key} onClick={() => onResubmit(item)}>
                        {busyKey === item.key ? 'Opening…' : 'Edit and resubmit'}
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
