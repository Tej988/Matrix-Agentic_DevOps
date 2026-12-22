import { useState } from "react";
import {
  ShieldCheck, LayoutDashboard, Building2, Users, KeyRound, Bot, ScrollText, Plug, CreditCard,
  Check, Plus, Lock, Activity,
} from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { useToast } from "../../components/ui/toast";
import { ModuleShell, type ShellSection } from "../_shared/ModuleShell";
import {
  ROLES, RESOURCES, ACTIONS, PERMISSIONS, USERS, AI_GOVERNANCE, AUDIT, TOKENS, BILLING, ORGS,
} from "./admin-data";

type Section = "dashboard" | "organizations" | "users" | "roles" | "ai-governance" | "audit" | "api-access" | "billing";

export default function AdminPortal() {
  const [active, setActive] = useState<Section>("dashboard");
  const sections: ShellSection[] = [
    { id: "dashboard", label: "Dashboard", icon: LayoutDashboard, group: "Overview" },
    { id: "organizations", label: "Organizations", icon: Building2, badge: ORGS.length, group: "Tenancy" },
    { id: "users", label: "Users", icon: Users, badge: USERS.length, group: "Tenancy" },
    { id: "roles", label: "Roles & Permissions", icon: KeyRound, badge: ROLES.length, group: "Access" },
    { id: "ai-governance", label: "AI Governance", icon: Bot, badge: AI_GOVERNANCE.length, group: "Access" },
    { id: "audit", label: "Audit Log", icon: ScrollText, group: "Compliance" },
    { id: "api-access", label: "API Access", icon: Plug, badge: TOKENS.length, group: "Compliance" },
    { id: "billing", label: "Billing", icon: CreditCard, group: "Compliance" },
  ];
  return (
    <ModuleShell title="Identity & Admin" icon={ShieldCheck} sections={sections} active={active} onSelect={(s) => setActive(s as Section)}>
      <div className="mb-4">
        <h1 className="text-xl font-semibold tracking-tight">{sections.find((s) => s.id === active)?.label}</h1>
        <p className="text-muted-foreground text-sm mt-0.5">Zero-trust governance, RBAC/ABAC, multi-tenant isolation, and AI-aware authorization.</p>
      </div>
      {active === "dashboard" && <Dashboard />}
      {active === "organizations" && <Organizations />}
      {active === "users" && <UsersView />}
      {active === "roles" && <RolesView />}
      {active === "ai-governance" && <AiGovernance />}
      {active === "audit" && <AuditView />}
      {active === "api-access" && <ApiAccess />}
      {active === "billing" && <Billing />}
    </ModuleShell>
  );
}

function Dashboard() {
  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Tile label="Active users" value="75" icon={Users} />
        <Tile label="Organizations" value={String(ORGS.length)} icon={Building2} />
        <Tile label="Policy violations" value="2" tone="warning" icon={ShieldCheck} />
        <Tile label="API usage" value="84%" icon={Plug} />
      </div>
      <div className="grid lg:grid-cols-2 gap-4">
        <Card><CardContent className="p-4"><div className="text-xs uppercase tracking-wider text-muted-foreground mb-3 inline-flex items-center gap-1.5"><Activity className="h-3.5 w-3.5" /> Recent activity</div>
          <div className="flex flex-col gap-2">{AUDIT.slice(0, 5).map((a, i) => <div key={i} className="flex items-center gap-2.5 text-sm"><span className="text-[10px] text-muted-foreground tabular-nums w-9 shrink-0">{a.t}</span><span className="font-mono text-[11px] text-muted-foreground truncate">{a.action}</span><span className="text-muted-foreground truncate">· {a.user}</span></div>)}</div>
        </CardContent></Card>
        <Card><CardContent className="p-4"><div className="text-xs uppercase tracking-wider text-muted-foreground mb-3 inline-flex items-center gap-1.5"><Bot className="h-3.5 w-3.5 text-status-purple" /> AI governance</div>
          <div className="flex flex-col gap-2">{AI_GOVERNANCE.slice(0, 4).map((r) => <div key={r.id} className="flex items-center justify-between gap-2 text-sm"><span className="truncate">{r.rule}</span><Badge variant={(r.approval === "blocked" ? "fail" : r.approval === "none" ? "pass" : "warning") as "fail" | "pass" | "warning"} className="text-[10px] shrink-0">{r.approval}</Badge></div>)}</div>
        </CardContent></Card>
      </div>
    </div>
  );
}

function Organizations() {
  return (
    <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">{ORGS.map((o) => (
      <Card key={o.name}><CardContent className="p-4 flex flex-col gap-2">
        <div className="flex items-center gap-2"><Building2 className="h-4 w-4 text-status-purple" /><span className="font-medium text-sm">{o.name}</span></div>
        <div className="text-xs text-muted-foreground space-y-1"><Row k="Workspaces" v={String(o.workspaces)} /><Row k="Users" v={String(o.users)} /><Row k="SSO" v={o.sso} /><Row k="Plan" v={o.plan} /></div>
      </CardContent></Card>
    ))}</div>
  );
}

function UsersView() {
  const toast = useToast();
  return (
    <div className="flex flex-col gap-3">
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => toast.push({ kind: "info", title: "Invite user", body: "SSO/SCIM provisioning (coming soon)." })}><Plus className="h-3.5 w-3.5" /> Invite user</Button></div>
      <Card><CardContent className="p-0"><table className="w-full text-sm">
        <thead className="text-[10px] uppercase tracking-wider text-muted-foreground"><tr><th className="text-left font-medium px-4 py-2">User</th><th className="text-left font-medium px-4 py-2">Role</th><th className="text-left font-medium px-4 py-2">Status</th><th className="text-left font-medium px-4 py-2">MFA</th><th className="text-left font-medium px-4 py-2">Last login</th></tr></thead>
        <tbody>{USERS.map((u) => (<tr key={u.email} className="border-t border-border/60 hover:bg-secondary/20"><td className="px-4 py-2"><div className="font-medium">{u.name}</div><div className="text-[11px] text-muted-foreground">{u.email}</div></td><td className="px-4 py-2 text-muted-foreground">{u.role}</td><td className="px-4 py-2"><Badge variant={(u.status === "active" ? "pass" : u.status === "invited" ? "info" : "warning") as "pass" | "info" | "warning"} className="text-[10px]">{u.status}</Badge></td><td className="px-4 py-2">{u.mfa ? <Check className="h-4 w-4 text-status-pass" /> : <Lock className="h-4 w-4 text-status-warning" />}</td><td className="px-4 py-2 text-muted-foreground">{u.lastLogin}</td></tr>))}</tbody>
      </table></CardContent></Card>
    </div>
  );
}

function RolesView() {
  const [roleKey, setRoleKey] = useState(ROLES[0].key);
  const perms = PERMISSIONS[roleKey] ?? {};
  return (
    <div className="grid lg:grid-cols-[260px,1fr] gap-4">
      <div className="flex flex-col gap-1.5">
        {ROLES.map((r) => (
          <button key={r.key} onClick={() => setRoleKey(r.key)} className={`text-left rounded-md border p-2.5 transition-colors ${r.key === roleKey ? "border-status-purple/40 bg-status-purple/5" : "border-border hover:border-foreground/20"}`}>
            <div className="flex items-center justify-between"><span className="text-sm font-medium">{r.name}</span><span className="text-[10px] text-muted-foreground">{r.users}</span></div>
            <div className="text-[11px] text-muted-foreground leading-snug mt-0.5">{r.scope}</div>
          </button>
        ))}
        <Button variant="ghost" size="sm" className="mt-1"><Plus className="h-3.5 w-3.5" /> Custom role</Button>
      </div>
      <Card><CardContent className="p-0 overflow-auto">
        <table className="w-full text-xs">
          <thead className="bg-secondary/40 text-[10px] uppercase tracking-wider text-muted-foreground"><tr><th className="text-left font-medium px-3 py-2 sticky left-0 bg-secondary/40">Resource</th>{ACTIONS.map((a) => <th key={a} className="font-medium px-2 py-2 text-center">{a}</th>)}</tr></thead>
          <tbody>{RESOURCES.map((res) => (
            <tr key={res} className="border-t border-border/60"><td className="px-3 py-1.5 font-medium capitalize sticky left-0 bg-card">{res}</td>{ACTIONS.map((a) => <td key={a} className="px-2 py-1.5 text-center">{(perms[res] ?? []).includes(a) ? <Check className="h-3.5 w-3.5 text-status-pass mx-auto" /> : <span className="text-muted-foreground/30">·</span>}</td>)}</tr>
          ))}</tbody>
        </table>
      </CardContent></Card>
    </div>
  );
}

function AiGovernance() {
  const toast = useToast();
  const [rules, setRules] = useState(AI_GOVERNANCE);
  const toggle = (id: string) => { setRules((rs) => rs.map((r) => r.id === id ? { ...r, enabled: !r.enabled } : r)); toast.push({ kind: "info", title: "AI rule updated" }); };
  return (
    <div className="flex flex-col gap-2">
      <Card tone="brand"><CardContent className="p-4 text-xs text-muted-foreground inline-flex items-start gap-2"><Bot className="h-4 w-4 text-status-purple mt-0.5 shrink-0" /><span><span className="text-foreground font-medium">AI is permission-aware.</span> These rules gate what every agent may generate, deploy, or remediate — per environment, with human approval where required.</span></CardContent></Card>
      {rules.map((r) => (
        <Card key={r.id}><CardContent className="p-3.5 flex items-center justify-between gap-3">
          <div className="min-w-0"><div className="text-sm font-medium">{r.rule}</div><div className="text-[11px] text-muted-foreground">env: {r.env} · approval: <span className={r.approval === "blocked" ? "text-status-fail" : r.approval === "none" ? "text-status-pass" : "text-status-warning"}>{r.approval}</span></div></div>
          <button onClick={() => toggle(r.id)} className={`text-[10px] px-2 py-0.5 rounded-full shrink-0 ${r.enabled ? "bg-status-pass/15 text-status-pass" : "bg-secondary text-muted-foreground"}`}>{r.enabled ? "enforced" : "off"}</button>
        </CardContent></Card>
      ))}
    </div>
  );
}

function AuditView() {
  return (
    <Card><CardContent className="p-0"><table className="w-full text-sm">
      <thead className="text-[10px] uppercase tracking-wider text-muted-foreground"><tr><th className="text-left font-medium px-4 py-2">Time</th><th className="text-left font-medium px-4 py-2">User</th><th className="text-left font-medium px-4 py-2">Action</th><th className="text-left font-medium px-4 py-2">Resource</th><th className="text-left font-medium px-4 py-2">IP</th></tr></thead>
      <tbody>{AUDIT.map((a, i) => (<tr key={i} className="border-t border-border/60 hover:bg-secondary/20"><td className="px-4 py-2 tabular-nums text-muted-foreground">{a.t}</td><td className="px-4 py-2">{a.user}</td><td className="px-4 py-2 font-mono text-[11px]">{a.action}</td><td className="px-4 py-2 text-muted-foreground">{a.resource}</td><td className="px-4 py-2 text-muted-foreground">{a.ip}</td></tr>))}</tbody>
    </table></CardContent></Card>
  );
}

function ApiAccess() {
  const toast = useToast();
  return (
    <div className="flex flex-col gap-3">
      <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => toast.push({ kind: "success", title: "Token created", body: "Copy it now — it won't be shown again (mock)." })}><Plus className="h-3.5 w-3.5" /> New token</Button></div>
      <Card><CardContent className="p-0"><table className="w-full text-sm">
        <thead className="text-[10px] uppercase tracking-wider text-muted-foreground"><tr><th className="text-left font-medium px-4 py-2">Name</th><th className="text-left font-medium px-4 py-2">Type</th><th className="text-left font-medium px-4 py-2">Scopes</th><th className="text-left font-medium px-4 py-2">Last used</th></tr></thead>
        <tbody>{TOKENS.map((t) => (<tr key={t.name} className="border-t border-border/60 hover:bg-secondary/20"><td className="px-4 py-2 font-medium">{t.name}</td><td className="px-4 py-2 text-muted-foreground">{t.type}</td><td className="px-4 py-2 font-mono text-[11px] text-muted-foreground">{t.scopes}</td><td className="px-4 py-2 text-muted-foreground">{t.lastUsed}</td></tr>))}</tbody>
      </table></CardContent></Card>
    </div>
  );
}

function Billing() {
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Tile label="Plan" value={BILLING.plan} icon={CreditCard} />
        <Tile label="Seats" value={BILLING.seats} icon={Users} />
        <Tile label="AI spend" value={BILLING.aiSpend} icon={Bot} />
        <Tile label="Deployments" value={BILLING.deployments} icon={Activity} />
      </div>
      <Card><CardContent className="p-4"><div className="text-xs uppercase tracking-wider text-muted-foreground mb-3">Usage this period · renews {BILLING.renews}</div>
        <div className="flex flex-col gap-3">{BILLING.usage.map((u) => (
          <div key={u.label}><div className="flex items-center justify-between text-xs mb-1"><span>{u.label}</span><span className="tabular-nums text-muted-foreground">{u.value}% of {u.of}</span></div><div className="h-1.5 rounded-full bg-secondary overflow-hidden"><div className={`h-full ${u.value >= 85 ? "bg-status-warning" : "bg-status-purple/60"}`} style={{ width: `${u.value}%` }} /></div></div>
        ))}</div>
      </CardContent></Card>
    </div>
  );
}

function Tile({ label, value, tone, icon: Icon }: { label: string; value: string; tone?: "pass" | "warning"; icon: React.ComponentType<{ className?: string }> }) {
  return <Card><CardContent className="p-4"><div className="flex items-center justify-between"><div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div><Icon className="h-3.5 w-3.5 text-muted-foreground" /></div><div className={`text-2xl font-semibold tabular-nums mt-1 ${tone === "warning" ? "text-status-warning" : tone === "pass" ? "text-status-pass" : ""}`}>{value}</div></CardContent></Card>;
}
function Row({ k, v }: { k: string; v: string }) { return <div className="flex items-center justify-between gap-3"><span className="text-muted-foreground">{k}</span><span className="font-medium text-right truncate">{v}</span></div>; }
