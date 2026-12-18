import { Fragment } from 'react';
import ProgramPill from '../program/ProgramPill';
import { RowMenu } from '../ActionMenu';
import { peso } from '../money';
import { lineItemActions, menuOptions } from '../../lib/projectRowActions';
import { sourceLabels } from '../../lib/fundingSource';
import Tip from '../Tip';
import { issuesAlert, rowIssues } from '../../lib/libIssues';

/** The sum of valueOf(item) over every line item under one Form B node (a group, cost type, section…). */
function sumOf(node, valueOf) {
  const items = [
    ...(node.items ?? []),
    ...(node.subgroups ?? []).flatMap((sub) => sub.items ?? []),
  ];
  const nested = [...(node.groups ?? []), ...(node.cost_types ?? []), ...(node.sections ?? [])];
  const cents = items.reduce((sum, item) => sum + Math.round((Number(valueOf(item)) || 0) * 100), 0)
    + nested.reduce((sum, child) => sum + Math.round(sumOf(child, valueOf) * 100), 0);
  return cents / 100;
}

/** Verified spending under one Form B node. */
function spentOf(node) {
  return sumOf(node, (item) => item.spent);
}

/**
 * Pending and available of one line item from the balancing rows
 * (ProjectFinancialService::balancing, by line item id). A line item the
 * balancing rows do not have: nothing pending, all of the rest available.
 */
function balanceOf(item, balances) {
  const row = balances.get(item.id);
  if (row) return { pending: Number(row.pending) || 0, available: Number(row.available) || 0 };
  return { pending: 0, available: Math.round((Number(item.allocated) - Number(item.spent)) * 100) / 100 };
}

function RemainingCell({ value }) {
  return (
    <td className={`num${value < 0 ? ' ld-neg' : ''}`}>
      {value < 0 ? <span aria-hidden="true">⚠ </span> : null}{peso(value)}
      {value < 0 && <span className="pa-sr-only"> (over budget)</span>}
    </td>
  );
}

/**
 * A sub-total row: counterpart, funder and total. With `balances`, also the
 * spent, pending and available under it; with `remaining`, the spent and
 * the balance; otherwise Spent stays blank.
 */
function TotalRow({ className, label, totals, node, opts, scope = 'row' }) {
  const { balances } = opts;
  const spent = balances || opts.remaining ? spentOf(node) : null;
  return (
    <tr className={className}>
      <th scope={scope}>{label}</th>
      <td className="num">{peso(totals.implementing_agency)}</td>
      <td className="num">{peso(totals.funder)}</td>
      <td className="num">{peso(totals.total)}</td>
      {balances ? (
        <>
          <td className="num">{peso(spent)}</td>
          <td className="num">{peso(sumOf(node, (item) => balanceOf(item, balances).pending))}</td>
          <RemainingCell value={sumOf(node, (item) => balanceOf(item, balances).available)} />
        </>
      ) : opts.remaining ? (
        <>
          <td className="num">{peso(spent)}</td>
          <RemainingCell value={Math.round((Number(totals.total) - spent) * 100) / 100} />
        </>
      ) : <td />}
      {opts.setup && <td />}
    </tr>
  );
}

/**
 * One line item: name, Form B computation, the two amounts, spent (and
 * pending / available, or remaining), actions. With `opts.issues`, a line
 * item that needs fixing (LibIssueService) is red with its messages under
 * the name, and a Fix button that opens its Edit dialog (setup only).
 */
function ItemRow({ item, inSub, opts }) {
  const { setup, onOpen, duplicate, balances } = opts;
  const used = setup?.used_line_items.includes(item.id);
  const over = item.spent > item.allocated;
  const balance = balances ? balanceOf(item, balances) : null;
  const issues = rowIssues(item, opts.issues);
  const messagesId = `fb-issues-${item.id}`;
  return (
    <tr className={`fb-item${inSub ? ' in-sub' : ''}${issues.length > 0 ? ' has-issue' : ''}`}>
      <td>
        <div>{item.name}</div>
        {item.computation && <div className="fb-computation">{item.computation}</div>}
        {issues.length > 0 && (
          <ul className="fb-issues" id={messagesId}>
            {issues.map((issue) => (
              <li key={`${issue.code}-${issue.message}`}><span aria-hidden="true">⚠ </span><span className="pa-sr-only">Needs fixing: </span>{issue.message}</li>
            ))}
          </ul>
        )}
      </td>
      <td className="num">{peso(item.implementing_agency_amount)}</td>
      <td className="num">{peso(item.funder_amount)}</td>
      <td className="num">{peso(item.allocated)}</td>
      <td className="num">
        {peso(item.spent)}
        {over && <div><ProgramPill value="Over budget" tone="risk" icon="✕" /></div>}
      </td>
      {balance ? (
        <>
          <td className="num">{peso(balance.pending)}</td>
          <RemainingCell value={balance.available} />
        </>
      ) : opts.remaining && <RemainingCell value={Math.round((Number(item.allocated) - Number(item.spent)) * 100) / 100} />}
      {setup && (
        <td className="pd-actions">
          {used && <span className="project-code" title="It has expenses, payroll or purchase requests">🔒 In use </span>}
          {issues.length > 0 && onOpen && (
            <button type="button" className="program-btn fb-fix" aria-label={`Fix ${item.name}`} aria-describedby={messagesId} onClick={() => onOpen({ kind: 'line', item })}>
              Fix
            </button>
          )}
          <RowMenu name={item.name} options={menuOptions(lineItemActions(item, { used, duplicate }), onOpen)} />
        </td>
      )}
    </tr>
  );
}

/** The line under each section banner: how that section's money is paid. */
const SECTION_NOTES = {
  PS: 'Honoraria · paid through Payroll',
  MOOE: 'Paid through purchase requests',
};

/**
 * PS or MOOE in Form B order: Direct then Indirect cost, each with its
 * expense groups (and optional sub-groups), sub-totals per source at every
 * level. Its own <tbody> (fb-band-ps / fb-band-mooe): a coloured banner with
 * the section totals, then every row with a stripe of the same colour.
 */
function FormBSection({ section, opts, gap }) {
  const span = 5 + (opts.balances ? 2 : opts.remaining ? 1 : 0) + (opts.setup ? 1 : 0);
  const note = SECTION_NOTES[section.type];
  return (
    <tbody className={`fb-band fb-band-${String(section.type).toLowerCase()}`}>
      {gap && <tr className="fb-gap" aria-hidden="true"><td colSpan={span} /></tr>}
      <TotalRow
        className="fb-section"
        scope="rowgroup"
        label={(
          <>
            <span className="fb-band-title">{section.label} ({section.type})</span>
            {note && <span className="fb-band-note">{note}</span>}
          </>
        )}
        totals={section.subtotal}
        node={section}
        opts={opts}
      />
      {section.cost_types.map((cost) => (
        <Fragment key={cost.cost_type}>
          <tr className="fb-cost"><td colSpan={span}>{cost.label}</td></tr>
          {cost.groups.map((group) => (
            <Fragment key={group.name}>
              <tr className="fb-group"><td colSpan={span}>{group.name}</td></tr>
              {group.items.map((item) => <ItemRow key={item.id} item={item} opts={opts} />)}
              {group.subgroups.map((sub) => (
                <Fragment key={sub.name}>
                  <tr className="fb-subgroup"><td colSpan={span}>{sub.name}</td></tr>
                  {sub.items.map((item) => <ItemRow key={item.id} item={item} inSub opts={opts} />)}
                  <TotalRow className="fb-sub" label={`Sub-total, ${sub.name}`} totals={sub.subtotal} node={sub} opts={opts} />
                </Fragment>
              ))}
              <TotalRow className="fb-sub" label={`Sub-total, ${group.name}`} totals={group.subtotal} node={group} opts={opts} />
            </Fragment>
          ))}
          <TotalRow className="fb-sub" label={`Sub-total, ${cost.label}`} totals={cost.subtotal} node={cost} opts={opts} />
        </Fragment>
      ))}
      <TotalRow className="fb-sub-section" label={`Total ${section.type}`} totals={section.subtotal} node={section} opts={opts} />
    </tbody>
  );
}

/**
 * The line-item budget in R&D Form B layout (form_b from
 * ProjectFinancialService::formB): the Program Leader's project page, the
 * Researcher's Budget page and the Project Leader's approved Line-item
 * budget page. One component for all of them.
 *
 * - `setup` (Program Leader only): adds the row menus. Without it the table
 *   is read-only.
 * - `remaining`: adds a Remaining column (allocated − verified spent) and
 *   fills Spent and Remaining on every sub-total row.
 * - `balances`: the balancing rows (ProjectFinancialService::balancing
 *   line_items). Adds Pending and Available (allocated − spent − pending)
 *   instead of Remaining, on every row and sub-total.
 * - `duplicate`: adds "Duplicate" to the row menus (LIB Draft or Returned).
 * - `issues`: shows what still needs fixing (the Project Leader's draft and
 *   the Program Leader viewing it): the alert above the table and the red
 *   rows. The server sends issues for a Draft / Returned LIB only, so an
 *   approved LIB is never red.
 */
export default function FormBTable({ formB, setup = null, onOpen, remaining = false, duplicate = false, balances = null, issues = false }) {
  const sections = formB?.sections ?? [];
  const labels = sourceLabels(formB?.labels);
  const balanceMap = Array.isArray(balances) ? new Map(balances.map((row) => [row.id, row])) : null;
  const opts = { setup, onOpen, remaining, duplicate, balances: balanceMap, issues };
  const alert = issues ? issuesAlert(formB) : null;
  return (
    <>
      {alert && (
        <div className="fb-issue-alert" role="status">
          <p className="fb-issue-alert-title"><span aria-hidden="true">⚠ </span>{alert.title}</p>
          {alert.lines.length > 0 && <ul>{alert.lines.map((line) => <li key={line}>{line}</li>)}</ul>}
        </div>
      )}
      <div className="program-scroll">
        <table className="program-table fb-table">
          <caption className="pa-sr-only">Line-item budget in Form B layout</caption>
          <thead>
            <tr>
              <th scope="col">Particulars</th>
              <th scope="col" className="num">{labels.implementing_agency}</th>
              <th scope="col" className="num">{labels.funder}</th>
              <th scope="col" className="num">Total</th>
              <th scope="col" className="num"><Tip>Spent</Tip></th>
              {balanceMap ? (
                <>
                  <th scope="col" className="num">Pending</th>
                  <th scope="col" className="num"><Tip text="Available = allocated − spent − pending">Available</Tip></th>
                </>
              ) : remaining && <th scope="col" className="num">Remaining</th>}
              {setup && <th scope="col"><span className="pa-sr-only">Actions</span></th>}
            </tr>
          </thead>
          {sections.map((section, index) => <FormBSection key={section.type} section={section} opts={opts} gap={index > 0} />)}
          {formB?.grand_total && (
            <tfoot>
              <TotalRow className="fb-grand" label="Grand total" totals={formB.grand_total} node={formB} opts={opts} />
            </tfoot>
          )}
        </table>
      </div>
    </>
  );
}
