// Cloud Connections view — list/add/test/remove cloud credentials.
//
// Phase 1 scope: the form persists drafts (Azure SP + AWS access-key +
// AWS assume-role) and the Test button hits the backend probe. Phase 2
// swaps in the real cloud-SDK auth call without changing this UI.
//
// Secrets never round-trip the browser after submit — the server
// returns redacted ConnectionInfo objects only.
import { useEffect, useMemo, useState } from "react";
import {
  Plus, X, Cloud, ServerCog, AlertTriangle, CheckCircle2, Loader2, Trash2,
  Shield, RefreshCw, KeyRound, Building2,
} from "lucide-react";
import { Card, CardContent } from "../../../components/ui/card";
import { Button } from "../../../components/ui/button";
import { Badge } from "../../../components/ui/badge";
import { Input } from "../../../components/ui/input";
import { useToast } from "../../../components/ui/toast";
import {
  listConnections, createConnection, deleteConnection, testConnection,
} from "../../../lib/api/cloud-connect";
import type {
  ConnectionInfo, CloudKind, ConnectionDraft, AuthPayload, ConnectionStatus,
} from "../cloud-assessment-types";
import { EmptyState } from "../../../components/ui/empty-state";
import { useParams } from "react-router-dom";

const STATUS_TONE: Record<ConnectionStatus, { variant: "pass" | "warning" | "fail" | "outline"; label: string }> = {
  draft:         { variant: "outline", label: "Draft" },
  connected:     { variant: "pass",    label: "Connected" },
  auth_failed:   { variant: "fail",    label: "Auth failed" },
  scope_failed:  { variant: "warning", label: "Scope failed" },
  error:         { variant: "fail",    label: "Error" },
};

const CLOUD_BADGE: Record<CloudKind, { color: string; label: string }> = {
  azure: { color: "#0078d4", label: "Azure" },
  aws:   { color: "#ff9900", label: "AWS" },
};

export function ConnectionsView() {
  const toast = useToast();
  // Cloud Assessment now scopes its data per project (founder direction
  // 2026-05-29). The projectId comes from the URL; this view always
  // renders under /p/:projectId/cloud-assessment so the param is
  // guaranteed by ProjectGate upstream.
  const { projectId = "" } = useParams<{ projectId: string }>();
  const [connections, setConnections] = useState<ConnectionInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState<CloudKind | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);

  const refresh = async () => {
    setLoading(true);
    try {
      const res = await listConnections(projectId);
      setConnections(res.connections);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void refresh(); }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  const onCreate = async (draft: ConnectionDraft) => {
    try {
      const info = await createConnection(projectId, draft);
      setConnections((cur) => [info, ...cur]);
      setAdding(null);
      toast.push({ kind: "success", title: "Connection saved", body: `${info.label} — click Test to verify credentials.` });
    } catch (err) {
      toast.push({ kind: "error", title: "Couldn't save", body: err instanceof Error ? err.message : "Unknown error." });
    }
  };

  const onTest = async (c: ConnectionInfo) => {
    setTestingId(c.id);
    try {
      const result = await testConnection(projectId, c.id);
      setConnections((cur) => cur.map((x) => x.id === c.id ? {
        ...x,
        status: result.status,
        scope_summary: result.scope_summary,
        detail: result.detail,
        last_tested_at: new Date().toISOString(),
      } : x));
      toast.push({
        kind: result.ok ? "success" : "error",
        title: result.ok ? `Test ✓ ${c.label}` : `Test failed · ${c.label}`,
        body: result.detail || result.scope_summary,
      });
    } finally {
      setTestingId(null);
    }
  };

  const onDelete = async (c: ConnectionInfo) => {
    if (!confirm(`Delete connection "${c.label}"? Credentials will be removed; future scans won't see this account.`)) return;
    await deleteConnection(projectId, c.id);
    setConnections((cur) => cur.filter((x) => x.id !== c.id));
    toast.push({ kind: "info", title: "Connection removed", body: c.label });
  };

  return (
    <div className="flex flex-col gap-5 max-w-5xl">
      {/* Header */}
      <div className="flex items-start gap-3">
        <div className="h-10 w-10 rounded-md bg-status-purple/10 text-status-purple flex items-center justify-center shrink-0">
          <Cloud className="h-5 w-5" />
        </div>
        <div className="flex-1 min-w-0">
          <h1 className="text-xl font-semibold tracking-tight">Cloud connections</h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Connect Azure subscriptions and AWS accounts in read-only mode. MATRIX scans the live inventory, surfaces risk + cost + compliance findings, and generates Terraform import blocks for clickops-managed resources. Credentials are stored server-side and never returned to the browser.
          </p>
        </div>
        <div className="shrink-0 flex items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => void refresh()} title="Refresh"><RefreshCw className="h-3 w-3" /></Button>
          {adding === null && (
            <>
              <Button size="sm" variant="outline" onClick={() => setAdding("azure")}><Plus className="h-3 w-3" /> Azure</Button>
              <Button size="sm" variant="outline" onClick={() => setAdding("aws")}><Plus className="h-3 w-3" /> AWS</Button>
            </>
          )}
        </div>
      </div>

      {/* Phase 1 banner */}
      <Card className="border-status-info/30 bg-status-info/5"><CardContent className="p-3 flex items-start gap-3">
        <Shield className="h-4 w-4 text-status-info shrink-0 mt-0.5" />
        <div className="text-xs leading-relaxed">
          <span className="font-medium">Phase 1 status:</span> credentials are stored and validated locally; the live cloud-SDK probe ships in Phase 2 (Azure) and Phase 3 (AWS). Scans return <code className="font-mono">501 Not Implemented</code> until the relevant phase lands.
        </div>
      </CardContent></Card>

      {/* Form */}
      {adding && <AddConnectionForm cloud={adding} onCreate={onCreate} onCancel={() => setAdding(null)} />}

      {/* List */}
      {loading && <div className="text-xs text-muted-foreground inline-flex items-center gap-1.5"><Loader2 className="h-3 w-3 animate-spin" /> Loading…</div>}
      {!loading && connections.length === 0 && (
        <Card>
          <CardContent>
            <EmptyState
              icon={Cloud}
              title="No cloud connections yet"
              description="Add your first Azure subscription or AWS account above. We'll inventory the live cloud + grade risk, cost, and compliance — and turn any ClickOps resources into Terraform import blocks."
            />
          </CardContent>
        </Card>
      )}
      {connections.length > 0 && (
        <div className="flex flex-col gap-2">
          {connections.map((c) => {
            const tone = STATUS_TONE[c.status];
            const badge = CLOUD_BADGE[c.cloud];
            return (
              <Card key={c.id}><CardContent className="p-4 flex items-start gap-3">
                <div className="h-9 w-9 rounded-md flex items-center justify-center shrink-0" style={{ background: `${badge.color}1F`, color: badge.color }}>
                  <Cloud className="h-4 w-4" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium text-sm truncate">{c.label}</span>
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded" style={{ background: `${badge.color}1F`, color: badge.color }}>{badge.label}</span>
                    <Badge variant={tone.variant} className="text-[10px]">{tone.label}</Badge>
                    <span className="text-[10px] text-muted-foreground font-mono">{c.auth_kind}</span>
                  </div>
                  {c.scope_summary && <div className="text-xs text-muted-foreground mt-1">{c.scope_summary}</div>}
                  {c.detail && <div className="text-[11px] text-muted-foreground mt-1 italic">{c.detail}</div>}
                  {c.last_tested_at && (
                    <div className="text-[10px] text-muted-foreground mt-1">
                      Tested {new Date(c.last_tested_at).toLocaleString()}
                      {c.last_scanned_at && <> · scanned {new Date(c.last_scanned_at).toLocaleString()}</>}
                    </div>
                  )}
                </div>
                <div className="shrink-0 flex items-center gap-1">
                  <Button size="sm" variant="outline" onClick={() => void onTest(c)} disabled={testingId === c.id}>
                    {testingId === c.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <CheckCircle2 className="h-3 w-3" />}
                    {testingId === c.id ? "Testing…" : "Test"}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => void onDelete(c)}><Trash2 className="h-3 w-3" /></Button>
                </div>
              </CardContent></Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Add-connection form (Azure SP / AWS access key / AWS assume role) ─────
function AddConnectionForm({ cloud, onCreate, onCancel }: {
  cloud: CloudKind;
  onCreate: (draft: ConnectionDraft) => void;
  onCancel: () => void;
}) {
  const [label, setLabel] = useState("");
  // Azure SP fields
  const [tenantId, setTenantId] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [subscriptionId, setSubscriptionId] = useState("");
  // AWS shared
  const [awsMode, setAwsMode] = useState<"aws_assume_role" | "aws_access_key">("aws_assume_role");
  const [region, setRegion] = useState("us-east-1");
  // AWS access-key fields
  const [accessKeyId, setAccessKeyId] = useState("");
  const [secretAccessKey, setSecretAccessKey] = useState("");
  // AWS assume-role fields
  const [roleArn, setRoleArn] = useState("");
  const [externalId, setExternalId] = useState("");

  const canSubmit = useMemo(() => {
    if (!label.trim()) return false;
    if (cloud === "azure") return !!(tenantId && clientId && clientSecret && subscriptionId);
    if (awsMode === "aws_assume_role") return !!(roleArn && externalId && region);
    return !!(accessKeyId && secretAccessKey && region);
  }, [cloud, label, tenantId, clientId, clientSecret, subscriptionId, awsMode, accessKeyId, secretAccessKey, roleArn, externalId, region]);

  const submit = () => {
    if (!canSubmit) return;
    let auth: AuthPayload;
    if (cloud === "azure") {
      auth = { kind: "azure_sp", tenant_id: tenantId.trim(), client_id: clientId.trim(), client_secret: clientSecret, subscription_id: subscriptionId.trim() };
    } else if (awsMode === "aws_assume_role") {
      auth = { kind: "aws_assume_role", role_arn: roleArn.trim(), external_id: externalId.trim(), default_region: region.trim() };
    } else {
      auth = { kind: "aws_access_key", access_key_id: accessKeyId.trim(), secret_access_key: secretAccessKey, default_region: region.trim() };
    }
    onCreate({ label: label.trim(), cloud, auth });
  };

  return (
    <Card><CardContent className="p-4 flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <Cloud className="h-4 w-4 text-status-purple" />
        <h2 className="text-sm font-semibold">New {CLOUD_BADGE[cloud].label} connection</h2>
        <div className="flex-1" />
        <button onClick={onCancel} className="p-1 rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"><X className="h-3.5 w-3.5" /></button>
      </div>

      <Field label="Label" hint="Display name in the connections table">
        <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={cloud === "azure" ? "prod-azure-payments" : "prod-aws-payments"} className="text-sm" />
      </Field>

      {cloud === "azure" ? (
        <>
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground mt-1">Service principal</div>
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label="Tenant ID" hint="Azure AD directory id" icon={Building2}>
              <Input value={tenantId} onChange={(e) => setTenantId(e.target.value)} placeholder="00000000-0000-0000-0000-000000000000" className="font-mono text-xs" />
            </Field>
            <Field label="Subscription ID" hint="Subscription to scan" icon={ServerCog}>
              <Input value={subscriptionId} onChange={(e) => setSubscriptionId(e.target.value)} placeholder="00000000-0000-0000-0000-000000000000" className="font-mono text-xs" />
            </Field>
            <Field label="Client ID" hint="App registration client id" icon={KeyRound}>
              <Input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="00000000-0000-0000-0000-000000000000" className="font-mono text-xs" />
            </Field>
            <Field label="Client Secret" hint="Encrypted at rest; never returned" icon={KeyRound}>
              <Input value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} type="password" placeholder="••••••••••" className="font-mono text-xs" />
            </Field>
          </div>
          <p className="text-[11px] text-muted-foreground">
            Create the principal with <code className="font-mono">az ad sp create-for-rbac --role Reader --scopes /subscriptions/&lt;id&gt;</code>. Reader-only — MATRIX never requests mutating permissions in Q1.
          </p>
        </>
      ) : (
        <>
          {/* AWS auth-method picker */}
          <div className="flex gap-1.5">
            <PickerButton active={awsMode === "aws_assume_role"} onClick={() => setAwsMode("aws_assume_role")} label="AssumeRole" hint="recommended" />
            <PickerButton active={awsMode === "aws_access_key"} onClick={() => setAwsMode("aws_access_key")} label="Access key" hint="long-lived" />
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label="Default region" hint="Used for STS / first probe" icon={ServerCog}>
              <Input value={region} onChange={(e) => setRegion(e.target.value)} placeholder="us-east-1" className="font-mono text-xs" />
            </Field>
            {awsMode === "aws_assume_role" ? (
              <>
                <Field label="Role ARN" hint="IAM role MATRIX will assume" icon={KeyRound}>
                  <Input value={roleArn} onChange={(e) => setRoleArn(e.target.value)} placeholder="arn:aws:iam::123456789012:role/MatrixReadOnly" className="font-mono text-xs" />
                </Field>
                <Field label="External ID" hint="Trust-policy condition value" icon={Shield}>
                  <Input value={externalId} onChange={(e) => setExternalId(e.target.value)} placeholder="acme-external-id" className="font-mono text-xs" />
                </Field>
              </>
            ) : (
              <>
                <Field label="Access Key ID" icon={KeyRound}>
                  <Input value={accessKeyId} onChange={(e) => setAccessKeyId(e.target.value)} placeholder="AKIA…" className="font-mono text-xs" />
                </Field>
                <Field label="Secret Access Key" hint="Encrypted at rest; never returned" icon={KeyRound}>
                  <Input value={secretAccessKey} onChange={(e) => setSecretAccessKey(e.target.value)} type="password" placeholder="••••••••••" className="font-mono text-xs" />
                </Field>
              </>
            )}
          </div>
          {awsMode === "aws_assume_role" ? (
            <p className="text-[11px] text-muted-foreground">
              Create the role with <code className="font-mono">arn:aws:iam::aws:policy/ReadOnlyAccess</code> and a trust policy that allows MATRIX's principal with the External ID condition.
            </p>
          ) : (
            <p className="text-[11px] text-status-warning inline-flex items-center gap-1.5">
              <AlertTriangle className="h-3 w-3 shrink-0" /> Long-lived credentials are stored server-side encrypted. AssumeRole is recommended for production accounts.
            </p>
          )}
        </>
      )}

      <div className="flex items-center justify-end gap-2 mt-1">
        <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button size="sm" onClick={submit} disabled={!canSubmit}>
          <Plus className="h-3 w-3" /> Save connection
        </Button>
      </div>
    </CardContent></Card>
  );
}

function PickerButton({ active, onClick, label, hint }: { active: boolean; onClick: () => void; label: string; hint?: string }) {
  return (
    <button onClick={onClick} className={`text-xs px-2.5 py-1 rounded-md border ${active ? "border-status-purple bg-status-purple/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground"}`}>
      {label}{hint && <span className="ml-1 opacity-70 text-[10px]">· {hint}</span>}
    </button>
  );
}

function Field({ label, hint, icon: Icon, children }: { label: string; hint?: string; icon?: React.ComponentType<{ className?: string }>; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1 inline-flex items-center gap-1">
        {Icon && <Icon className="h-3 w-3" />} {label}
      </label>
      {children}
      {hint && <div className="text-[10px] text-muted-foreground/80 mt-0.5">{hint}</div>}
    </div>
  );
}
