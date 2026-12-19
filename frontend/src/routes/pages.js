import { lazyPage } from './lazyPage';

// Every routed page, loaded on demand (React.lazy, see lazyPage.js) and
// grouped by role: each file in routes/groups/ is one chunk, so the sign-in
// page loads none of the signed-in pages, and a role's other pages are
// already there after its first one. Code two groups share goes in common
// chunks. App.jsx wraps the pages in Suspense.

const GROUPS = {
  auth: () => import('./groups/auth'),
  public: () => import('./groups/public'),
  shells: () => import('./groups/shells'),
  shared: () => import('./groups/shared'),
  program: () => import('./groups/program'),
  leader: () => import('./groups/leader'),
  assistant: () => import('./groups/assistant'),
  finance: () => import('./groups/finance'),
  researcher: () => import('./groups/researcher'),
};

/** One page of a group, as a lazy component. */
function page(group, name) {
  return lazyPage(() => GROUPS[group]().then((module) => ({ default: module[name] })));
}

// ----------------------------------------------------------- auth / public
export const Login = page('auth', 'Login');
export const Register = page('auth', 'Register');
export const ForgotPassword = page('auth', 'ForgotPassword');
export const Landing = page('public', 'Landing');
export const Policy = page('public', 'Policy');
export const NotFound = page('public', 'NotFound');

// ------------------------------------------------------------------ shells
export const ProgramLayout = page('shells', 'ProgramLayout');
export const RoleLayout = page('shells', 'RoleLayout');

// ----------------------------------------------- shared by several roles
export const Dashboard = page('shared', 'Dashboard');
export const ComingSoon = page('shared', 'ComingSoon');
export const Projects = page('shared', 'Projects');
export const ProjectDetail = page('shared', 'ProjectDetail');
export const Reports = page('shared', 'Reports');
export const AuditTrail = page('shared', 'AuditTrail');
export const Profile = page('shared', 'Profile');
export const Transactions = page('shared', 'Transactions');
export const Disbursements = page('shared', 'Disbursements');

// ---------------------------------------------------------- Program Leader
export const ProgramLeaderDashboard = page('program', 'ProgramLeaderDashboard');
export const ProgramApprovals = page('program', 'ProgramApprovals');
export const ProgramProjects = page('program', 'ProgramProjects');
export const ProgramProjectDetail = page('program', 'ProgramProjectDetail');
export const ProgramReports = page('program', 'ProgramReports');
export const ProgramExecutiveReport = page('program', 'ProgramExecutiveReport');
export const ProgramAudit = page('program', 'ProgramAudit');
export const ProgramDisbursements = page('program', 'ProgramDisbursements');
export const ProgramUsers = page('program', 'ProgramUsers');

// ---------------------------------------------------------- Project Leader
export const ProjectLeaderDashboard = page('leader', 'ProjectLeaderDashboard');
export const LineItemBudget = page('leader', 'LineItemBudget');
export const MyRequests = page('leader', 'MyRequests');

// ------------------------------------------------------ Research Assistant
export const ResearchAssistantDashboard = page('assistant', 'ResearchAssistantDashboard');
export const AssistantExpenses = page('assistant', 'AssistantExpenses');
export const AssistantPayroll = page('assistant', 'AssistantPayroll');
export const PurchaseRequests = page('assistant', 'PurchaseRequests');
export const Tracking = page('assistant', 'Tracking');
export const Documents = page('assistant', 'Documents');
export const BalancingQuery = page('assistant', 'BalancingQuery');

// ----------------------------------------------------------- Finance/Admin
export const FinanceDashboard = page('finance', 'FinanceDashboard');
export const FinancePurchaseRequests = page('finance', 'FinancePurchaseRequests');
export const FinancePayroll = page('finance', 'FinancePayroll');

// -------------------------------------------------------------- Researcher
export const ResearcherDashboard = page('researcher', 'ResearcherDashboard');
export const ResearcherBudget = page('researcher', 'ResearcherBudget');

// The page(s) each sidebar path opens, by role code where they differ
// (App.jsx's ByRole); `other` for every other role.
const BY_PATH = {
  '/dashboard': { other: Dashboard },
  '/dashboard/project-leader': { other: ProjectLeaderDashboard },
  '/dashboard/research-assistant': { other: ResearchAssistantDashboard },
  '/dashboard/researcher': { other: ResearcherDashboard },
  '/dashboard/finance': { other: FinanceDashboard },
  '/projects': { other: Projects },
  '/expenses': { other: AssistantExpenses },
  '/payroll': { FIN: FinancePayroll, other: AssistantPayroll },
  '/disbursements': { other: Disbursements },
  '/purchase-requests': { FIN: FinancePurchaseRequests, other: PurchaseRequests },
  '/tracking': { other: Tracking },
  '/documents': { other: Documents },
  '/balancing-query': { other: BalancingQuery },
  '/reports': { other: Reports },
  '/audit': { other: AuditTrail },
  '/budget': { RES: ResearcherBudget, other: LineItemBudget },
  '/transactions': { other: Transactions },
  '/my-requests': { other: MyRequests },
  '/profile': { other: Profile },
  '/program-dashboard': { other: ProgramLeaderDashboard },
  '/program-approvals': { other: ProgramApprovals },
  '/program-projects': { other: ProgramProjects },
  '/program-reports': { other: ProgramReports },
  '/program-audit': { other: ProgramAudit },
  '/program-disbursements': { other: ProgramDisbursements },
  '/program-users': { other: ProgramUsers },
};

/** The page a link opens for this role (`to` may carry ?project=), or null. */
export function pageFor(to, roleCode) {
  const path = String(to ?? '').split(/[?#]/)[0];
  const pages = BY_PATH[path];
  if (!pages) return null;
  return pages[roleCode] ?? pages.other;
}

/** Starts downloading the page a link opens (sidebar hover / focus). */
export function preloadPage(to, roleCode) {
  const target = pageFor(to, roleCode);
  if (target) target.preload().catch(() => {});
}
