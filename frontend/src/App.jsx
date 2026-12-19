import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import ProtectedRoute from './routes/ProtectedRoute';
import RoleRoute from './routes/RoleRoute';
import RoleLayout from './layouts/RoleLayout';
import ComingSoon from './pages/ComingSoon';
import { COMING_SOON_PATHS } from './layouts/roleNav';
import ProgramLayout from './layouts/ProgramLayout';
import Login from './pages/Login';
import ForgotPassword from './pages/ForgotPassword';
import Register from './pages/Register';
import Policy from './pages/Policy';
import Dashboard from './pages/Dashboard';
import ProgramLeaderDashboard from './pages/dashboards/ProgramLeaderDashboard';
import ProjectLeaderDashboard from './pages/dashboards/ProjectLeaderDashboard';
import ResearcherDashboard from './pages/dashboards/ResearcherDashboard';
import ResearchAssistantDashboard from './pages/dashboards/ResearchAssistantDashboard';
import FinanceDashboard from './pages/dashboards/FinanceDashboard';
import Projects from './pages/Projects';
import ProjectDetail from './pages/ProjectDetail';
import Reports from './pages/Reports';
import AuditTrail from './pages/AuditTrail';
import LineItemBudget from './pages/leader/LineItemBudget';
import Transactions from './pages/leader/Transactions';
import Disbursements from './pages/leader/Disbursements';
import MyRequests from './pages/leader/MyRequests';
import ProgramApprovals from './pages/program/ProgramApprovals';
import ProgramProjects from './pages/program/ProgramProjects';
import ProgramProjectDetail from './pages/program/ProgramProjectDetail';
import ProgramReports from './pages/program/ProgramReports';
import ProgramExecutiveReport from './pages/program/ProgramExecutiveReport';
import ProgramAudit from './pages/program/ProgramAudit';
import ProgramDisbursements from './pages/program/ProgramDisbursements';
import ProgramUsers from './pages/program/ProgramUsers';
import AssistantExpenses from './pages/assistant/AssistantExpenses';
import AssistantPayroll from './pages/assistant/AssistantPayroll';
import PurchaseRequests from './pages/assistant/PurchaseRequests';
import Tracking from './pages/assistant/Tracking';
import Documents from './pages/assistant/Documents';
import BalancingQuery from './pages/assistant/BalancingQuery';
import FinancePurchaseRequests from './pages/finance/FinancePurchaseRequests';
import FinancePayroll from './pages/finance/FinancePayroll';
import ResearcherBudget from './pages/researcher/ResearcherBudget';
import ByRole from './routes/ByRole';
import HomeRoute from './routes/HomeRoute';
import NotFound from './pages/NotFound';
import Profile from './pages/Profile';
import { useAuth } from './context/AuthContext';
import { normalizeRole } from './lib/roles';

/** A short URL that keeps its ?project= (and other filters). */
function RedirectKeepingQuery({ to }) {
  const { search } = useLocation();
  return <Navigate to={`${to}${search}`} replace />;
}

// Pages inside the shared role shell. Who may open each one is in
// routes/access.js (ROUTE_ROLES).
const ROLE_PAGES = [
  ['/dashboard', <Dashboard />],
  ['/program-leader-dashboard', <Navigate to="/program-dashboard" replace />],
  ['/dashboard/program-leader', <Navigate to="/program-dashboard" replace />],
  ['/project-leader-dashboard', <ProjectLeaderDashboard />],
  ['/dashboard/project-leader', <ProjectLeaderDashboard />],
  ['/research-assistant-dashboard', <ResearchAssistantDashboard />],
  ['/dashboard/research-assistant', <ResearchAssistantDashboard />],
  ['/researcher-dashboard', <ResearcherDashboard />],
  ['/dashboard/researcher', <ResearcherDashboard />],
  ['/dashboard/finance', <FinanceDashboard />],
  ['/projects', <Projects />],
  ['/projects/:id', <ProjectDetail />],
  // Shared paths: the Research Assistant gets their own encoding pages.
  ['/expenses', <AssistantExpenses />],
  // The Project Leader opens the Research Assistant's own page, read only.
  ['/payroll', <ByRole RA={<AssistantPayroll />} PL={<AssistantPayroll />} FIN={<FinancePayroll />} />],
  // List of disbursements (Project Leader, Finance/Admin, Researcher).
  ['/disbursements', <Disbursements />],
  // Old addresses (bookmarks, older notifications): the List of disbursements now.
  ['/submissions', <RedirectKeepingQuery to="/disbursements" />],
  ['/verification-queue', <RedirectKeepingQuery to="/disbursements" />],
  ['/verification', <RedirectKeepingQuery to="/disbursements" />],
  // Old Finance/Admin URL: the page is "Transactions" now (filters kept).
  ['/transaction-history', <RedirectKeepingQuery to="/transactions" />],
  ['/purchase-requests', <ByRole RA={<PurchaseRequests />} PL={<PurchaseRequests />} FIN={<FinancePurchaseRequests />} />],
  ['/tracking', <Tracking />],
  ['/my-submissions', <RedirectKeepingQuery to="/tracking" />],
  ['/documents', <Documents />],
  ['/balancing-query', <BalancingQuery />],
  ['/balancing', <RedirectKeepingQuery to="/balancing-query" />],
  ['/reports', <Reports />],
  ['/audit', <AuditTrail />],
  ['/budget', <ByRole RES={<ResearcherBudget />} other={<LineItemBudget />} />],
  ['/transactions', <Transactions />],
  ['/my-requests', <MyRequests />],
];

/** Pages every role opens (Profile) sit in the user's own shell. */
function OwnShell() {
  const { user } = useAuth();
  return normalizeRole(user) === 'PRG' ? <ProgramLayout /> : <RoleLayout />;
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<Register />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          {/* Password reset is by emailed code now; old reset links land on step 1. */}
          <Route path="/reset-password" element={<Navigate to="/forgot-password" replace />} />
          <Route path="/terms" element={<Policy type="terms" />} />
          <Route path="/privacy" element={<Policy type="privacy" />} />

          <Route element={<ProtectedRoute />}>
            {/* Shared role shell for the Project Leader, Research Assistant,
                Finance/Admin and Researcher (same shell as the Program Leader). */}
            <Route element={<RoleLayout />}>
              {/* Every route is guarded by role (routes/access.js); a user
                  who opens another role's route goes to their own dashboard. */}
              {ROLE_PAGES.map(([path, element]) => (
                <Route key={path} path={path} element={<RoleRoute path={path}>{element}</RoleRoute>} />
              ))}
              {COMING_SOON_PATHS.map((path) => (
                <Route key={path} path={path} element={<RoleRoute path={path}><ComingSoon /></RoleRoute>} />
              ))}
            </Route>

            {/* Own profile: every role, inside their usual shell. */}
            <Route element={<OwnShell />}>
              <Route path="/profile" element={<RoleRoute path="/profile"><Profile /></RoleRoute>} />
            </Route>

            {/* Program Leader-only shell. Other roles are redirected by RoleRoute. */}
            <Route
              element={<RoleRoute allow={['PRG']}><ProgramLayout /></RoleRoute>}
            >
              <Route path="/program-dashboard" element={<ProgramLeaderDashboard />} />
              <Route path="/program-approvals" element={<ProgramApprovals />} />
              <Route path="/program-projects" element={<ProgramProjects />} />
              <Route path="/program-projects/:id" element={<ProgramProjectDetail />} />
              <Route path="/program-reports" element={<ProgramReports />} />
              <Route path="/program-reports/executive" element={<ProgramExecutiveReport />} />
              <Route path="/program-audit" element={<ProgramAudit />} />
              <Route path="/program-disbursements" element={<ProgramDisbursements />} />
              <Route path="/program-users" element={<ProgramUsers />} />

              {/* Legacy bookmarks land inside the new shell. */}
              <Route path="/users" element={<Navigate to="/program-users" replace />} />
              <Route path="/approvals" element={<Navigate to="/program-approvals" replace />} />
            </Route>
          </Route>

          <Route path="/" element={<HomeRoute />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}
