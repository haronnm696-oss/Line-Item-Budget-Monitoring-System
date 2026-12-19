import { checkRows } from '../../lib/routing';

/**
 * The Cashier's check of a paid purchase request or payroll: Check no.,
 * Date issued and Recorded by. Nothing before the check is entered.
 */
export default function CheckDetails({ routing, label = 'Check issued' }) {
  const rows = checkRows(routing);
  if (rows.length === 0) return null;
  return (
    <dl className="ld-fields ra-check-details" aria-label={label}>
      {rows.map((row) => (
        <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>
      ))}
    </dl>
  );
}
