// Page titles shared by several roles. Kept free of JSX for node:test.

/** Researchers only read (e.g. Transactions hides payroll files from them). */
export function isReadOnlyRole(roleCode) {
  return roleCode === 'RES';
}

/** One name for one page: "Transactions" for every role (Finance/Admin's old "Transaction history" too). */
export function transactionsTitle() {
  return 'Transactions';
}
