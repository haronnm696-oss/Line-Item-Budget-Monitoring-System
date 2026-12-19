// Sidebar navigation per role for the shared role shell. Labels are exact.
// `badge` names the count a later change will fill in (empty for now).
// Items whose page does not exist yet route to the "Coming soon" page.

export const PROGRAM_NAV = [
  {
    items: [
      { to: '/program-dashboard', label: 'Overview', icon: 'dashboard' },
      { to: '/program-projects', label: 'Projects', icon: 'projects' },
    ],
  },
  {
    label: 'Review',
    items: [{ to: '/program-approvals', label: 'Approvals', icon: 'approvals', badge: 'approvals' }],
  },
  {
    label: 'Records',
    items: [
      // Every project's disbursements in one list (read only).
      { to: '/program-disbursements', label: 'List of disbursements', icon: 'disbursements' },
      { to: '/program-reports', label: 'Reports', icon: 'reports' },
      { to: '/program-audit', label: 'Audit log', icon: 'audit' },
    ],
  },
  {
    label: 'Administration',
    items: [{ to: '/program-users', label: 'Users and roles', icon: 'users', badge: 'registrations' }],
  },
];

export const ROLE_NAV = {
  PRG: PROGRAM_NAV,
  PL: [
    { items: [{ to: '/dashboard/project-leader', label: 'Overview', icon: 'dashboard' }] },
    { label: 'Project', items: [{ to: '/budget', label: 'Line-item budget', icon: 'budget' }] },
    {
      label: 'Review',
      items: [
        { to: '/disbursements', label: 'List of disbursements', icon: 'disbursements' },
        { to: '/my-requests', label: 'Project requests', icon: 'requests', badge: 'requests' },
        // What the Research Assistant encodes, on the same pages, read only
        // (the Project Leader adds documents only).
        { to: '/purchase-requests', label: 'Purchase requests', icon: 'cart' },
        { to: '/payroll', label: 'Payroll', icon: 'payroll' },
        // Badge: the Research Assistants' files not reviewed yet ("New").
        { to: '/documents', label: 'Documents', icon: 'documents', badge: 'documents' },
      ],
    },
    {
      label: 'Records',
      items: [
        { to: '/transactions', label: 'Transactions', icon: 'transactions' },
        { to: '/reports', label: 'Reports', icon: 'reports' },
      ],
    },
  ],
  RA: [
    { items: [{ to: '/dashboard/research-assistant', label: 'Overview', icon: 'dashboard' }] },
    {
      label: 'Encode',
      items: [
        { to: '/purchase-requests', label: 'Purchase requests', icon: 'cart' },
        { to: '/payroll', label: 'Payroll', icon: 'payroll' },
        { to: '/documents', label: 'Documents', icon: 'documents' },
      ],
    },
    {
      label: 'Project records',
      items: [
        { to: '/tracking', label: 'Tracking', icon: 'tracking', badge: 'tracking' },
        // Read only: what was paid (with payroll names), after Tracking (what is still moving).
        { to: '/disbursements', label: 'List of disbursements', icon: 'disbursements' },
        // Made by the checks (nothing is encoded here): receipts are attached to them.
        { to: '/expenses', label: 'Expenses and receipts', icon: 'receipt' },
        { to: '/balancing-query', label: 'Balancing query', icon: 'balance' },
      ],
    },
  ],
  FIN: [
    { items: [{ to: '/dashboard/finance', label: 'Overview', icon: 'dashboard' }] },
    {
      label: 'Monitor',
      items: [
        { to: '/disbursements', label: 'List of disbursements', icon: 'disbursements' },
        { to: '/purchase-requests', label: 'Purchase requests', icon: 'cart' },
        { to: '/payroll', label: 'Payroll', icon: 'payroll' },
      ],
    },
    {
      label: 'Records',
      items: [
        { to: '/transactions', label: 'Transactions', icon: 'transactions' },
        { to: '/reports', label: 'Reports', icon: 'reports' },
      ],
    },
  ],
  RES: [
    { items: [{ to: '/dashboard/researcher', label: 'Overview', icon: 'dashboard' }] },
    { label: 'View', items: [{ to: '/budget', label: 'Budget', icon: 'budget' }] },
    {
      label: 'Records',
      items: [
        { to: '/disbursements', label: 'List of disbursements', icon: 'disbursements' },
        { to: '/transactions', label: 'Transactions', icon: 'transactions' },
        { to: '/reports', label: 'Reports', icon: 'reports' },
      ],
    },
  ],
};

/** Browser tab names for pages that have no sidebar item (opened by link). */
export const PAGE_NAMES = {
  '/audit': 'Audit log',
};

/** Paths that have no page yet; they open the "Coming soon" page. */
export const COMING_SOON_PATHS = [];

/** Where the bell leads for each role (its review/inbox page). */
export const BELL_TARGET = {
  PRG: '/program-approvals',
  PL: '/disbursements',
  RA: '/tracking',
  FIN: '/disbursements',
  RES: '/dashboard/researcher',
};

/** The nav item for a path in a role's menu (longest matching prefix). */
export function navItemFor(roleCode, pathname) {
  const items = (ROLE_NAV[roleCode] ?? []).flatMap((group) => group.items);
  return items
    .filter((item) => pathname === item.to || pathname.startsWith(`${item.to}/`))
    .sort((a, b) => b.to.length - a.to.length)[0] ?? null;
}
