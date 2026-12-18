// The Research Assistant and the Project Leader share the project's
// purchase requests, payroll, disbursements and documents on the same
// pages. Kept free of JSX so it can be tested; the server decides every rule
// again (the Project Leader gets 403 on any change but documents).

/** Only the Research Assistant adds or changes payroll, purchase requests, routing and checks. */
export function canEncode(role) {
  return role === 'RA';
}

/** Both add documents; each deletes only their own. */
export function canAddDocument(role) {
  return role === 'RA' || role === 'PL';
}

/** "Prepared by" of a record row: who encoded it ({ id, name }, or the name alone on routing rows). */
export function preparedByText(item) {
  if (typeof item?.prepared_by === 'string' && item.prepared_by) return item.prepared_by;
  return item?.prepared_by?.name ?? item?.submitted_by?.name ?? '—';
}

/** The user made this routing row (maker_id null: an older row, anyone of the project). */
export function madeBy(row, userId) {
  return row?.maker_id == null || (userId != null && Number(row.maker_id) === Number(userId));
}

/**
 * "Add disbursement": the purchase requests and payroll in routing
 * (GET /projects/:id/routing). Only the one who made a record enters its
 * check, like its routing steps (the server refuses anyone else), so:
 *   ready   the user's own, at the Cashier (a check can be entered)
 *   waiting the user's own, still on their way (with the office that has them)
 *   others  another Research Assistant's, any stage: shown, not selectable
 */
export function disbursementSources(rows, userId) {
  const list = Array.isArray(rows) ? rows.filter(Boolean) : [];
  const mine = list.filter((row) => madeBy(row, userId));
  return {
    ready: mine.filter((row) => row.current_office === 'CASHIER'),
    waiting: mine.filter((row) => row.current_office !== 'CASHIER'),
    others: list.filter((row) => !madeBy(row, userId)),
  };
}

/** Why another Research Assistant's record cannot be picked. */
export function othersCheckText(row) {
  return `Prepared by ${preparedByText(row)} — only they can enter the check`;
}

/** One routing row as the record the check dialog expects. */
export function checkRecord(row) {
  return {
    key: `${row.kind}-${row.id}`,
    type: row.kind,
    id: row.id,
    reference: row.reference,
    title: row.title,
    amount: row.amount ?? null,
    routing: row,
  };
}

/** What a waiting record still needs: "At the Budget Office: waiting for Accounting, then the Cashier". */
export function waitingText(row) {
  const at = row?.current_office_label ? `At ${row.current_office_label}` : 'Not yet at an office';
  const next = row?.next_office_label;
  return next && next !== 'Cashier' ? `${at}: waiting for ${next}, then the Cashier` : `${at}: waiting for the Cashier`;
}

/** Types of a document added with "Add document" (the server's Document::SHARED_TYPES). */
export const SHARED_DOCUMENT_TYPES = [
  ['receipt', 'Receipt'],
  ['invoice', 'Invoice'],
  ['quotation', 'Quotation'],
  ['report', 'Report'],
  ['letter', 'Letter or memo'],
  ['supporting', 'Supporting document'],
];

/** "Maria Santos (Research Assistant)", or the name alone. */
export function uploaderText(doc) {
  const by = doc?.uploaded_by;
  if (!by?.name) return '—';
  return by.role ? `${by.name} (${by.role})` : by.name;
}
