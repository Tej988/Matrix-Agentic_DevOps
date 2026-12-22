// Policy Studio — the authoring surface inside Stage 4.
//
// Three sub-tabs (Frameworks / Custom Definitions / Native Primitives)
// drive the same PolicyOverrides object in the per-tenant store. The
// emitter (policy-emit.ts) consumes that object and produces real TF
// governance files; this view is the editor for it.
//
// UX shape (mirrors the Code Quality "Rule Catalog" feel — left rail
// of sub-tabs, content area on the right):
//   • Frameworks      — grid of cards, toggle = enable for project.
//   • Custom Defs     — table + "Add custom policy" modal w/ form.
//   • Native Prim.    — collapsible sections (RBAC / naming / tags /
//                       locks / budget / defender).
//
// A "Preview Terraform" panel at the bottom shows the HCL the emitter
// will produce, so customers can confirm exactly what lands on apply.

import { useMemo, useState } from "react";
import {
  ShieldCheck, ListPlus, Wand2, Plus, Trash2, X, Save, FileCode2, Tags,
  Lock, Wallet, KeyRound, FileText, ScanText, Network, BadgeCheck, ChevronDown, ChevronRight,
  Download,
} from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Button } from "../../components/ui/button";
import { Badge } from "../../components/ui/badge";
import { Input, Textarea } from "../../components/ui/input";
import { CodeViewer } from "../../components/ui/code-viewer";
import { AnimatedModal } from "../../components/ui/animated-modal";
import { useToast } from "../../components/ui/toast";
import type { Cloud } from "../../components/arch-editor/types";
import {
  frameworksForCloud, DEFAULT_REQUIRED_TAGS, AZURE_BUILT_IN_ROLES,
  AWS_BUILT_IN_POLICIES, DEFENDER_PLANS_AZURE, SECURITY_HUB_STANDARDS_AWS,
  type PolicyFramework,
} from "./policy-frameworks";
import {
  usePolicyOverrides, newId,
  type CustomPolicy, type CustomPolicyEffect, type CustomPolicyScope,
  type RbacAssignment, type NamingRule, type ResourceLock,
} from "./policy-store";
import { previewGovernanceTf } from "./policy-emit";
import { emitRegoBundle } from "./policy-rego";
import JSZip from "jszip";

type StudioTab = "frameworks" | "custom" | "primitives";

export default function PolicyStudio({
  projectId, cloud,
}: { projectId: string | null; cloud: Cloud }) {
  const [tab, setTab] = useState<StudioTab>("frameworks");
  const { overrides, update } = usePolicyOverrides(projectId, cloud);
  const toast = useToast();

  const tfPreview = useMemo(() => previewGovernanceTf(overrides), [overrides]);
  const tfLineCount = tfPreview.split("\n").length;
  const fileCount = (tfPreview.match(/# ── governance\//g) ?? []).length || (tfPreview.startsWith("# No") ? 0 : 1);

  // OPA/Rego export — bundle everything under policies/opa/ + a README
  // index into a zip. Same content the CI/CD pipeline's Policy-as-Code
  // stage runs against, so the customer's OPA / Conftest infra can
  // enforce the exact same rules the Studio authored.
  const regoFiles = useMemo(() => emitRegoBundle(overrides), [overrides]);
  const canExportRego = regoFiles.length > 0;
  const downloadRego = async () => {
    if (!canExportRego) return;
    const zip = new JSZip();
    for (const f of regoFiles) zip.file(f.path, f.content);
    const blob = await zip.generateAsync({ type: "blob", compression: "DEFLATE", compressionOptions: { level: 6 } });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `matrix-opa-bundle-${overrides.cloud}.zip`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 0);
    toast.push({ kind: "success", title: "OPA bundle downloaded", body: `${regoFiles.length} .rego files ready for conftest.` });
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Summary header — what's enabled right now. */}
      <Card tone="brand">
        <CardContent className="p-4 flex flex-wrap items-center gap-4">
          <ShieldCheck className="h-5 w-5 text-status-purple shrink-0" />
          <div className="text-sm text-muted-foreground min-w-0">
            <span className="text-foreground font-medium">{overrides.enabledFrameworks.length}</span> framework{overrides.enabledFrameworks.length === 1 ? "" : "s"} ·{" "}
            <span className="text-foreground font-medium">{overrides.customPolicies.length}</span> custom polic{overrides.customPolicies.length === 1 ? "y" : "ies"} ·{" "}
            <span className="text-foreground font-medium">{overrides.nativePrimitives.rbac.length}</span> RBAC ·{" "}
            <span className="text-foreground font-medium">{overrides.nativePrimitives.naming.length}</span> naming rule{overrides.nativePrimitives.naming.length === 1 ? "" : "s"} ·{" "}
            <span className="text-foreground font-medium">{overrides.nativePrimitives.tags.requiredKeys.length}</span> required tag{overrides.nativePrimitives.tags.requiredKeys.length === 1 ? "" : "s"} ·{" "}
            emits <span className="text-foreground font-medium">{fileCount}</span> TF file{fileCount === 1 ? "" : "s"} ({tfLineCount} lines)
          </div>
          <div className="ml-auto flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={downloadRego}
              disabled={!canExportRego}
              title={canExportRego
                ? "Download the Rego bundle (policies/opa/) — plug into your OPA / Conftest / Gatekeeper pipeline."
                : "Enable a framework, add a custom policy, or configure a native primitive to enable Rego export."}
            >
              <Download className="h-3.5 w-3.5" /> Export OPA/Rego
            </Button>
            <Badge variant="purple" className="text-[10px] uppercase">{cloud}</Badge>
          </div>
        </CardContent>
      </Card>

      {/* Sub-tab bar. */}
      <div className="flex items-center gap-1 border-b border-border px-1">
        <SubTab id="frameworks" active={tab} onClick={setTab} icon={BadgeCheck} label="Frameworks" count={overrides.enabledFrameworks.length} />
        <SubTab id="custom" active={tab} onClick={setTab} icon={ListPlus} label="Custom Definitions" count={overrides.customPolicies.length} />
        <SubTab id="primitives" active={tab} onClick={setTab} icon={Wand2} label="Native Primitives" />
      </div>

      {tab === "frameworks" && (
        <FrameworksGrid
          cloud={cloud}
          enabled={overrides.enabledFrameworks}
          onToggle={(fwId) => {
            update((prev) => {
              const has = prev.enabledFrameworks.includes(fwId);
              return {
                ...prev,
                enabledFrameworks: has
                  ? prev.enabledFrameworks.filter((x) => x !== fwId)
                  : [...prev.enabledFrameworks, fwId],
              };
            });
            toast.push({ kind: "info", title: "Framework updated", body: "Re-emit Terraform to apply." });
          }}
        />
      )}

      {tab === "custom" && (
        <CustomDefinitions
          cloud={cloud}
          policies={overrides.customPolicies}
          onAdd={(p) => {
            update((prev) => ({ ...prev, customPolicies: [...prev.customPolicies, p] }));
            toast.push({ kind: "success", title: "Custom policy saved", body: p.name });
          }}
          onRemove={(id) => {
            update((prev) => ({ ...prev, customPolicies: prev.customPolicies.filter((p) => p.id !== id) }));
          }}
        />
      )}

      {tab === "primitives" && (
        <NativePrimitives cloud={cloud} overrides={overrides} update={update} />
      )}

      {/* Live TF preview — always visible. */}
      <Card>
        <CardContent className="p-0">
          <div className="px-4 py-2.5 border-b border-border/60 flex items-center gap-2">
            <FileCode2 className="h-3.5 w-3.5 text-status-purple shrink-0" />
            <span className="text-xs font-medium">Preview · governance Terraform</span>
            <span className="ml-auto text-[10px] text-muted-foreground tabular-nums">
              {tfLineCount} lines · re-emits on every edit
            </span>
          </div>
          <CodeViewer code={tfPreview} language="hcl" filename="governance/*.tf" maxHeight={360} />
        </CardContent>
      </Card>
    </div>
  );
}

// ─── Sub-tab pill ─────────────────────────────────────────────────────

function SubTab({
  id, active, onClick, icon: Icon, label, count,
}: {
  id: StudioTab; active: StudioTab; onClick: (id: StudioTab) => void;
  icon: typeof BadgeCheck; label: string; count?: number;
}) {
  const isActive = id === active;
  return (
    <button
      onClick={() => onClick(id)}
      className={`inline-flex items-center gap-1.5 px-3 py-2 text-sm border-b-2 -mb-px transition-colors ${
        isActive ? "border-status-purple text-foreground font-medium" : "border-transparent text-muted-foreground hover:text-foreground"
      }`}
    >
      <Icon className="h-3.5 w-3.5" />
      {label}
      {count != null && count > 0 && (
        <span className="text-[10px] tabular-nums px-1.5 rounded bg-secondary text-muted-foreground">{count}</span>
      )}
    </button>
  );
}

// ─── Frameworks grid ──────────────────────────────────────────────────

function FrameworksGrid({
  cloud, enabled, onToggle,
}: { cloud: Cloud; enabled: string[]; onToggle: (id: string) => void }) {
  const frameworks = frameworksForCloud(cloud);
  if (frameworks.length === 0) {
    // GCP placeholder so the seam is visible in the UI.
    return (
      <Card>
        <CardContent className="p-6 flex flex-col items-center text-center gap-2 text-muted-foreground">
          <ScanText className="h-6 w-6" />
          <div className="text-sm font-medium">No frameworks for {cloud.toUpperCase()} yet</div>
          <div className="text-xs">GCP support lands when Security Command Center mappings ship. The seam is in <code>policy-frameworks.ts</code>.</div>
        </CardContent>
      </Card>
    );
  }
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {frameworks.map((fw) => (
        <FrameworkCard key={fw.id} fw={fw} enabled={enabled.includes(fw.id)} onToggle={() => onToggle(fw.id)} />
      ))}
    </div>
  );
}

function FrameworkCard({ fw, enabled, onToggle }: { fw: PolicyFramework; enabled: boolean; onToggle: () => void }) {
  return (
    <Card className={enabled ? "border-status-purple/40 bg-status-purple/5" : "hover:border-foreground/20 transition-colors"}>
      <CardContent className="p-4 flex flex-col gap-2.5 h-full">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium leading-snug">{fw.name}</div>
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground mt-0.5">
              {fw.publisher} · {fw.controls} controls
            </div>
          </div>
          <Badge variant={enabled ? "purple" : "outline"} className="text-[10px] uppercase shrink-0">{fw.category}</Badge>
        </div>
        <div className="text-xs text-muted-foreground leading-relaxed">{fw.description}</div>
        <div className="font-mono text-[10px] text-muted-foreground/70 truncate">
          {fw.builtInId ?? fw.packName}
        </div>
        <div className="mt-auto flex items-center gap-2 pt-2">
          <Button size="sm" variant={enabled ? "outline" : "primary"} onClick={onToggle} className="flex-1">
            {enabled ? "Disable" : "Enable"}
          </Button>
          {fw.docsUrl && (
            <a
              href={fw.docsUrl}
              target="_blank"
              rel="noreferrer"
              className="text-[10px] text-status-purple hover:underline shrink-0"
            >
              Docs
            </a>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

// ─── Custom Definitions ───────────────────────────────────────────────

function CustomDefinitions({
  cloud, policies, onAdd, onRemove,
}: { cloud: Cloud; policies: CustomPolicy[]; onAdd: (p: CustomPolicy) => void; onRemove: (id: string) => void }) {
  const [modal, setModal] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <div className="text-xs text-muted-foreground">
          Project-scoped policies that don't exist in the cloud's built-in catalog. The emitter renders each as a definition + assignment pair.
        </div>
        <Button size="sm" onClick={() => setModal(true)}>
          <Plus className="h-3.5 w-3.5" /> Add custom policy
        </Button>
      </div>

      {policies.length === 0 ? (
        <Card>
          <CardContent className="p-6 flex flex-col items-center text-center gap-2 text-muted-foreground">
            <ListPlus className="h-6 w-6" />
            <div className="text-sm font-medium">No custom definitions yet</div>
            <div className="text-xs">Add one to enforce a project-specific rule that the published frameworks don't cover.</div>
          </CardContent>
        </Card>
      ) : (
        <div className="rounded-lg border border-border overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-secondary/40 text-[10px] uppercase tracking-wider text-muted-foreground">
              <tr>
                <th className="text-left font-medium px-3 py-2">Name</th>
                <th className="text-left font-medium px-3 py-2">Resource type</th>
                <th className="text-left font-medium px-3 py-2">Effect</th>
                <th className="text-left font-medium px-3 py-2">Scope</th>
                <th className="text-left font-medium px-3 py-2 w-12" />
              </tr>
            </thead>
            <tbody>
              {policies.map((p) => (
                <tr key={p.id} className="border-t border-border/60 hover:bg-secondary/20">
                  <td className="px-3 py-2">
                    <div className="font-medium text-sm">{p.name}</div>
                    <div className="text-[11px] text-muted-foreground">{p.description}</div>
                  </td>
                  <td className="px-3 py-2 font-mono text-[11px] text-muted-foreground">{p.resourceType}</td>
                  <td className="px-3 py-2"><Badge variant="outline" className="text-[10px] uppercase">{p.effect}</Badge></td>
                  <td className="px-3 py-2 text-[11px] text-muted-foreground">{p.scope}</td>
                  <td className="px-3 py-2 text-right">
                    <button onClick={() => onRemove(p.id)} className="text-muted-foreground hover:text-status-fail" title="Remove">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <CustomPolicyModal
        open={modal}
        cloud={cloud}
        onClose={() => setModal(false)}
        onSave={(p) => { onAdd(p); setModal(false); }}
      />
    </div>
  );
}

function CustomPolicyModal({
  open, cloud, onClose, onSave,
}: { open: boolean; cloud: Cloud; onClose: () => void; onSave: (p: CustomPolicy) => void }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [resourceType, setResourceType] = useState(cloud === "azure" ? "azurerm_storage_account" : "aws_s3_bucket");
  const [condition, setCondition] = useState(
    cloud === "azure"
      ? `{\n  "if": {\n    "field": "type",\n    "equals": "Microsoft.Storage/storageAccounts"\n  },\n  "then": { "effect": "audit" }\n}`
      : `{ "tag1Key": "environment" }`
  );
  const [effect, setEffect] = useState<CustomPolicyEffect>("audit");
  const [scope, setScope] = useState<CustomPolicyScope>("management-group");

  const reset = () => {
    setName(""); setDescription("");
    setResourceType(cloud === "azure" ? "azurerm_storage_account" : "aws_s3_bucket");
    setCondition(cloud === "azure"
      ? `{\n  "if": {\n    "field": "type",\n    "equals": "Microsoft.Storage/storageAccounts"\n  },\n  "then": { "effect": "audit" }\n}`
      : `{ "tag1Key": "environment" }`
    );
    setEffect("audit");
    setScope("management-group");
  };

  const canSave = name.trim().length > 0 && resourceType.trim().length > 0 && condition.trim().length > 0;

  return (
    <AnimatedModal open={open} onClose={() => { onClose(); reset(); }}>
      <div className="bg-card border border-border rounded-lg shadow-xl w-full max-w-2xl max-h-[90vh] overflow-hidden flex flex-col">
        <div className="px-5 py-3 border-b border-border flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <ListPlus className="h-4 w-4 text-status-purple" />
            <span className="font-medium text-sm">Add custom policy</span>
          </div>
          <button onClick={() => { onClose(); reset(); }} className="text-muted-foreground hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5 flex flex-col gap-3">
          <Field label="Name">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Require CMK on storage" />
          </Field>
          <Field label="Description">
            <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What this policy enforces — used as the assignment description." />
          </Field>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Resource type">
              <Input value={resourceType} onChange={(e) => setResourceType(e.target.value)} className="font-mono text-[12px]" />
            </Field>
            <Field label="Effect">
              <select value={effect} onChange={(e) => setEffect(e.target.value as CustomPolicyEffect)} className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm">
                <option value="audit">audit</option>
                <option value="deny">deny</option>
                <option value="modify">modify</option>
                <option value="auditIfNotExists">auditIfNotExists</option>
              </select>
            </Field>
            <Field label="Scope">
              <select value={scope} onChange={(e) => setScope(e.target.value as CustomPolicyScope)} className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm">
                <option value="management-group">management group</option>
                <option value="subscription">subscription</option>
                <option value="resource-group">resource group</option>
              </select>
            </Field>
          </div>
          <Field label={cloud === "azure" ? "Policy rule (ARM condition JSON)" : "Config rule input parameters (JSON)"}>
            <Textarea
              value={condition}
              onChange={(e) => setCondition(e.target.value)}
              rows={9}
              className="font-mono text-[12px]"
            />
          </Field>
        </div>
        <div className="px-5 py-3 border-t border-border flex items-center justify-end gap-2 shrink-0">
          <Button variant="outline" size="sm" onClick={() => { onClose(); reset(); }}>Cancel</Button>
          <Button
            size="sm"
            disabled={!canSave}
            onClick={() => {
              onSave({
                id: newId("cp"),
                name: name.trim(),
                description: description.trim(),
                cloud,
                resourceType: resourceType.trim(),
                condition,
                effect,
                scope,
                createdAt: new Date().toISOString(),
              });
              reset();
            }}
          >
            <Save className="h-3.5 w-3.5" /> Save policy
          </Button>
        </div>
      </div>
    </AnimatedModal>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

// ─── Native Primitives ────────────────────────────────────────────────

function NativePrimitives({
  cloud, overrides, update,
}: {
  cloud: Cloud;
  overrides: ReturnType<typeof usePolicyOverrides>["overrides"];
  update: ReturnType<typeof usePolicyOverrides>["update"];
}) {
  return (
    <div className="flex flex-col gap-3">
      <Section icon={KeyRound} title="RBAC & Access" subtitle="Principal × scope × role assignments.">
        <RbacSection cloud={cloud} rows={overrides.nativePrimitives.rbac} onChange={(rbac) => update((p) => ({ ...p, nativePrimitives: { ...p.nativePrimitives, rbac } }))} />
      </Section>

      <Section icon={Network} title="Naming Convention" subtitle="Per-resource-type regex enforcement.">
        <NamingSection rows={overrides.nativePrimitives.naming} onChange={(naming) => update((p) => ({ ...p, nativePrimitives: { ...p.nativePrimitives, naming } }))} />
      </Section>

      <Section icon={Tags} title="Tagging Standards" subtitle="Mandatory tag keys and (optionally) allowed values.">
        <TaggingSection
          requiredKeys={overrides.nativePrimitives.tags.requiredKeys}
          onChange={(requiredKeys) => update((p) => ({ ...p, nativePrimitives: { ...p.nativePrimitives, tags: { ...p.nativePrimitives.tags, requiredKeys } } }))}
        />
      </Section>

      <Section
        icon={Lock}
        title="Resource Locks"
        subtitle={cloud === "azure" ? "Prevent accidental delete / modify on critical scopes." : "AWS uses Service Control Policies + S3 Object Lock — not equivalent to Azure management locks."}
      >
        {cloud === "azure" ? (
          <LocksSection rows={overrides.nativePrimitives.locks} onChange={(locks) => update((p) => ({ ...p, nativePrimitives: { ...p.nativePrimitives, locks } }))} />
        ) : (
          <div className="text-xs text-muted-foreground">
            AWS doesn't expose a unified resource-lock API. For equivalent protection, use Service Control Policies on the org (already wired by the framework assignments above) or per-resource controls (S3 Object Lock, RDS deletion protection).
          </div>
        )}
      </Section>

      <Section icon={Wallet} title="Budget Alerts" subtitle="Per-subscription monthly cap + threshold notifications.">
        <BudgetSection
          budget={overrides.nativePrimitives.budget}
          onChange={(budget) => update((p) => ({ ...p, nativePrimitives: { ...p.nativePrimitives, budget } }))}
        />
      </Section>

      <Section
        icon={ShieldCheck}
        title={cloud === "azure" ? "Defender Baseline" : "Security Hub Baseline"}
        subtitle={cloud === "azure" ? "Per-resource-type Defender for Cloud plans." : "AWS Security Hub standards subscription."}
      >
        <DefenderSection cloud={cloud} overrides={overrides} update={update} />
      </Section>
    </div>
  );
}

function Section({
  icon: Icon, title, subtitle, children,
}: { icon: typeof KeyRound; title: string; subtitle?: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <Card>
      <CardContent className="p-0">
        <button
          onClick={() => setOpen((v) => !v)}
          className="w-full px-4 py-3 flex items-center gap-2.5 hover:bg-secondary/30 transition-colors text-left"
        >
          {open ? <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" /> : <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />}
          <Icon className="h-4 w-4 text-status-purple" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium">{title}</div>
            {subtitle && <div className="text-[11px] text-muted-foreground">{subtitle}</div>}
          </div>
        </button>
        {open && <div className="px-4 pb-4 pt-1 border-t border-border/60">{children}</div>}
      </CardContent>
    </Card>
  );
}

// ── RBAC ──

function RbacSection({
  cloud, rows, onChange,
}: { cloud: Cloud; rows: RbacAssignment[]; onChange: (rows: RbacAssignment[]) => void }) {
  const [principal, setPrincipal] = useState("");
  const [role, setRole] = useState(cloud === "azure" ? "Reader" : "arn:aws:iam::aws:policy/ReadOnlyAccess");
  const [scope, setScope] = useState("");

  const add = () => {
    if (!principal.trim() || !role.trim()) return;
    onChange([...rows, { id: newId("rb"), principal: principal.trim(), role: role.trim(), scope: scope.trim() }]);
    setPrincipal(""); setScope("");
  };

  const roleOptions = cloud === "azure" ? AZURE_BUILT_IN_ROLES : AWS_BUILT_IN_POLICIES;

  return (
    <div className="flex flex-col gap-2.5 mt-2">
      <div className="grid grid-cols-[1fr,1fr,1fr,auto] gap-2 items-end">
        <Field label={cloud === "azure" ? "Principal (object id)" : "Principal (IAM ARN)"}>
          <Input value={principal} onChange={(e) => setPrincipal(e.target.value)} placeholder={cloud === "azure" ? "00000000-0000-0000-0000-000000000000" : "arn:aws:iam::123456789012:role/MyRole"} className="font-mono text-[12px]" />
        </Field>
        <Field label="Role">
          <select value={role} onChange={(e) => setRole(e.target.value)} className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm">
            {roleOptions.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </Field>
        <Field label="Scope">
          <Input value={scope} onChange={(e) => setScope(e.target.value)} placeholder={cloud === "azure" ? "/subscriptions/<id>" : "(empty = account root)"} className="font-mono text-[12px]" />
        </Field>
        <Button size="sm" onClick={add} disabled={!principal.trim()}><Plus className="h-3.5 w-3.5" /> Add</Button>
      </div>
      {rows.length > 0 && (
        <div className="rounded-md border border-border/60 overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-secondary/40 text-[10px] uppercase tracking-wider text-muted-foreground">
              <tr><th className="text-left font-medium px-3 py-1.5">Principal</th><th className="text-left font-medium px-3 py-1.5">Role</th><th className="text-left font-medium px-3 py-1.5">Scope</th><th className="px-3 py-1.5 w-10" /></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-border/60">
                  <td className="px-3 py-1.5 font-mono text-[11px] truncate max-w-[24ch]">{r.principal}</td>
                  <td className="px-3 py-1.5 text-xs">{r.role}</td>
                  <td className="px-3 py-1.5 font-mono text-[11px] text-muted-foreground truncate max-w-[20ch]">{r.scope || "(root)"}</td>
                  <td className="px-3 py-1.5 text-right">
                    <button onClick={() => onChange(rows.filter((x) => x.id !== r.id))} className="text-muted-foreground hover:text-status-fail"><Trash2 className="h-3.5 w-3.5" /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ── Naming ──

function NamingSection({
  rows, onChange,
}: { rows: NamingRule[]; onChange: (rows: NamingRule[]) => void }) {
  const [resourceType, setResourceType] = useState("azurerm_storage_account");
  const [pattern, setPattern] = useState("^st[a-z0-9]{3,16}$");
  const add = () => {
    if (!resourceType.trim() || !pattern.trim()) return;
    onChange([...rows, { resourceType: resourceType.trim(), pattern: pattern.trim() }]);
  };
  return (
    <div className="flex flex-col gap-2.5 mt-2">
      <div className="grid grid-cols-[1.2fr,2fr,auto] gap-2 items-end">
        <Field label="Resource type">
          <Input value={resourceType} onChange={(e) => setResourceType(e.target.value)} className="font-mono text-[12px]" />
        </Field>
        <Field label="Name regex pattern">
          <Input value={pattern} onChange={(e) => setPattern(e.target.value)} className="font-mono text-[12px]" />
        </Field>
        <Button size="sm" onClick={add}><Plus className="h-3.5 w-3.5" /> Add</Button>
      </div>
      {rows.length > 0 && (
        <ul className="flex flex-col divide-y divide-border/60 rounded-md border border-border/60">
          {rows.map((r, i) => (
            <li key={`${r.resourceType}-${i}`} className="px-3 py-1.5 text-sm flex items-center gap-3">
              <span className="font-mono text-[11px] text-muted-foreground">{r.resourceType}</span>
              <span className="font-mono text-[12px]">{r.pattern}</span>
              <button onClick={() => onChange(rows.filter((_, idx) => idx !== i))} className="ml-auto text-muted-foreground hover:text-status-fail"><Trash2 className="h-3.5 w-3.5" /></button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── Tagging ──

function TaggingSection({
  requiredKeys, onChange,
}: { requiredKeys: string[]; onChange: (keys: string[]) => void }) {
  const [draft, setDraft] = useState("");
  const addDraft = () => {
    const v = draft.trim().toLowerCase();
    if (!v || requiredKeys.includes(v)) return;
    onChange([...requiredKeys, v]);
    setDraft("");
  };
  const remove = (k: string) => onChange(requiredKeys.filter((x) => x !== k));
  const seedDefaults = () => {
    const next = Array.from(new Set([...requiredKeys, ...DEFAULT_REQUIRED_TAGS]));
    onChange(next);
  };
  return (
    <div className="flex flex-col gap-2.5 mt-2">
      <div className="flex items-end gap-2">
        <Field label="Required tag key">
          <Input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="environment" />
        </Field>
        <Button size="sm" onClick={addDraft}><Plus className="h-3.5 w-3.5" /> Add</Button>
        <Button size="sm" variant="outline" onClick={seedDefaults} title="Seed environment / owner / cost-center / data-classification">Seed defaults</Button>
      </div>
      {requiredKeys.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {requiredKeys.map((k) => (
            <span key={k} className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded-md bg-secondary text-foreground">
              {k}
              <button onClick={() => remove(k)} className="text-muted-foreground hover:text-status-fail"><X className="h-3 w-3" /></button>
            </span>
          ))}
        </div>
      ) : (
        <div className="text-xs text-muted-foreground">No required tags yet. Click "Seed defaults" for the common set.</div>
      )}
    </div>
  );
}

// ── Locks (Azure only) ──

function LocksSection({
  rows, onChange,
}: { rows: ResourceLock[]; onChange: (rows: ResourceLock[]) => void }) {
  const [scope, setScope] = useState("");
  const [kind, setKind] = useState<"CanNotDelete" | "ReadOnly">("CanNotDelete");
  const [reason, setReason] = useState("");
  const add = () => {
    if (!scope.trim()) return;
    onChange([...rows, { scope: scope.trim(), kind, reason: reason.trim() }]);
    setScope(""); setReason("");
  };
  return (
    <div className="flex flex-col gap-2.5 mt-2">
      <div className="grid grid-cols-[2fr,1fr,2fr,auto] gap-2 items-end">
        <Field label="Scope id">
          <Input value={scope} onChange={(e) => setScope(e.target.value)} placeholder="/subscriptions/<id>/resourceGroups/<name>" className="font-mono text-[12px]" />
        </Field>
        <Field label="Kind">
          <select value={kind} onChange={(e) => setKind(e.target.value as "CanNotDelete" | "ReadOnly")} className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm">
            <option value="CanNotDelete">CanNotDelete</option>
            <option value="ReadOnly">ReadOnly</option>
          </select>
        </Field>
        <Field label="Reason">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Production — change-board approved only" />
        </Field>
        <Button size="sm" onClick={add}><Plus className="h-3.5 w-3.5" /> Add</Button>
      </div>
      {rows.length > 0 && (
        <ul className="flex flex-col divide-y divide-border/60 rounded-md border border-border/60">
          {rows.map((r, i) => (
            <li key={i} className="px-3 py-1.5 text-sm flex items-center gap-3">
              <Badge variant="outline" className="text-[10px]">{r.kind}</Badge>
              <span className="font-mono text-[11px] truncate flex-1">{r.scope}</span>
              <span className="text-[11px] text-muted-foreground">{r.reason}</span>
              <button onClick={() => onChange(rows.filter((_, idx) => idx !== i))} className="text-muted-foreground hover:text-status-fail"><Trash2 className="h-3.5 w-3.5" /></button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── Budget ──

function BudgetSection({
  budget, onChange,
}: {
  budget: ReturnType<typeof usePolicyOverrides>["overrides"]["nativePrimitives"]["budget"];
  onChange: (b: NonNullable<typeof budget> | undefined) => void;
}) {
  const [amount, setAmount] = useState(budget?.amount?.toString() ?? "");
  const [recipientsRaw, setRecipientsRaw] = useState(budget?.recipients?.join(", ") ?? "");
  const [thresholdsRaw, setThresholdsRaw] = useState(budget?.thresholds?.join(", ") ?? "50, 80, 100");

  const save = () => {
    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt <= 0) return;
    const recipients = recipientsRaw.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);
    const thresholds = thresholdsRaw.split(/[,;\s]+/).map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0);
    onChange({ amount: amt, recipients, thresholds });
  };
  const clear = () => { setAmount(""); setRecipientsRaw(""); setThresholdsRaw("50, 80, 100"); onChange(undefined); };

  return (
    <div className="flex flex-col gap-2.5 mt-2">
      <div className="grid grid-cols-3 gap-3">
        <Field label="Monthly amount (account currency)">
          <Input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="5000" />
        </Field>
        <Field label="Alert thresholds (%)">
          <Input value={thresholdsRaw} onChange={(e) => setThresholdsRaw(e.target.value)} placeholder="50, 80, 100" />
        </Field>
        <Field label="Email recipients">
          <Input value={recipientsRaw} onChange={(e) => setRecipientsRaw(e.target.value)} placeholder="finops@example.com, ops@example.com" />
        </Field>
      </div>
      <div className="flex items-center gap-2">
        <Button size="sm" onClick={save}><Save className="h-3.5 w-3.5" /> Save budget</Button>
        <Button size="sm" variant="ghost" onClick={clear}>Clear</Button>
        {budget && (
          <span className="text-[11px] text-muted-foreground">
            Active: {budget.amount} · alerts at {budget.thresholds.join("/")}% · {budget.recipients.length} recipient{budget.recipients.length === 1 ? "" : "s"}
          </span>
        )}
      </div>
    </div>
  );
}

// ── Defender / Security Hub ──

function DefenderSection({
  cloud, overrides, update,
}: {
  cloud: Cloud;
  overrides: ReturnType<typeof usePolicyOverrides>["overrides"];
  update: ReturnType<typeof usePolicyOverrides>["update"];
}) {
  if (cloud === "azure") {
    const enabled = overrides.nativePrimitives.defender?.enabledPlans ?? [];
    const toggle = (key: string) => {
      const has = enabled.includes(key);
      const next = has ? enabled.filter((x) => x !== key) : [...enabled, key];
      update((p) => ({ ...p, nativePrimitives: { ...p.nativePrimitives, defender: { enabledPlans: next } } }));
    };
    return (
      <div className="flex flex-col gap-2 mt-2">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
          {DEFENDER_PLANS_AZURE.map((p) => (
            <label key={p.key} className={`flex items-center gap-2 rounded-md border px-3 py-2 text-xs cursor-pointer transition-colors ${enabled.includes(p.key) ? "border-status-purple/40 bg-status-purple/8" : "border-border hover:bg-secondary/30"}`}>
              <input type="checkbox" checked={enabled.includes(p.key)} onChange={() => toggle(p.key)} className="accent-status-purple" />
              <span>{p.label}</span>
            </label>
          ))}
        </div>
      </div>
    );
  }
  const stds = overrides.nativePrimitives.securityHub?.enabledStandards ?? [];
  const toggle = (key: string) => {
    const has = stds.includes(key);
    const next = has ? stds.filter((x) => x !== key) : [...stds, key];
    update((p) => ({ ...p, nativePrimitives: { ...p.nativePrimitives, securityHub: { enabledStandards: next } } }));
  };
  return (
    <div className="flex flex-col gap-2 mt-2">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-2">
        {SECURITY_HUB_STANDARDS_AWS.map((s) => (
          <label key={s.key} className={`flex items-center gap-2 rounded-md border px-3 py-2 text-xs cursor-pointer transition-colors ${stds.includes(s.key) ? "border-status-purple/40 bg-status-purple/8" : "border-border hover:bg-secondary/30"}`}>
            <input type="checkbox" checked={stds.includes(s.key)} onChange={() => toggle(s.key)} className="accent-status-purple" />
            <span>{s.label}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

// Unused imports placeholder — keep FileText reachable so future
// preview placements compile cleanly without churn.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const _unusedImportsKeptForFuture = FileText;
