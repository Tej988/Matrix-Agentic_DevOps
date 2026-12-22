import { Component, StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { ToastProvider } from "./components/ui/toast";
import { GlobalShortcuts } from "./components/GlobalShortcuts";

// Root error boundary — a render error in any route shows a readable message
// instead of a blank white screen. Captures + displays the component stack
// so we can pinpoint which component crashed (React puts the failing
// component at the TOP of the stack chain).
class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null; componentStack: string | null }> {
  state = { error: null as Error | null, componentStack: null as string | null };
  static getDerivedStateFromError(error: Error) { return { error, componentStack: null }; }
  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    this.setState({ error, componentStack: info.componentStack ?? null });
    console.error("App crashed:", error);
    if (info.componentStack) console.error("Component stack:", info.componentStack);
  }
  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 32, fontFamily: "system-ui", maxWidth: 900, margin: "40px auto" }}>
          <h1 style={{ fontSize: 20, fontWeight: 600 }}>Something went wrong</h1>
          <p style={{ color: "#64748b", marginTop: 8 }}>The app hit a runtime error. Details below.</p>
          <div style={{ background: "#fef2f2", border: "1px solid #fecaca", padding: 12, borderRadius: 8, marginTop: 12, fontSize: 13, color: "#991b1b", fontWeight: 600 }}>
            {this.state.error.name}: {this.state.error.message}
          </div>
          {this.state.componentStack && (
            <details open style={{ marginTop: 12 }}>
              <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: 13 }}>Component stack (top = failing component)</summary>
              <pre style={{ background: "#f1f5f9", padding: 12, borderRadius: 8, marginTop: 6, overflow: "auto", fontSize: 11, lineHeight: 1.45 }}>
                {this.state.componentStack.trim()}
              </pre>
            </details>
          )}
          <details style={{ marginTop: 12 }}>
            <summary style={{ cursor: "pointer", color: "#64748b", fontSize: 12 }}>Full JS stack</summary>
            <pre style={{ background: "#f1f5f9", padding: 12, borderRadius: 8, marginTop: 6, overflow: "auto", fontSize: 11 }}>
              {this.state.error.stack}
            </pre>
          </details>
          {/* Recovery never destroys saved projects. "Reload" fixes transient
              render/HMR errors; "Clear active selection" recovers from a bad
              active project by dropping only the active-project pointer. */}
          <div style={{ display: "flex", gap: 8, marginTop: 16, flexWrap: "wrap" }}>
            <button onClick={() => location.reload()} style={{ padding: "8px 14px", borderRadius: 8, border: "1px solid #cbd5e1", cursor: "pointer", fontWeight: 600 }}>
              Reload page
            </button>
            <button onClick={() => { try { localStorage.removeItem("mado.activeProject.v1"); } catch { /* ignore */ } location.assign("/"); }} style={{ padding: "8px 14px", borderRadius: 8, border: "1px solid #cbd5e1", cursor: "pointer" }}>
              Clear active selection &amp; reload
            </button>
          </div>
          <p style={{ color: "#94a3b8", marginTop: 10, fontSize: 12 }}>Your saved projects are preserved.</p>
        </div>
      );
    }
    return this.props.children;
  }
}
import { SidebarLayout } from "./routes/layout";
import { OrgShell } from "./components/layout/OrgShell";
import { AuthGate } from "./routes/AuthGate";
import { ProjectGate } from "./routes/ProjectGate";
import { LegacyRedirect } from "./routes/LegacyRedirect";
import LoginPage from "./features/auth/LoginPage";
import EntraCallback from "./features/auth/EntraCallback";
import OrgSelector from "./features/orgs/OrgSelector";
import OnboardingWizard from "./features/orgs/OnboardingWizard";
import WorkspaceModePickerPage from "./features/orgs/WorkspaceModePickerPage";
import CommandCenter from "./features/command-center/CommandCenter";
import OrgHome from "./features/org-home/OrgHome";
import SharedArchitectureView from "./features/architecture-studio/SharedArchitectureView";
import { MODULES } from "./lib/registry";
import AIWorkspace from "./features/ai-workspace/AIWorkspace";
import OverviewDashboard from "./features/overview/OverviewDashboard";
import ArchitectureStudio from "./features/architecture-studio/ArchitectureStudio";
import CodeQuality from "./features/code-quality/CodeQuality";
import InfrastructureComposer from "./features/infrastructure-composer/InfrastructureComposer";
import PipelineStudio from "./features/pipeline-studio/PipelineStudio";
import GitOpsHub from "./features/gitops-hub/GitOpsHub";
import Operations from "./features/operations/Operations";
import AdminPortal from "./features/admin/AdminPortal";
import SettingsPortal from "./features/settings/SettingsPortal";
import CloudAssessment from "./features/cloud-assessment/CloudAssessment";
import MatrixAI from "./features/matrix-ai/MatrixAI";
import ApprovalInbox from "./features/approvals/ApprovalInbox";
import DeploymentsPage from "./features/deployments/DeploymentsPage";
import Governance from "./features/governance/Governance";
import CostOptimization from "./features/cost-optimization/CostOptimization";
import Observability from "./features/observability/Observability";
import Documentation from "./features/documentation/Documentation";
import { ModulePlaceholder } from "./features/_shared/ModulePlaceholder";
import "./index.css";

// Built modules — the ones with a real, working component mounted in
// the routes below. Anything in ``MODULES`` that isn't listed here
// renders as a ``ModulePlaceholder``. Retired modules
// (security-governance, agent-control-tower, modernization, catalog,
// templates, knowledge, it-management) are gone from both this list
// AND the route table — registry.ts removed them from the sidebar,
// main.tsx removed their routes + imports. The feature folders stay
// on disk for now in case we bring any of them back.
const BUILT_MODULE_IDS = [
  "ai-workspace", "overview", "approvals", "deployments",
  "cloud-assessment", "architecture-studio", "code-quality",
  "infra-composer", "pipeline-studio", "gitops-hub", "operations",
  "governance", "cost-optimization", "documentation",
];
const SCAFFOLD_MODULES = MODULES.filter((m) => !BUILT_MODULE_IDS.includes(m.id));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
    <ToastProvider>
      <BrowserRouter>
        {/* Global keyboard layer — `?` opens the cheat sheet, `g X`
            navigates within the active project scope. Mounted once
            so every route inherits the same keybinds. */}
        <GlobalShortcuts />
        <Routes>
          {/* Login screen — no shell, no auth gate; visible to everyone. */}
          <Route path="/login" element={<LoginPage />} />
          {/* Microsoft Entra OAuth callback — backend redirects here
              with ``#token=<...>&return_to=<...>`` after a
              successful exchange. The component parses the fragment,
              persists the session, then navigates to return_to. */}
          <Route path="/auth/callback" element={<EntraCallback />} />
          {/* Public read-only architecture share view (A14). The arch
              lives in the URL payload; no auth required so vendor +
              audit + executive reviews work without onboarding. */}
          <Route path="/share" element={<SharedArchitectureView />} />
          {/* Org / workspace picker — auth-gated but no shell. The Login
              flow lands a single-org user straight on `/`; the picker is
              still reachable here from the UserMenu's "Switch organization"
              item and as the empty-state fallback for users with zero orgs. */}
          <Route element={<AuthGate />}>
            <Route path="/select-org" element={<OrgSelector />} />
            {/* First-time onboarding wizard — three steps. Reachable from
                the empty-state CTA in OrgSelector and from the user-menu
                "Add organization" affordance. */}
            <Route path="/welcome" element={<OnboardingWizard />} />
            <Route path="/welcome/mode" element={<WorkspaceModePickerPage />} />
          </Route>
          {/* Every other route lives behind the AuthGate. Unauthenticated
              users get redirected to /login with state.from so they
              bounce back to where they were going after sign-in. */}
          <Route element={<AuthGate />}>

          {/* Org-scope routes — slim shell with NO sidebar. The new `/`
              shows the project list ONLY (per the IA restructure plan).
              Settings + Admin live here too; they're not project tools. */}
          <Route element={<OrgShell />}>
            {/* `/` is now the Command Center — greeting, stat tiles,
                contextual AI suggestion card (NOT a chatbot), quick
                actions, recent activity, recent-projects rail. The
                project grid moved to `/projects` so it's still
                reachable from the rail's "View all" link and from
                in-product navigation. */}
            <Route index element={<CommandCenter />} />
            <Route path="projects" element={<OrgHome />} />
            <Route path="settings" element={<SettingsPortal />} />
            <Route path="admin" element={<AdminPortal />} />
          </Route>

          {/* Project-scope routes — `/p/:projectId/*`. ProjectGate
              resolves the id against the projects store; unknown ids
              bounce to `/`. ProjectShell (SidebarLayout) renders the
              module sidebar inside the scope. */}
          <Route path="p/:projectId" element={<ProjectGate />}>
            <Route element={<SidebarLayout />}>
              {/* Default landing in scope = the project workspace (the
                  former `/` AIWorkspace). Will become a richer
                  ProjectOverview in a later polish pass. */}
              <Route index element={<AIWorkspace />} />

              {/* Module surfaces — same components, now project-scoped. */}
              <Route path="architecture" element={<ArchitectureStudio />} />
              <Route path="code-quality" element={<CodeQuality />} />
              <Route path="infrastructure" element={<InfrastructureComposer />} />
              <Route path="pipelines" element={<PipelineStudio />} />
              <Route path="gitops" element={<GitOpsHub />} />
              <Route path="operations" element={<Operations />} />
              <Route path="cloud-assessment" element={<CloudAssessment />} />
              <Route path="matrix-ai" element={<MatrixAI />} />
              <Route path="approvals" element={<ApprovalInbox />} />
              <Route path="deployments" element={<DeploymentsPage />} />
              {/* /security folded into /governance 2026-06-30 — the Policy
                  Studio's "Runtime Gate" tab is what the old Security page
                  was. Route preserved as a redirect so bookmarks survive. */}
              <Route path="security" element={<Navigate to="../governance" replace />} />
              <Route path="cost" element={<CostOptimization />} />
              <Route path="observability" element={<Observability />} />
              <Route path="docs" element={<Documentation />} />
              <Route path="overview" element={<OverviewDashboard />} />
              {/* Retired routes — bounce stragglers back to the project
                  workspace instead of a 404. Covers ex-Kubernetes,
                  ex-FinOps, and the seven 2026-05-31 retirements
                  (Modernization · Catalog · Templates · Knowledge ·
                  Security Governance · Agent Control Tower · IT
                  Management). The Overview route is live above
                  (Mission Control). */}
              <Route path="kubernetes" element={<Navigate to="" replace />} />
              <Route path="finops" element={<Navigate to="" replace />} />
              <Route path="governance" element={<Governance />} />
              <Route path="agents" element={<Navigate to="" replace />} />
              <Route path="modernize" element={<Navigate to="" replace />} />
              <Route path="templates" element={<Navigate to="" replace />} />
              <Route path="catalog" element={<Navigate to="" replace />} />
              <Route path="knowledge" element={<Navigate to="" replace />} />
              <Route path="it-management" element={<Navigate to="" replace />} />

              {/* Registry-driven placeholders for scaffolded modules. */}
              {SCAFFOLD_MODULES.map((m) => (
                <Route key={m.id} path={m.route.replace(/^\//, "")} element={<ModulePlaceholder def={m} />} />
              ))}
            </Route>
          </Route>

          {/* Legacy flat-route redirects — pre-Commit-3 bookmarks +
              in-product navigate("/architecture") calls survive by
              routing to /p/:lastVisited/<route>. If no last project
              is known, LegacyRedirect bounces to `/`. Only the
              currently-live modules get redirects; retired modules
              fall through to the catch-all home below. */}
          <Route path="workspace" element={<Navigate to="/" replace />} />
          <Route path="architecture" element={<LegacyRedirect to="architecture" />} />
          <Route path="code-quality" element={<LegacyRedirect to="code-quality" />} />
          <Route path="infrastructure" element={<LegacyRedirect to="infrastructure" />} />
          <Route path="pipelines" element={<LegacyRedirect to="pipelines" />} />
          <Route path="gitops" element={<LegacyRedirect to="gitops" />} />
          <Route path="operations" element={<LegacyRedirect to="operations" />} />
          <Route path="cloud-assessment" element={<LegacyRedirect to="cloud-assessment" />} />
          <Route path="matrix-ai" element={<LegacyRedirect to="matrix-ai" />} />
          <Route path="cost" element={<LegacyRedirect to="cost" />} />
          <Route path="observability" element={<LegacyRedirect to="observability" />} />
          <Route path="docs" element={<LegacyRedirect to="docs" />} />
          {/* Retired modules — flat redirects bounce to the home (the
              Command Center). The 7 modules retired 2026-05-31
              (governance / agents / modernize / templates / catalog /
              knowledge / it-management) AND the legacy kubernetes /
              finops all fall through here. Mismatch with the
              project-scope retired routes above (those go to the
              workspace) is deliberate: flat routes mean "no project
              context yet," so home is the right landing. */}
          <Route path="overview" element={<Navigate to="/" replace />} />
          <Route path="kubernetes" element={<Navigate to="/" replace />} />
          <Route path="finops" element={<Navigate to="/" replace />} />
          <Route path="governance" element={<LegacyRedirect to="governance" />} />
          <Route path="agents" element={<Navigate to="/" replace />} />
          <Route path="modernize" element={<Navigate to="/" replace />} />
          <Route path="templates" element={<Navigate to="/" replace />} />
          <Route path="catalog" element={<Navigate to="/" replace />} />
          <Route path="knowledge" element={<Navigate to="/" replace />} />
          <Route path="it-management" element={<Navigate to="/" replace />} />
          <Route path="modules/finops" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </ToastProvider>
    </ErrorBoundary>
  </StrictMode>
);
