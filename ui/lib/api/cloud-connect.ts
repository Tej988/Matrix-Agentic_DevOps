// Typed client for the Cloud Connect / Assess module.
//
// Falls back to a local in-memory mock when the backend is unreachable
// so the Connections view stays usable offline — same offline-first
// convention as lib/api/sre.ts and lib/api/knowledge.ts. The mock
// persists in localStorage so adds/removes survive a reload.
//
// PER-PROJECT SCOPING (2026-05-29). The localStorage layer is keyed
// by projectId so each project workspace gets its own connection set
// (founder restriction: a project never sees another project's data).
// The backend route surface still accepts an org-wide query today;
// when it matures to honour per-project, the project_id is appended
// as a `?project_id=...` query param so we forward-compatibility
// gracefully when offline mocks aren't engaged.
import type {
  ConnectionDraft, ConnectionInfo, ConnectionList,
  ConnectionTestResult, ScanRequest, ScanStatusInfo, ScanInventory,
  DiscoveredResource, AssessmentReport, AssessmentFinding,
  ImportBundle, ImportBundleFile,
} from "../../features/cloud-assessment/cloud-assessment-types";

const API_BASE = "/api/cloud-connect";

/** Append `?project_id=<projectId>` to a backend URL so when the API
 *  matures to honour per-project scoping the wire format already
 *  carries it. Today the backend ignores it. */
function withProject(path: string, projectId: string): string {
  const sep = path.includes("?") ? "&" : "?";
  return `${API_BASE}${path}${sep}project_id=${encodeURIComponent(projectId)}`;
}

// ── Live API ───────────────────────────────────────────────────────────────
export async function listConnections(projectId: string): Promise<ConnectionList> {
  try {
    const res = await fetch(withProject(`/connections`, projectId));
    if (!res.ok) throw new Error(`cloud-connect/connections → ${res.status}`);
    return await res.json() as ConnectionList;
  } catch {
    return { connections: readMockConnections(projectId) };
  }
}

export async function createConnection(projectId: string, draft: ConnectionDraft): Promise<ConnectionInfo> {
  try {
    const res = await fetch(withProject(`/connections`, projectId), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(draft),
    });
    if (!res.ok) throw new Error(`cloud-connect/connections → ${res.status}`);
    return await res.json() as ConnectionInfo;
  } catch {
    return mockCreateConnection(projectId, draft);
  }
}

export async function deleteConnection(projectId: string, id: string): Promise<void> {
  try {
    const res = await fetch(withProject(`/connections/${id}`, projectId), { method: "DELETE" });
    if (!res.ok) throw new Error(`cloud-connect/connections/${id} → ${res.status}`);
  } catch {
    mockDeleteConnection(projectId, id);
  }
}

export async function testConnection(projectId: string, id: string): Promise<ConnectionTestResult> {
  try {
    const res = await fetch(withProject(`/connections/${id}/test`, projectId), { method: "POST" });
    if (!res.ok) throw new Error(`cloud-connect/connections/${id}/test → ${res.status}`);
    return await res.json() as ConnectionTestResult;
  } catch {
    return mockTestConnection(projectId, id);
  }
}

// ── Offline mock (localStorage-persisted, per-project) ─────────────────────
// All three storage keys are now namespaced under the projectId so each
// project workspace is fully isolated.
function connKey(projectId: string): string { return `mado.cloudConnect.${projectId}.connections.v1`; }
function scanKey(projectId: string): string { return `mado.cloudConnect.${projectId}.scans.v1`; }
function invKey(projectId: string):  string { return `mado.cloudConnect.${projectId}.inventory.v1`; }

function readMockConnections(projectId: string): ConnectionInfo[] {
  try {
    const raw = localStorage.getItem(connKey(projectId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ConnectionInfo[]) : [];
  } catch { return []; }
}

function writeMockConnections(projectId: string, list: ConnectionInfo[]): void {
  try { localStorage.setItem(connKey(projectId), JSON.stringify(list)); }
  catch (e) { console.error("Failed to persist mock cloud connections:", e); }
}

function rid(): string {
  return "cc_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

function mockCreateConnection(projectId: string, draft: ConnectionDraft): ConnectionInfo {
  const info: ConnectionInfo = {
    id: rid(),
    label: draft.label.trim() || "Untitled connection",
    cloud: draft.cloud,
    auth_kind: draft.auth.kind,
    status: "draft",
    scope_summary: "",
    last_tested_at: null,
    last_scanned_at: null,
    detail: "Saved offline. Real cloud probe will run once backend is reachable.",
  };
  writeMockConnections(projectId, [info, ...readMockConnections(projectId)]);
  return info;
}

function mockDeleteConnection(projectId: string, id: string): void {
  writeMockConnections(projectId, readMockConnections(projectId).filter((c) => c.id !== id));
}

function mockTestConnection(projectId: string, id: string): ConnectionTestResult {
  const cur = readMockConnections(projectId);
  const c = cur.find((x) => x.id === id);
  if (!c) {
    return { ok: false, status: "error", scope_summary: "", detail: "Connection not found." };
  }
  // Offline stub: we can't probe; mark "draft → connected" so the user
  // sees the flow work end-to-end. Real auth happens once backend
  // returns from the live probe.
  const summary = scopeSummary(c);
  const next: ConnectionInfo = {
    ...c,
    status: "connected",
    scope_summary: summary,
    last_tested_at: new Date().toISOString(),
    detail: "Offline stub — backend probe will run on next attempt.",
  };
  writeMockConnections(projectId, cur.map((x) => (x.id === id ? next : x)));
  return { ok: true, status: "connected", scope_summary: summary, detail: next.detail };
}

function scopeSummary(c: ConnectionInfo): string {
  switch (c.auth_kind) {
    case "azure_sp":        return `Azure SP · ${c.label}`;
    case "aws_access_key":  return `AWS access key · ${c.label}`;
    case "aws_assume_role": return `AWS assume-role · ${c.label}`;
  }
}

// ── Scans + Inventory ──────────────────────────────────────────────────────
export async function createScan(projectId: string, req: ScanRequest): Promise<ScanStatusInfo> {
  try {
    const res = await fetch(withProject(`/scans`, projectId), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`cloud-connect/scans → ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`);
    }
    return await res.json() as ScanStatusInfo;
  } catch {
    return mockCreateScan(projectId, req);
  }
}

export async function listScans(projectId: string): Promise<ScanStatusInfo[]> {
  try {
    const res = await fetch(withProject(`/scans`, projectId));
    if (!res.ok) throw new Error(`cloud-connect/scans → ${res.status}`);
    return await res.json() as ScanStatusInfo[];
  } catch {
    return readMockScans(projectId);
  }
}

export async function getScan(projectId: string, id: string): Promise<ScanStatusInfo> {
  try {
    const res = await fetch(withProject(`/scans/${id}`, projectId));
    if (!res.ok) throw new Error(`cloud-connect/scans/${id} → ${res.status}`);
    return await res.json() as ScanStatusInfo;
  } catch {
    const rec = readMockScans(projectId).find((s) => s.id === id);
    if (!rec) throw new Error("Scan not found.");
    return rec;
  }
}

export async function getInventory(projectId: string, scanId: string): Promise<ScanInventory> {
  try {
    const res = await fetch(withProject(`/scans/${scanId}/inventory`, projectId));
    if (!res.ok) throw new Error(`cloud-connect/scans/${scanId}/inventory → ${res.status}`);
    return await res.json() as ScanInventory;
  } catch {
    return { scan_id: scanId, resources: readMockInventory(projectId, scanId) };
  }
}

export async function generateImports(projectId: string, scanId: string, resourceIds?: string[]): Promise<ImportBundle> {
  try {
    const res = await fetch(withProject(`/scans/${scanId}/imports`, projectId), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ resource_ids: resourceIds ?? [] }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`cloud-connect/scans/${scanId}/imports → ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`);
    }
    return await res.json() as ImportBundle;
  } catch {
    return synthesizeImports(scanId, readMockInventory(projectId, scanId), resourceIds);
  }
}

/** Frontend-only Terraform-bundle synthesizer for the offline demo
 *  path. Same shape as the backend generator; smaller mapping table
 *  (top-10 resource kinds) — when the backend is reachable, the real
 *  generator's bundle ships through unchanged. */
function synthesizeImports(scanId: string, inventory: DiscoveredResource[], wanted?: string[]): ImportBundle {
  const want = wanted && wanted.length > 0 ? new Set(wanted) : null;
  const TF: Record<string, { tf: string; mod: "network" | "compute" | "data" | "security"; idFn?: (r: DiscoveredResource) => string }> = {
    "Microsoft.Network/virtualNetworks":        { tf: "azurerm_virtual_network", mod: "network" },
    "Microsoft.ContainerService/managedClusters": { tf: "azurerm_kubernetes_cluster", mod: "compute" },
    "Microsoft.Storage/storageAccounts":        { tf: "azurerm_storage_account", mod: "data" },
    "Microsoft.KeyVault/vaults":                { tf: "azurerm_key_vault", mod: "security" },
    "Microsoft.Sql/servers":                    { tf: "azurerm_mssql_server", mod: "data" },
    aws_vpc:                                    { tf: "aws_vpc", mod: "network", idFn: (r) => r.id.split(":").pop()!.split("/").pop()! },
    aws_eks_cluster:                            { tf: "aws_eks_cluster", mod: "compute", idFn: (r) => r.name },
    aws_s3_bucket:                              { tf: "aws_s3_bucket", mod: "data", idFn: (r) => r.name },
    aws_db_instance:                            { tf: "aws_db_instance", mod: "data", idFn: (r) => r.name },
    aws_lambda_function:                        { tf: "aws_lambda_function", mod: "compute", idFn: (r) => r.name },
  };
  const safe = (s: string) => s.toLowerCase().replace(/[^a-z0-9_-]/g, "_").replace(/^([0-9])/, "r_$1");
  const idOf = (r: DiscoveredResource): string => {
    const parts = r.id.split(":");
    return parts.length > 2 ? parts.slice(2).join(":") : r.id;
  };
  const picked: { r: DiscoveredResource; entry: typeof TF[keyof typeof TF] }[] = [];
  const skipped: DiscoveredResource[] = [];
  for (const r of inventory) {
    if (want && !want.has(r.id)) continue;
    if (r.kind === "ScanError") continue;
    const entry = TF[r.kind];
    if (!entry) { skipped.push(r); continue; }
    picked.push({ r, entry });
  }
  const byMod = new Map<string, { r: DiscoveredResource; entry: typeof TF[keyof typeof TF] }[]>();
  for (const item of picked) {
    if (!byMod.has(item.entry.mod)) byMod.set(item.entry.mod, []);
    byMod.get(item.entry.mod)!.push(item);
  }
  // versions.tf
  const clouds = new Set(picked.map((p) => p.r.cloud));
  const versions = ["terraform {", '  required_version = ">= 1.5.0"', "  required_providers {"];
  if (clouds.has("azure")) versions.push('    azurerm = { source = "hashicorp/azurerm", version = "~> 4.0" }');
  if (clouds.has("aws"))   versions.push('    aws     = { source = "hashicorp/aws",     version = "~> 5.0" }');
  versions.push("  }", "}", "");
  if (clouds.has("azure")) versions.push('provider "azurerm" { features {} }', "");
  if (clouds.has("aws"))   versions.push('provider "aws" {}', "");
  // main.tf
  const main: string[] = ["# Generated offline by MATRIX (frontend synthesizer)", ""];
  for (const [mod, items] of byMod) {
    main.push(`# ── ${mod} ──`);
    for (const { r, entry } of items) {
      const importId = entry.idFn ? entry.idFn(r) : idOf(r);
      main.push("import {", `  to = module.${mod}.${entry.tf}.${safe(r.name)}`, `  id = "${importId}"`, "}", "");
    }
  }
  for (const mod of byMod.keys()) main.push(`module "${mod}" { source = "./modules/${mod}" }`);
  const files: ImportBundleFile[] = [
    { path: "versions.tf", content: versions.join("\n"), language: "hcl" },
    { path: "main.tf", content: main.join("\n"), language: "hcl" },
  ];
  for (const [mod, items] of byMod) {
    const body: string[] = [`# modules/${mod}/main.tf — generated offline`, ""];
    for (const { r, entry } of items) {
      body.push(`resource "${entry.tf}" "${safe(r.name)}" {`,
                `  name = "${r.name}"`,
                `  # TODO: \`terraform plan\` will tell you which attributes to add.`,
                "}", "");
    }
    files.push({ path: `modules/${mod}/main.tf`, content: body.join("\n"), language: "hcl" });
  }
  files.push({
    path: "README.md",
    content: `# MATRIX — Terraform import bundle (offline synthesis)\n\n${picked.length} resources codified. Run \`terraform init\` then \`terraform plan\`.`,
    language: "markdown",
  });
  const notes = skipped.length > 0 ? `${skipped.length} resource(s) skipped — not yet in the offline synthesizer's mapping table.` : "";
  return { scan_id: scanId, files, primary: "main.tf", resource_count: picked.length, notes };
}

export async function getFindings(projectId: string, scanId: string): Promise<AssessmentReport> {
  try {
    const res = await fetch(withProject(`/scans/${scanId}/findings`, projectId));
    if (!res.ok) throw new Error(`cloud-connect/scans/${scanId}/findings → ${res.status}`);
    return await res.json() as AssessmentReport;
  } catch {
    // Offline: run a tiny frontend-side rule pass over the cached
    // mock inventory so the FindingsView shows something useful.
    return synthesizeFindings(scanId, readMockInventory(projectId, scanId));
  }
}

/** Frontend-side equivalent of the backend rule engine. Same rule
 *  ids + same shapes so the UI can't tell which side produced the
 *  report. Kept deliberately small (top-5 rules) — full engine lives
 *  server-side. */
function synthesizeFindings(scanId: string, inv: DiscoveredResource[]): AssessmentReport {
  const tag = (r: DiscoveredResource, k: string) =>
    r.tags.find((t) => t.key.toLowerCase() === k.toLowerCase())?.value;
  const findings: AssessmentFinding[] = [];
  const STORAGE = new Set(["Microsoft.Storage/storageAccounts", "aws_s3_bucket"]);
  const K8S = new Set(["Microsoft.ContainerService/managedClusters", "aws_eks_cluster"]);
  const DATA = new Set(["Microsoft.Sql/servers", "Microsoft.Sql/servers/databases", "Microsoft.DocumentDB/databaseAccounts", "Microsoft.Storage/storageAccounts", "aws_db_instance", "aws_s3_bucket", "aws_dynamodb_table"]);
  for (const r of inv) {
    if (STORAGE.has(r.kind) && r.public) {
      findings.push({ id: `risk.public-storage:${r.id}`, rule_id: "risk.public-storage", domain: "risk", severity: "critical", title: "Public storage exposed to internet", detail: `Storage '${r.name}' is reachable from the internet.`, resource_id: r.id, remediation_hint: "Disable public access; restrict via Private Endpoint / Block Public Access.", impact: [] });
    }
    if (r.encrypted === false) {
      findings.push({ id: `risk.no-encryption-at-rest:${r.id}`, rule_id: "risk.no-encryption-at-rest", domain: "risk", severity: "high", title: "Encryption-at-rest disabled", detail: `'${r.name}' reports encryption disabled.`, resource_id: r.id, remediation_hint: "Enable default encryption (SSE-KMS / Azure encryption blade).", impact: [] });
    }
    if (DATA.has(r.kind) && !tag(r, "compliance") && !tag(r, "data-class")) {
      findings.push({ id: `risk.no-compliance-tag-on-data:${r.id}`, rule_id: "risk.no-compliance-tag-on-data", domain: "risk", severity: "warn", title: "Untagged data resource", detail: `Data resource '${r.name}' has no compliance / data-class tag.`, resource_id: r.id, remediation_hint: "Tag with compliance=pci|hipaa|gdpr.", impact: [] });
    }
    if (tag(r, "status") === "archived") {
      findings.push({ id: `risk.archived-resource-still-running:${r.id}`, rule_id: "risk.archived-resource-still-running", domain: "risk", severity: "high", title: "Archived resource still running", detail: `'${r.name}' tagged status=archived but still provisioned.`, resource_id: r.id, remediation_hint: "Snapshot + delete.", impact: [{ key: "saving_usd_per_month", value: "280" }] });
    }
    if (K8S.has(r.kind) && ((tag(r, "env") || "").toLowerCase() === "dev" || (tag(r, "status") || "").toLowerCase() === "archived")) {
      findings.push({ id: `cost.idle-managed-k8s:${r.id}`, rule_id: "cost.idle-managed-k8s", domain: "cost", severity: "high", title: "Idle managed K8s cluster", detail: `Cluster '${r.name}' looks idle.`, resource_id: r.id, remediation_hint: "Drain + delete or scale to 1 node.", impact: [{ key: "saving_usd_per_month", value: "312" }] });
    }
  }
  const high = findings.filter((f) => f.severity === "high" || f.severity === "critical").length;
  const savings = findings.reduce((acc, f) => {
    const v = f.impact.find((x) => x.key === "saving_usd_per_month")?.value ?? "0";
    return acc + (parseInt(v) || 0);
  }, 0);
  const gaps = findings.filter((f) => f.domain === "compliance").length;
  return {
    scan_id: scanId,
    findings,
    high_severity_count: high,
    cost_saving_usd_per_month: savings,
    compliance_gaps_count: gaps,
    executive_summary: `${inv.length} resources scanned. ${findings.length} findings (offline synthesis).`,
  };
}

// ── Sync helpers for the cross-cutting search palette ─────────────────────
// These read directly from the offline-mock storage so the ⌘K palette
// can list findings without async. Now per-project — the palette
// iterates over every project to build the cross-cutting view.
export function listAllScansSync(projectId: string): ScanStatusInfo[] {
  return readMockScans(projectId);
}
export function listInventorySync(projectId: string, scanId: string): DiscoveredResource[] {
  return readMockInventory(projectId, scanId);
}
/** Run the offline rule pass against an arbitrary inventory list and
 *  return the same shape `getFindings` would. Useful for any caller
 *  that already has the inventory in hand. */
export function runFindingRulesSync(scanId: string, inv: DiscoveredResource[]): AssessmentReport {
  return synthesizeFindings(scanId, inv);
}

// ── Offline mock — scans + synthesized inventory (per-project) ─────────────

function readMockScans(projectId: string): ScanStatusInfo[] {
  try {
    const raw = localStorage.getItem(scanKey(projectId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ScanStatusInfo[]) : [];
  } catch { return []; }
}
function writeMockScans(projectId: string, list: ScanStatusInfo[]): void {
  try { localStorage.setItem(scanKey(projectId), JSON.stringify(list)); } catch (e) { console.error("Mock scans:", e); }
}
function readMockInventoryMap(projectId: string): Record<string, DiscoveredResource[]> {
  try {
    const raw = localStorage.getItem(invKey(projectId));
    return raw ? (JSON.parse(raw) as Record<string, DiscoveredResource[]>) : {};
  } catch { return {}; }
}
function writeMockInventoryMap(projectId: string, map: Record<string, DiscoveredResource[]>): void {
  try { localStorage.setItem(invKey(projectId), JSON.stringify(map)); } catch (e) { console.error("Mock inventory:", e); }
}
function readMockInventory(projectId: string, scanId: string): DiscoveredResource[] {
  return readMockInventoryMap(projectId)[scanId] ?? [];
}

function mockCreateScan(projectId: string, req: ScanRequest): ScanStatusInfo {
  const id = "scan_" + Math.random().toString(36).slice(2, 12);
  const started = new Date().toISOString();
  const resources = synthesizeMockResources(projectId, req);
  const status: ScanStatusInfo = {
    id, status: "done",
    connection_ids: req.connection_ids,
    started_at: started, finished_at: new Date().toISOString(),
    resource_count: resources.length, finding_count: 0,
    detail: "Offline mock scan — backend unreachable. Real Azure SDK scan runs when /api is up.",
  };
  writeMockScans(projectId, [status, ...readMockScans(projectId)]);
  const invMap = readMockInventoryMap(projectId);
  invMap[id] = resources;
  writeMockInventoryMap(projectId, invMap);
  return status;
}

/** Pure-frontend resource synthesizer — mirrors the backend mock
 *  catalogues for both Azure and AWS so a no-backend demo shows the
 *  same fixture set. We use the connection-ids in the request to
 *  decide which cloud(s) to synthesize; absent ids → emit both. */
function synthesizeMockResources(projectId: string, req: ScanRequest): DiscoveredResource[] {
  // Read the persisted mock connections so the demo path can echo
  // whichever clouds the user has configured. If none exist (e.g. the
  // user is browsing without setting one up), emit both.
  const conns = readMockConnections(projectId);
  const picked = new Set(req.connection_ids);
  const wantsAzure = conns.length === 0 || conns.some((c) => picked.has(c.id) && c.cloud === "azure");
  const wantsAws   = conns.length === 0 || conns.some((c) => picked.has(c.id) && c.cloud === "aws");
  const out: DiscoveredResource[] = [];
  if (wantsAzure) out.push(...synthesizeAzure());
  if (wantsAws)   out.push(...synthesizeAws());
  return out;
}

function synthesizeAzure(): DiscoveredResource[] {
  const sub = "00000000-0000-0000-0000-000000000000";
  const make = (
    kind: string, name: string, rg: string, region: string, opts: Partial<Omit<DiscoveredResource, "id" | "cloud" | "kind" | "name" | "region">> = {},
  ): DiscoveredResource => ({
    id: `azure:${kind}:/subscriptions/${sub}/resourceGroups/${rg}/providers/${kind}/${name}`,
    cloud: "azure", kind, name, region,
    vnet: opts.vnet ?? null,
    subnet: opts.subnet ?? null,
    public: opts.public ?? false,
    encrypted: opts.encrypted ?? null,
    last_modified: null,
    tags: opts.tags ?? [],
    raw_fields: [
      { key: "subscription_id", value: sub },
      { key: "resource_group", value: rg },
    ],
  });
  return [
    make("Microsoft.Network/virtualNetworks", "hub-vnet", "rg-payments-network", "eastus", { tags: [{ key: "env", value: "prod" }] }),
    make("Microsoft.Network/azureFirewalls", "afw-hub", "rg-payments-network", "eastus", { vnet: "hub-vnet", subnet: "AzureFirewallSubnet", public: true }),
    make("Microsoft.Network/virtualNetworks", "spoke-app-vnet", "rg-payments-app", "eastus"),
    make("Microsoft.ContainerService/managedClusters", "aks-payments-prod", "rg-payments-app", "eastus", { vnet: "spoke-app-vnet", subnet: "snet-app", encrypted: true, tags: [{ key: "env", value: "prod" }, { key: "workload", value: "payments-api" }] }),
    make("Microsoft.ContainerRegistry/registries", "acrpaymentsprod", "rg-payments-app", "eastus", { encrypted: true }),
    make("Microsoft.KeyVault/vaults", "kv-payments-prod", "rg-payments-app", "eastus", { encrypted: true, tags: [{ key: "compliance", value: "pci" }] }),
    make("Microsoft.Sql/servers", "sql-payments-prod", "rg-payments-data", "eastus", { encrypted: true }),
    make("Microsoft.Sql/servers/databases", "payments-db", "rg-payments-data", "eastus", { encrypted: true }),
    make("Microsoft.DocumentDB/databaseAccounts", "cosmos-payments-events", "rg-payments-data", "eastus", { encrypted: true }),
    make("Microsoft.Cache/Redis", "redis-payments", "rg-payments-data", "eastus", { encrypted: true }),
    make("Microsoft.Storage/storageAccounts", "stpaymentsdata", "rg-payments-data", "eastus", { encrypted: true }),
    make("Microsoft.Storage/storageAccounts", "stpaymentslogs", "rg-payments-data", "eastus", { public: true, encrypted: false }),
    make("Microsoft.OperationalInsights/workspaces", "log-payments-prod", "rg-payments-shared", "eastus", { encrypted: true }),
    make("Microsoft.ContainerService/managedClusters", "aks-dev-archived", "rg-payments-dev", "eastus", { encrypted: true, tags: [{ key: "env", value: "dev" }, { key: "status", value: "archived" }] }),
    make("Microsoft.Network/virtualNetworks", "hub-vnet-eu", "rg-payments-network", "westeurope"),
    make("Microsoft.ContainerService/managedClusters", "aks-payments-dr", "rg-payments-app-dr", "westeurope", { encrypted: true }),
  ];
}

function synthesizeAws(): DiscoveredResource[] {
  const acct = "123456789012";
  const arn = (kind: string, name: string, region: string): string => {
    switch (kind) {
      case "aws_instance":        return `arn:aws:ec2:${region}:${acct}:instance/${name}`;
      case "aws_vpc":             return `arn:aws:ec2:${region}:${acct}:vpc/${name}`;
      case "aws_s3_bucket":       return `arn:aws:s3:::${name}`;
      case "aws_db_instance":     return `arn:aws:rds:${region}:${acct}:db:${name}`;
      case "aws_lambda_function": return `arn:aws:lambda:${region}:${acct}:function:${name}`;
      case "aws_eks_cluster":     return `arn:aws:eks:${region}:${acct}:cluster/${name}`;
      case "aws_lb":              return `arn:aws:elasticloadbalancing:${region}:${acct}:loadbalancer/${name}`;
      case "aws_kms_key":         return `arn:aws:kms:${region}:${acct}:key/${name}`;
      default:                    return `arn:aws:unknown:${region}:${acct}:${kind}/${name}`;
    }
  };
  const make = (
    kind: string, name: string, region: string, opts: Partial<Omit<DiscoveredResource, "id" | "cloud" | "kind" | "name" | "region">> = {},
  ): DiscoveredResource => ({
    id: `aws:${kind}:${arn(kind, name, region)}`,
    cloud: "aws", kind, name, region,
    vnet: opts.vnet ?? null,
    subnet: opts.subnet ?? null,
    public: opts.public ?? false,
    encrypted: opts.encrypted ?? null,
    last_modified: null,
    tags: opts.tags ?? [],
    raw_fields: [{ key: "account_id", value: acct }],
  });
  return [
    make("aws_vpc", "vpc-payments-prod", "us-east-1", { tags: [{ key: "env", value: "prod" }] }),
    make("aws_eks_cluster", "eks-payments-prod", "us-east-1", { vnet: "vpc-payments-prod", encrypted: true, tags: [{ key: "env", value: "prod" }, { key: "workload", value: "payments-api" }] }),
    make("aws_eks_cluster", "eks-dev-archived", "us-east-1", { vnet: "vpc-payments-prod", encrypted: true, tags: [{ key: "env", value: "dev" }, { key: "status", value: "archived" }] }),
    make("aws_instance", "ec2-bastion", "us-east-1", { vnet: "vpc-payments-prod", subnet: "subnet-public", public: true }),
    make("aws_instance", "ec2-payments-batch", "us-east-1", { vnet: "vpc-payments-prod", subnet: "subnet-private-app" }),
    make("aws_lambda_function", "fn-payments-webhook", "us-east-1", { vnet: "vpc-payments-prod" }),
    make("aws_lb", "alb-payments-edge", "us-east-1", { vnet: "vpc-payments-prod", public: true }),
    make("aws_db_instance", "rds-payments-prod", "us-east-1", { vnet: "vpc-payments-prod", encrypted: true, tags: [{ key: "compliance", value: "pci" }] }),
    make("aws_s3_bucket", "payments-data-prod", "us-east-1", { encrypted: true, tags: [{ key: "compliance", value: "pci" }] }),
    make("aws_s3_bucket", "payments-logs", "us-east-1", { public: true, encrypted: false }),
    make("aws_kms_key", "key-payments-data", "us-east-1"),
    make("aws_vpc", "vpc-payments-dr", "eu-west-1", { tags: [{ key: "env", value: "dr" }] }),
    make("aws_eks_cluster", "eks-payments-dr", "eu-west-1", { vnet: "vpc-payments-dr", encrypted: true }),
    make("aws_s3_bucket", "payments-data-dr", "eu-west-1", { encrypted: true }),
  ];
}
