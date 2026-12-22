// App-level account & organization settings (Brainboard-style). Left sub-nav of
// scopes (Account, Organization, Billing, Members, Teams, Projects, Roles,
// Integrations, Support); the Account view shows the profile, recent
// architectures, and the user's teams/projects — all derived from the live
// project store. Access scopes (Members/Roles) link into Identity & Admin where
// the real RBAC model lives, rather than duplicating it.
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  User, Building2, CreditCard, Users, UsersRound, FolderGit2, ShieldCheck,
  Plug, LifeBuoy, Network, Pencil, ShieldAlert, ShieldCheck as Shield2, ArrowRight, Bot,
} from "lucide-react";
import { ModuleShell, type ShellSection } from "../_shared/ModuleShell";
import { Button } from "../../components/ui/button";
import { useProjects, setActiveArch, useProjectPath, CLOUD_META, type Project } from "../../lib/projects";
import { getProviders, type ProviderStatus } from "../../lib/api/gitops";
import {
  deleteConnection, getConnectionPrefill, listConnections, testConnection, updateConnection,
  type ConnectionInfo, type ConnectionDraft, type CloudKind,
} from "../../lib/api/cloud-connections";
import { CloudConnectionModal } from "../_shared/CloudConnectionModal";
import { useToast } from "../../components/ui/toast";
import { Trash2, RefreshCw, Cloud as CloudIcon, Plus, KeyRound, Pencil as PencilIcon, X } from "lucide-react";
import { MatrixCat, type CatMood } from "../../components/ui/matrix-cat";
import {
  CURRENT_USER, CURRENT_ORG, CURRENT_TEAM, initials, accountStats,
  recentArchitectures, relativeTime, formatDate, type RecentArch,
} from "./account-data";

const SECTIONS: ShellSection[] = [
  { id: "account", label: "Account", icon: User, group: "Personal" },
  { id: "organization", label: "Organization", icon: Building2, group: "Organization" },
  { id: "billing", label: "Billing", icon: CreditCard, group: "Organization" },
  { id: "members", label: "Members", icon: Users, group: "Access" },
  { id: "teams", label: "Teams", icon: UsersRound, group: "Access" },
  { id: "roles", label: "Roles", icon: ShieldCheck, group: "Access" },
  { id: "projects", label: "Projects", icon: FolderGit2, group: "Workspace" },
  { id: "integrations", label: "Integrations", icon: Plug, group: "Platform" },
  { id: "support", label: "Support", icon: LifeBuoy, group: "Platform" },
];

export default function SettingsPortal() {
  const [active, setActive] = useState("account");
  const projects = useProjects();
  const navigate = useNavigate();
  const stats = accountStats(projects);

  const sections = SECTIONS.map((s) =>
    s.id === "projects" ? { ...s, badge: stats.projects } : s.id === "members" ? { ...s, badge: 1 } : s
  );

  const openArch = (a: RecentArch) => {
    setActiveArch(a.projectId, a.environmentId, a.architectureId);
    // Settings is org-scope (no :projectId in URL). Use the project
    // id we just set as active so the destination is exact.
    navigate(`/p/${a.projectId}/architecture`);
  };

  return (
    <ModuleShell title="Settings" icon={User} sections={sections} active={active} onSelect={setActive}>
      {active === "account" && <AccountView projects={projects} stats={stats} onOpenArch={openArch} />}
      {active === "organization" && <OrganizationView />}
      {active === "billing" && <BillingView />}
      {active === "members" && <MembersView />}
      {active === "teams" && <TeamsView projects={projects} onOpenArch={openArch} />}
      {active === "roles" && <RolesView />}
      {active === "projects" && <ProjectsView projects={projects} navigate={navigate} />}
      {active === "integrations" && <IntegrationsView />}
      {active === "support" && <SupportView />}
    </ModuleShell>
  );
}

// ── Shared bits ──────────────────────────────────────────────────────────────
function Head({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="mb-6">
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="text-sm text-muted-foreground mt-1">{subtitle}</p>
    </div>
  );
}
function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <div className={`rounded-xl border border-border bg-card p-5 ${className}`}>{children}</div>;
}
function CloudChip({ cloud }: { cloud: Project["cloud"] }) {
  const m = CLOUD_META[cloud];
  return (
    <span className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded"
      style={{ background: `${m.color}1a`, color: m.color }}>{m.label}</span>
  );
}

// ── Account ──────────────────────────────────────────────────────────────────
function AccountView({ projects, stats, onOpenArch }: {
  projects: Project[]; stats: ReturnType<typeof accountStats>; onOpenArch: (a: RecentArch) => void;
}) {
  const recent = recentArchitectures(projects);
  return (
    <div className="max-w-5xl">
      <Head title="Profile" subtitle="Manage your profile information." />

      {/* Profile card */}
      <Card className="flex items-start gap-4">
        <div className="h-16 w-16 rounded-full bg-status-purple/15 text-status-purple flex items-center justify-center text-xl font-semibold shrink-0">
          {initials(CURRENT_USER.name)}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-lg font-semibold">{CURRENT_USER.name}</h2>
            <span className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded bg-status-purple/15 text-status-purple">{CURRENT_USER.role}</span>
            <span className={`inline-flex items-center gap-1 text-xs ${CURRENT_USER.twoFactor ? "text-status-pass" : "text-status-warning"}`}>
              {CURRENT_USER.twoFactor ? <Shield2 className="h-3.5 w-3.5" /> : <ShieldAlert className="h-3.5 w-3.5" />}
              {CURRENT_USER.twoFactor ? "2FA enabled" : "2FA disabled"}
            </span>
          </div>
          <div className="text-sm text-muted-foreground mt-0.5">{CURRENT_USER.email}</div>
          <div className="text-xs text-muted-foreground mt-1">
            {stats.teams} team{stats.teams !== 1 ? "s" : ""} · {stats.projects} project{stats.projects !== 1 ? "s" : ""} · {stats.architectures} architecture{stats.architectures !== 1 ? "s" : ""} · Member since {formatDate(CURRENT_USER.memberSince)}
          </div>
        </div>
        <Button variant="outline" size="sm"><Pencil className="h-3.5 w-3.5" /> Edit info</Button>
      </Card>

      {/* Recent architectures */}
      <h3 className="text-base font-semibold mt-8 mb-3">Your recent architectures</h3>
      {recent.length === 0 ? (
        <Card className="text-sm text-muted-foreground">
          No architectures yet. <Link to="/" className="text-status-purple hover:underline">Create a project</Link> to get started.
        </Card>
      ) : (
        <div className="grid sm:grid-cols-2 gap-4">
          {recent.map((a) => (
            <button key={a.architectureId} onClick={() => onOpenArch(a)}
              className="text-left rounded-xl border border-border bg-card p-5 hover:border-status-purple/50 hover:shadow-sm transition-all group">
              <div className="flex items-center gap-2">
                <span className="h-8 w-8 rounded-md bg-status-purple/10 text-status-purple flex items-center justify-center shrink-0">
                  <Network className="h-4 w-4" />
                </span>
                <span className="font-medium truncate">{a.name}</span>
                <CloudChip cloud={a.cloud} />
                <ArrowRight className="h-4 w-4 text-muted-foreground ml-auto opacity-0 group-hover:opacity-100 transition-opacity" />
              </div>
              <p className="text-sm text-muted-foreground mt-3 line-clamp-2">{a.description}</p>
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground mt-4">
                <FolderGit2 className="h-3.5 w-3.5" /> {a.projectName} <span className="text-muted-foreground/50">/</span> {a.environmentName}
              </div>
              <div className="text-xs text-muted-foreground/80 mt-1">Last updated {relativeTime(a.updatedAt)}</div>
            </button>
          ))}
        </div>
      )}

      {/* Teams & projects */}
      <h3 className="text-base font-semibold mt-8 mb-3">Your teams and projects</h3>
      <Card>
        <span className="inline-flex items-center text-sm font-medium px-2.5 py-1 rounded-md bg-status-purple/10 text-status-purple">{CURRENT_TEAM}</span>
        <div className="text-xs uppercase tracking-wider text-muted-foreground mt-4 mb-2">Projects</div>
        {projects.length === 0 ? (
          <div className="text-sm text-muted-foreground">No projects yet.</div>
        ) : (
          <ul className="divide-y divide-border">
            {projects.map((p) => (
              <li key={p.id} className="flex items-center gap-2 py-2.5">
                <FolderGit2 className="h-4 w-4 text-muted-foreground shrink-0" />
                <span className="text-sm flex-1 truncate">{p.name}</span>
                <CloudChip cloud={p.cloud} />
                <span className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded border border-border text-muted-foreground">ADMIN</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

// ── Organization ─────────────────────────────────────────────────────────────
function OrganizationView() {
  return (
    <div className="max-w-3xl">
      <Head title="Organization" subtitle="Your organization profile and workspace defaults." />
      <Card>
        <div className="flex items-center gap-3">
          <span className="h-12 w-12 rounded-md bg-status-purple/15 text-status-purple flex items-center justify-center font-semibold">{initials(CURRENT_ORG.name)}</span>
          <div>
            <div className="font-semibold">{CURRENT_ORG.name} · {CURRENT_ORG.scope}</div>
            <div className="text-xs text-muted-foreground">Plan: {CURRENT_ORG.plan}</div>
          </div>
        </div>
        <div className="grid sm:grid-cols-2 gap-4 mt-5 text-sm">
          <Field label="Default cloud" value="Azure" />
          <Field label="Default IaC" value="Terraform" />
          <Field label="Data residency" value="Customer-selected per project" />
          <Field label="SSO" value="Not configured (roadmap)" />
        </div>
      </Card>
    </div>
  );
}
function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="mt-0.5">{value}</div>
    </div>
  );
}

// ── Billing ──────────────────────────────────────────────────────────────────
function BillingView() {
  return (
    <div className="max-w-3xl">
      <Head title="Billing" subtitle="Your plan and usage." />
      <Card>
        <div className="flex items-center justify-between">
          <div>
            <div className="font-semibold">{CURRENT_ORG.plan} plan</div>
            <div className="text-xs text-muted-foreground mt-0.5">Internal workspace · unlimited projects & architectures</div>
          </div>
          <Link to="/admin"><Button variant="outline" size="sm">Manage in Admin <ArrowRight className="h-3.5 w-3.5" /></Button></Link>
        </div>
      </Card>
      <p className="text-xs text-muted-foreground mt-3">Usage metering & seat billing arrive with the commercial GA (roadmap P3).</p>
    </div>
  );
}

// ── Members / Roles (defer to Admin) ─────────────────────────────────────────
function MembersView() {
  return (
    <div className="max-w-3xl">
      <Head title="Members" subtitle="People with access to this workspace." />
      <Card className="flex items-center gap-4">
        <div className="h-11 w-11 rounded-full bg-status-purple/15 text-status-purple flex items-center justify-center font-semibold">{initials(CURRENT_USER.name)}</div>
        <div className="flex-1">
          <div className="text-sm font-medium">{CURRENT_USER.name}</div>
          <div className="text-xs text-muted-foreground">{CURRENT_USER.email}</div>
        </div>
        <span className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded bg-status-purple/15 text-status-purple">{CURRENT_USER.role}</span>
      </Card>
      <Card className="mt-4 flex items-center justify-between">
        <div className="text-sm text-muted-foreground">Invite teammates and manage permissions in Identity &amp; Admin.</div>
        <Link to="/admin"><Button variant="outline" size="sm">Open Admin <ArrowRight className="h-3.5 w-3.5" /></Button></Link>
      </Card>
    </div>
  );
}
function RolesView() {
  return (
    <div className="max-w-3xl">
      <Head title="Roles" subtitle="Role-based access control (RBAC/ABAC)." />
      <Card className="flex items-center justify-between">
        <div className="text-sm text-muted-foreground">Roles, permissions, and policy packs are managed in Identity &amp; Admin.</div>
        <Link to="/admin"><Button variant="outline" size="sm"><ShieldCheck className="h-3.5 w-3.5" /> Open Admin</Button></Link>
      </Card>
    </div>
  );
}

// ── Teams ────────────────────────────────────────────────────────────────────
function TeamsView({ projects }: { projects: Project[]; onOpenArch: (a: RecentArch) => void }) {
  return (
    <div className="max-w-3xl">
      <Head title="Teams" subtitle="Teams group members and the projects they own." />
      <Card>
        <span className="inline-flex items-center text-sm font-medium px-2.5 py-1 rounded-md bg-status-purple/10 text-status-purple">{CURRENT_TEAM}</span>
        <div className="text-xs text-muted-foreground mt-2">1 member · {projects.length} project{projects.length !== 1 ? "s" : ""}</div>
      </Card>
    </div>
  );
}

// ── Projects ─────────────────────────────────────────────────────────────────
function ProjectsView({ projects, navigate }: { projects: Project[]; navigate: (to: string) => void }) {
  return (
    <div className="max-w-4xl">
      <Head title="Projects" subtitle="All projects in this workspace." />
      {projects.length === 0 ? (
        <Card className="text-sm text-muted-foreground">
          No projects yet. <Link to="/" className="text-status-purple hover:underline">Create one</Link>.
        </Card>
      ) : (
        <div className="grid sm:grid-cols-2 gap-4">
          {projects.map((p) => {
            const archCount = p.environments.reduce((s, e) => s + e.architectures.length, 0);
            return (
              <Card key={p.id}>
                <div className="flex items-center gap-2">
                  <FolderGit2 className="h-4 w-4 text-status-purple" />
                  <span className="font-medium truncate flex-1">{p.name}</span>
                  <CloudChip cloud={p.cloud} />
                </div>
                <div className="text-xs text-muted-foreground mt-2">
                  {p.environments.length} environment{p.environments.length !== 1 ? "s" : ""} · {archCount} architecture{archCount !== 1 ? "s" : ""}
                </div>
                <div className="text-xs text-muted-foreground/80 mt-1">Updated {relativeTime(p.updatedAt)}</div>
                <Button variant="outline" size="sm" className="mt-3" onClick={() => navigate("/")}>Open in Projects <ArrowRight className="h-3.5 w-3.5" /></Button>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Integrations ─────────────────────────────────────────────────────────────
function IntegrationsView() {
  const pp = useProjectPath();
  const toast = useToast();
  const [providers, setProviders] = useState<ProviderStatus[] | null>(null);
  const [connections, setConnections] = useState<ConnectionInfo[] | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  // Which connection (if any) is currently in the edit-secret modal.
  const [editing, setEditing] = useState<ConnectionInfo | null>(null);
  // Drives the cat's mood — bumps to "happy" briefly after a successful
  // test or save, then settles back to its baseline.
  const [catMood, setCatMood] = useState<CatMood>("idle");

  const refreshConnections = () => {
    listConnections()
      .then(setConnections)
      .catch(() => setConnections([]));
  };

  useEffect(() => {
    getProviders().then(setProviders).catch(() => setProviders([]));
    refreshConnections();
  }, []);

  const purr = () => {
    setCatMood("happy");
    setTimeout(() => setCatMood("idle"), 1500);
  };

  const onTest = async (id: string) => {
    setBusy(id);
    try {
      const result = await testConnection(id);
      toast.push({
        kind: result.ok ? "success" : "error",
        title: result.ok ? "Connection works" : "Connection failed",
        body: result.detail || result.scope_summary || "",
      });
      if (result.ok) purr();
      refreshConnections();
    } catch (err) {
      toast.push({ kind: "error", title: "Test failed", body: String(err) });
    } finally {
      setBusy(null);
    }
  };

  const onDelete = async (c: ConnectionInfo) => {
    if (!confirm(`Delete connection "${c.label}"? You'll need to re-paste credentials to use this cloud again.`)) {
      return;
    }
    setBusy(c.id);
    try {
      await deleteConnection(c.id);
      toast.push({ kind: "success", title: "Deleted", body: c.label });
      refreshConnections();
    } catch (err) {
      toast.push({ kind: "error", title: "Delete failed", body: String(err) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="max-w-3xl">
      <Head title="Integrations" subtitle="Cloud connections, Git providers, and the AI backend." />

      {/* Cloud connections (Azure / AWS) — the actual unblocker the
          Settings page was missing. Lists saved connections with status,
          test, and delete. Add/replace flows go through the existing
          CloudConnectionModal so credential capture stays consistent. */}
      <Card>
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <CloudIcon className="h-4 w-4 text-status-purple" />
            <span className="font-medium text-sm">Cloud connections</span>
            <span className="text-status-purple/80">
              <MatrixCat mood={catMood} size={32} />
            </span>
          </div>
          <button
            onClick={() => setModalOpen(true)}
            className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-md bg-primary text-primary-foreground hover:opacity-90"
          >
            <Plus className="h-3 w-3" /> Add connection
          </button>
        </div>
        {connections === null ? (
          <div className="text-sm text-muted-foreground">Loading…</div>
        ) : connections.length === 0 ? (
          <div className="flex flex-col items-center text-center py-6">
            <div className="text-status-purple/80">
              <MatrixCat mood="sad" size={88} caption="No connections — meow can't help yet." />
            </div>
            <div className="text-sm text-muted-foreground mt-3 max-w-sm">
              Click <b>Add connection</b> to paste an Azure Service Principal or AWS access key. I'll perk up once you do.
            </div>
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {connections.map((c) => {
              const isFailed = c.status === "auth_failed";
              const isReady = c.status === "connected" || c.status === "ready";
              const dotCls = isReady ? "bg-status-pass" : isFailed ? "bg-status-fail" : "bg-status-warning";
              const textCls = isReady ? "text-status-pass" : isFailed ? "text-status-fail" : "text-status-warning";
              return (
                <li key={c.id} className="flex items-center gap-3 py-3 text-sm">
                  <span className="text-[10px] uppercase font-mono px-1.5 py-0.5 rounded bg-secondary text-muted-foreground shrink-0">
                    {c.cloud}
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="font-medium truncate">{c.label}</div>
                    <div className="text-[11px] text-muted-foreground truncate">
                      {c.scope_summary || (isFailed ? "Auth failed — re-paste the client secret value (not the secret id)." : "—")}
                    </div>
                  </div>
                  <span className={`inline-flex items-center gap-1.5 text-xs ${textCls}`}>
                    <span className={`h-1.5 w-1.5 rounded-full ${dotCls}`} />
                    {c.status}
                  </span>
                  <button
                    onClick={() => onTest(c.id)}
                    disabled={busy === c.id}
                    className="p-1.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground disabled:opacity-50"
                    title="Test connection"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${busy === c.id ? "animate-spin" : ""}`} />
                  </button>
                  <button
                    onClick={() => setEditing(c)}
                    disabled={busy === c.id}
                    className="p-1.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground disabled:opacity-50"
                    title="Rotate credentials (edit secret)"
                  >
                    <PencilIcon className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => onDelete(c)}
                    disabled={busy === c.id}
                    className="p-1.5 rounded hover:bg-destructive/10 text-muted-foreground hover:text-destructive disabled:opacity-50"
                    title="Delete connection"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {connections && connections.some((c) => c.status === "auth_failed") && (
          <div className="mt-3 flex items-start gap-2 rounded-md border border-status-fail/30 bg-status-fail/5 px-3 py-2 text-[11px] text-status-fail">
            <KeyRound className="h-3.5 w-3.5 mt-0.5 shrink-0" />
            <div>
              A connection's auth has failed. The most common cause is pasting the client secret <b>ID</b> (a GUID) instead of the secret <b>value</b> (the opaque string Azure only shows once). Delete the failed row, click <b>Add connection</b>, and paste the secret <i>value</i> from <i>Azure Portal → App Registrations → Certificates & secrets</i>.
            </div>
          </div>
        )}
      </Card>

      <Card className="mt-4">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2"><FolderGit2 className="h-4 w-4 text-status-purple" /><span className="font-medium text-sm">Git providers</span></div>
          <Link to={pp("gitops")} className="text-xs text-status-purple hover:underline inline-flex items-center gap-1">Manage in GitOps <ArrowRight className="h-3 w-3" /></Link>
        </div>
        {providers === null ? (
          <div className="text-sm text-muted-foreground">Loading…</div>
        ) : providers.length === 0 ? (
          <div className="text-sm text-muted-foreground">No Git providers configured.</div>
        ) : (
          <ul className="divide-y divide-border">
            {providers.map((p) => (
              <li key={p.provider} className="flex items-center gap-2 py-2.5 text-sm">
                <span className="flex-1">{p.label}</span>
                <span className={`inline-flex items-center gap-1.5 text-xs ${p.configured ? "text-status-pass" : "text-muted-foreground"}`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${p.configured ? "bg-status-pass" : "bg-muted-foreground/40"}`} />
                  {p.configured ? "Connected" : "Not connected"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="mt-4">
        <div className="flex items-center gap-2 mb-3">
          <Bot className="h-4 w-4 text-status-purple" />
          <span className="font-medium text-sm">AI backend</span>
        </div>
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">Azure AI Foundry · gpt-4.1</span>
          <span className="inline-flex items-center gap-1.5 text-xs text-status-pass">
            <span className="h-1.5 w-1.5 rounded-full bg-status-pass" /> Connected
          </span>
        </div>
      </Card>

      <CloudConnectionModal
        open={modalOpen}
        onClose={() => { setModalOpen(false); refreshConnections(); }}
        onPick={() => { setModalOpen(false); refreshConnections(); }}
      />

      {editing && (
        <EditConnectionModal
          connection={editing}
          onClose={() => setEditing(null)}
          onSaved={(updated) => {
            setEditing(null);
            refreshConnections();
            purr();
            toast.push({
              kind: "success",
              title: "Credentials rotated",
              body: `${updated.label} → click Test to verify against Azure.`,
            });
          }}
        />
      )}
    </div>
  );
}


// ── Edit-connection modal ────────────────────────────────────────────────────
// Inline rotate-credentials flow. Pre-fills every non-secret field (tenant,
// client, sub, label) so the operator only types the NEW client secret value.
// On Save → PATCH /api/cloud-connect/connections/{id}, status resets to
// `draft` until user runs Test. AWS connections show the access-key fields
// instead of SP fields.

function EditConnectionModal({
  connection, onClose, onSaved,
}: {
  connection: ConnectionInfo;
  onClose: () => void;
  onSaved: (updated: ConnectionInfo) => void;
}) {
  const toast = useToast();
  const isAzure = connection.cloud === "azure";
  const [label, setLabel] = useState(connection.label);
  // Non-secret fields pre-fill from the backend's /edit-prefill endpoint
  // on open. The actual secret is never returned by the server, so it
  // stays blank — the user always re-pastes the new value.
  const [tenantId, setTenantId] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [subId, setSubId] = useState("");
  const [accessKey, setAccessKey] = useState("");
  const [accessSecret, setAccessSecret] = useState("");
  const [region, setRegion] = useState("");
  const [saving, setSaving] = useState(false);
  const [prefillLoading, setPrefillLoading] = useState(true);

  // Hydrate from the stored connection on mount so the user only has to
  // re-paste the secret. Tenant / client / sub stay stable across
  // secret rotations; not making the user re-type a 36-char GUID per
  // rotation is the actual UX win here.
  useEffect(() => {
    let alive = true;
    getConnectionPrefill(connection.id)
      .then((p) => {
        if (!alive) return;
        setLabel(p.label ?? connection.label);
        setTenantId(p.tenant_id ?? "");
        setClientId(p.client_id ?? "");
        setSubId(p.subscription_id ?? "");
        setAccessKey(p.access_key_id ?? "");
        setRegion(p.default_region ?? "");
      })
      .catch((err) => {
        if (!alive) return;
        toast.push({
          kind: "error",
          title: "Couldn't load saved values",
          body: String(err) + " — you can still rotate by re-typing every field.",
        });
      })
      .finally(() => { if (alive) setPrefillLoading(false); });
    return () => { alive = false; };
    // connection.id is the only stable input — re-running on label changes is a bug.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection.id]);

  // Detects the common "secret-id-instead-of-value" mistake so we can
  // warn inline before the user submits.
  const looksLikeGuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s.trim());
  const secretWarning = isAzure && clientSecret && looksLikeGuid(clientSecret)
    ? "That looks like the secret ID (a GUID). Azure needs the secret VALUE — the opaque string shown once at creation."
    : null;

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const draft: ConnectionDraft = isAzure
        ? {
            label: label.trim(),
            cloud: "azure" as CloudKind,
            auth: {
              kind: "azure_sp",
              tenant_id: tenantId.trim(),
              client_id: clientId.trim(),
              client_secret: clientSecret,
              subscription_id: subId.trim(),
            },
          }
        : {
            label: label.trim(),
            cloud: "aws" as CloudKind,
            auth: {
              kind: "aws_access_key",
              access_key_id: accessKey.trim(),
              secret_access_key: accessSecret,
              default_region: region.trim() || "us-east-1",
            },
          };
      const updated = await updateConnection(connection.id, draft);
      onSaved(updated);
    } catch (err) {
      toast.push({ kind: "error", title: "Save failed", body: String(err) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm p-4" onClick={onClose}>
      <div
        className="w-full max-w-md rounded-xl border border-border bg-card shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-status-purple" />
            <h3 className="text-sm font-semibold">Rotate credentials · {connection.label}</h3>
          </div>
          <button onClick={onClose} className="p-1 rounded hover:bg-accent text-muted-foreground" title="Close">
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={onSubmit} className="px-4 py-4 space-y-3 text-sm">
          <div className="text-xs text-muted-foreground">
            Re-enter the credentials for this connection. The new values overwrite the encrypted blob and status resets to <span className="font-mono">draft</span> until you click Test.
          </div>

          <EditField label="Label">
            <input
              className="w-full px-2.5 py-1.5 rounded border border-border bg-background text-sm"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
          </EditField>

          {isAzure ? (
            <>
              <EditField label="Tenant ID">
                <input
                  className="w-full px-2.5 py-1.5 rounded border border-border bg-background text-sm font-mono"
                  placeholder="e.g. e4e34038-..."
                  value={tenantId}
                  onChange={(e) => setTenantId(e.target.value)}
                  required
                />
              </EditField>
              <EditField label="Client (Application) ID">
                <input
                  className="w-full px-2.5 py-1.5 rounded border border-border bg-background text-sm font-mono"
                  placeholder="e.g. 246cfd43-..."
                  value={clientId}
                  onChange={(e) => setClientId(e.target.value)}
                  required
                />
              </EditField>
              <EditField
                label="Client secret VALUE"
                hint="The opaque string Azure shows ONCE at creation — not the secret ID (a GUID)."
              >
                <input
                  type="password"
                  className="w-full px-2.5 py-1.5 rounded border border-border bg-background text-sm"
                  placeholder="Paste the value (typically ~40 chars)…"
                  value={clientSecret}
                  onChange={(e) => setClientSecret(e.target.value)}
                  autoComplete="new-password"
                  required
                />
              </EditField>
              {secretWarning && (
                <div className="text-[11px] rounded-md border border-status-warning/40 bg-status-warning/5 px-2.5 py-1.5 text-status-warning">
                  ⚠ {secretWarning}
                </div>
              )}
              <EditField label="Subscription ID">
                <input
                  className="w-full px-2.5 py-1.5 rounded border border-border bg-background text-sm font-mono"
                  placeholder="e.g. 0d3ce63c-..."
                  value={subId}
                  onChange={(e) => setSubId(e.target.value)}
                  required
                />
              </EditField>
            </>
          ) : (
            <>
              <EditField label="Access key ID">
                <input
                  className="w-full px-2.5 py-1.5 rounded border border-border bg-background text-sm font-mono"
                  value={accessKey}
                  onChange={(e) => setAccessKey(e.target.value)}
                  required
                />
              </EditField>
              <EditField label="Secret access key">
                <input
                  type="password"
                  className="w-full px-2.5 py-1.5 rounded border border-border bg-background text-sm"
                  value={accessSecret}
                  onChange={(e) => setAccessSecret(e.target.value)}
                  autoComplete="new-password"
                  required
                />
              </EditField>
              <EditField label="Default region">
                <input
                  className="w-full px-2.5 py-1.5 rounded border border-border bg-background text-sm font-mono"
                  placeholder="us-east-1"
                  value={region}
                  onChange={(e) => setRegion(e.target.value)}
                />
              </EditField>
            </>
          )}

          <div className="flex items-center gap-2 pt-2">
            <button
              type="submit"
              disabled={saving || prefillLoading}
              className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-md bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {prefillLoading ? "Loading…" : saving ? "Saving…" : "Save & reset to draft"}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-md border border-border text-muted-foreground hover:bg-accent"
            >
              Cancel
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}


function EditField({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <div className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1">{label}</div>
      {children}
      {hint && <div className="text-[10.5px] text-muted-foreground mt-1">{hint}</div>}
    </label>
  );
}

// ── Support ──────────────────────────────────────────────────────────────────
function SupportView() {
  return (
    <div className="max-w-3xl">
      <Head title="Support" subtitle="Docs, status, and getting help." />
      <div className="grid sm:grid-cols-2 gap-4">
        <Card><div className="font-medium text-sm">Documentation</div><p className="text-xs text-muted-foreground mt-1">Guides for projects, architecture, pipelines, and GitOps.</p></Card>
        <Card><div className="font-medium text-sm">Status</div><p className="text-xs text-muted-foreground mt-1">All systems operational. AI backend connected.</p></Card>
        <Card><div className="font-medium text-sm">Contact</div><p className="text-xs text-muted-foreground mt-1">{CURRENT_USER.email}</p></Card>
        <Card><div className="font-medium text-sm">Quick tour</div><p className="text-xs text-muted-foreground mt-1">Open the in-app tour from the help icon in the top bar.</p></Card>
      </div>
    </div>
  );
}
