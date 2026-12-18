import { formatDate, formatDateTime } from '../../lib/datetime';
import { timelineRows } from '../../lib/routing';

/**
 * Where a purchase request or payroll batch is in document routing: each
 * office in order with the date it received the document, the office that
 * has it now, the next one, and the check. Status is text plus an icon.
 * Earlier rounds (sent back to draft) are listed under "Earlier routing".
 * Read-only: the buttons live in the record panel (AssistantRecordPanel).
 */
export default function RoutingTimeline({ routing, heading = 'Routing' }) {
  const rows = timelineRows(routing);
  if (rows.length === 0) return null;
  const history = Array.isArray(routing.history) ? routing.history : [];

  return (
    <section className="rt" aria-label={heading}>
      <h3 className="ld-panel-sub">{heading}{routing.round > 1 ? ` (round ${routing.round})` : ''}</h3>
      <ol className="rt-list">
        {rows.map((row) => (
          <li key={row.key} className={`rt-step is-${row.state}`} aria-current={row.state === 'current' ? 'step' : undefined}>
            <span className="rt-icon" aria-hidden="true">{row.icon}</span>
            <div className="rt-body">
              <div className="rt-top">
                <b>{row.label}</b>
                <span className="rt-state">{row.stateLabel}</span>
              </div>
              {(row.date || row.recordedBy) && (
                <div className="rt-meta">
                  {row.date && <span>{row.key === 'CHECK' ? 'Issued' : 'Received'} {formatDate(row.date)}</span>}
                  {row.recordedBy && <span>Recorded by {row.recordedBy}{row.recordedAt ? ` on ${formatDateTime(row.recordedAt)}` : ''}</span>}
                </div>
              )}
              {row.remarks && <p className="rt-remarks">“{row.remarks}”</p>}
            </div>
          </li>
        ))}
      </ol>

      {routing.workflow_status === 'cancelled' && routing.cancel_reason && (
        <p className="rt-note"><span aria-hidden="true">⊘</span> Cancelled: “{routing.cancel_reason}”</p>
      )}

      {history.length > 0 && (
        <details className="rt-history">
          <summary>Earlier routing ({history.length} {history.length === 1 ? 'step' : 'steps'})</summary>
          <ul>
            {history.map((step) => (
              <li key={step.id}>
                Round {step.round}: {step.office_label ?? step.office}, received {formatDate(step.received_at)}
                {step.remarks ? ` · “${step.remarks}”` : ''}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
