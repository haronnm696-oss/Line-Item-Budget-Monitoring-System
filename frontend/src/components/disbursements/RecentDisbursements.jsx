import { Link } from 'react-router-dom';
import { formatDate } from '../../lib/datetime';
import { payeeText } from '../../lib/disbursements';
import { peso } from '../money';

/**
 * The newest disbursements of the project on an Overview (read only): the
 * same rows as the List of disbursements (`disbursements` from the overview
 * API, 5 newest), with a link to the whole list.
 */
export default function RecentDisbursements({ rows, listHref }) {
  const list = Array.isArray(rows) ? rows : [];
  return (
    <section className="program-card">
      <div className="program-card-head">
        <div>
          <div className="program-card-title">Latest disbursements</div>
          <div className="program-card-sub">Paid by check, newest first</div>
        </div>
        <Link className="program-card-link" to={listHref}>List of disbursements</Link>
      </div>
      {list.length === 0 ? (
        <p className="ld-empty">No disbursement yet. A check issued for a purchase request or payroll is listed here.</p>
      ) : (
        <ul className="ld-mini-list">
          {list.map((row) => (
            <li key={row.id}>
              <div>
                <b>{row.purpose || payeeText(row)}</b>
                <span>{[formatDate(row.date), row.check_no ? `Check ${row.check_no}` : null, payeeText(row), row.line_item].filter(Boolean).join(' · ')}</span>
              </div>
              <b className="ld-amount">{peso(row.amount)}</b>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
