import { useState } from 'react';
import { ENDPOINTS } from '../../api/endpoints';
import { useAuth } from '../../context/AuthContext';
import { useApiData } from '../../lib/useApiData';
import { formatDate } from '../../lib/datetime';
import { checkRecord, disbursementSources, othersCheckText, waitingText } from '../../lib/sharedRecords';
import { routingKind } from '../../lib/disbursements';
import { Dialog } from '../program/ProjectSetup';
import LoadState from '../LoadState';
import IssueCheckDialog from '../assistant/IssueCheckDialog';
import { peso } from '../money';

/**
 * "Add disbursement" (Research Assistant, List of disbursements). A
 * disbursement is always the check of a purchase request or payroll whose
 * routing reached the Cashier, entered by the Research Assistant who made
 * it (like its routing steps; the server refuses anyone else): pick one of
 * your own, then enter the check number and date issued with the usual
 * check dialog (IssueCheckDialog, the same rules and server checks as
 * "Enter check"). Your own still on their way show where they are; another
 * Research Assistant's are listed with who prepared them, not selectable.
 * The Project Leader sees the new row on their List of disbursements at once.
 */
export default function AddDisbursementDialog({ projectId, onClose, onDone }) {
  const { user } = useAuth();
  const state = useApiData(ENDPOINTS.projectRouting(projectId));
  const [choice, setChoice] = useState('');
  const [record, setRecord] = useState(null);
  const { ready, waiting, others } = disbursementSources(state.data?.routing, user?.id);
  const picked = ready.find((row) => `${row.kind}-${row.id}` === choice) ?? null;

  if (record) {
    return <IssueCheckDialog record={record} onClose={() => setRecord(null)} onDone={onDone} />;
  }

  return (
    <Dialog title="Add disbursement" subtitle="The check of your own purchase request or payroll whose routing reached the Cashier" labelId="disb-add-title" busy={false} onClose={onClose}>
      <LoadState state={state} loadingText="Loading what is in routing…">
        {ready.length === 0 ? (
          <div className="program-banner info" role="status">
            <b><span aria-hidden="true">ⓘ</span> None of your purchase requests or payroll has reached the Cashier yet.</b> A disbursement comes only from a purchase request or payroll whose routing is done, and only the one who prepared it enters its check.
          </div>
        ) : (
          <fieldset className="disb-add-list">
            <legend className="program-label">Your purchase request or payroll at the Cashier</legend>
            {ready.map((row) => {
              const value = `${row.kind}-${row.id}`;
              return (
                <label key={value} className={`disb-add-option${choice === value ? ' is-on' : ''}`}>
                  <input type="radio" name="disb-add-source" value={value} checked={choice === value} onChange={() => setChoice(value)} />
                  <span>
                    <b>{row.reference}</b> · {routingKind(row)} · {peso(row.amount)}
                    <span className="project-code">{row.title}{row.payee ? ` · ${row.payee}` : ''} · at the Cashier since {formatDate(row.current_received_at)}</span>
                  </span>
                </label>
              );
            })}
          </fieldset>
        )}

        {waiting.length > 0 && (
          <div className="disb-add-waiting">
            <p className="program-label">Yours, still in routing ({waiting.length})</p>
            <ul className="ld-alert-list">
              {waiting.map((row) => (
                <li key={`${row.kind}-${row.id}`}>
                  <span><b>{row.reference}</b> · {routingKind(row)} · {row.title}</span>
                  <span className="project-code"><span aria-hidden="true">◷</span> {waitingText(row)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {others.length > 0 && (
          <div className="disb-add-waiting">
            <p className="program-label">Prepared by another Research Assistant ({others.length})</p>
            <ul className="ld-alert-list">
              {others.map((row) => (
                <li key={`${row.kind}-${row.id}`}>
                  <span><b>{row.reference}</b> · {routingKind(row)} · {row.title} · {peso(row.amount)}</span>
                  <span className="project-code">
                    <span aria-hidden="true">⊘</span> {othersCheckText(row)}
                    {row.current_office === 'CASHIER' ? ' (at the Cashier)' : ` · ${waitingText(row)}`}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </LoadState>

      <div className="program-modal-actions">
        <button type="button" className="program-btn" onClick={onClose}>Cancel</button>
        <button type="button" className="program-btn primary" disabled={!picked} onClick={() => setRecord(checkRecord(picked))}>Enter check</button>
      </div>
    </Dialog>
  );
}
