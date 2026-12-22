// Deterministic stand-in for the AI planner. v2 rewrite — the planner
// is now DROPDOWN-DRIVEN and honours Strict Mode.
//
//   • Free-text objective is still the seed (the user describes what
//     they want in plain English).
//   • Structured requirements come from explicit dropdowns: envType,
//     scope, networking, multiEnv, region, mode, strictMode (declared
//     on PlanRequirements in lib/projects.ts).
//   • Output markdown is built from those typed inputs — NOT from
//     scanning the free-text for keywords like before. The old
//     keyword scan now only feeds a "detected" hint that the UI
//     surfaces but does NOT override the user.
//   • Strict Mode means the generator emits ONLY what the user
//     explicitly named in the objective + the chosen networking
//     posture — no auto-added Key Vault, Log Analytics, Defender,
//     hub-spoke, etc. The user is the source of truth.
//
// When the typed fields are missing (older locked plans), the legacy
// inference path is used so persisted data keeps working.
import type {
  Cloud, IacFormat, PlanRequirements, Project, ProjectPlan,
  EnvType, NetworkingScope, PlanMode, ServiceScope,
} from "../../lib/projects";
import { CLOUD_META, IAC_META } from "../../lib/projects";
import { REGION_BY_CLOUD } from "./project-rules";

const has = (s: string, ...kw: string[]) => kw.some((k) => s.includes(k));

const DEFAULT_REGION: Record<Cloud, string> = { azure: "East US", aws: "us-east-1", gcp: "us-central1" };
const DR_REGION: Record<Cloud, string> = { azure: "West Europe", aws: "eu-west-1", gcp: "europe-west1" };

// Representative managed services per cloud, used to make the plan
// concrete when the user picks a non-Minimal scope.
const SERVICES: Record<Cloud, { k8s: string; data: string; warehouse: string; ai: string; secrets: string; waf: string; monitor: string }> = {
  azure: { k8s: "AKS", data: "ADLS Gen2", warehouse: "Azure Databricks", ai: "Azure OpenAI", secrets: "Key Vault", waf: "Application Gateway + WAF", monitor: "Azure Monitor / Log Analytics" },
  aws:   { k8s: "EKS", data: "S3",         warehouse: "Redshift",        ai: "Bedrock",       secrets: "KMS + Secrets Manager", waf: "ALB + AWS WAF",        monitor: "CloudWatch" },
  gcp:   { k8s: "GKE", data: "Cloud Storage", warehouse: "BigQuery",     ai: "Vertex AI",     secrets: "Cloud KMS",            waf: "Cloud Load Balancing + Cloud Armor", monitor: "Cloud Monitoring" },
};


// ─── Public helpers used by the Planning UI ─────────────────────────

/** Find the user-chosen region inside the free-text objective.
 *  Returns the canonical region name when matched, else null.
 *  This is what the dropdown's "auto-detect from objective" path
 *  uses — it doesn't override the dropdown silently like before. */
export function detectRegionInObjective(objective: string, regions: string[]): string | null {
  const s = objective.toLowerCase();
  for (const r of regions) {
    const slug = r.toLowerCase();
    if (s.includes(slug)) return r;
    // Loose match for AWS-style slugs ("central india" → "ap-south-1").
    if (slug.includes(" ")) {
      const compact = slug.replace(/\s+/g, "");
      if (s.replace(/\s+/g, "").includes(compact)) return r;
    }
  }
  return null;
}


/** Suggest sensible dropdown values purely from the objective text +
 *  cloud. Used to pre-fill the dropdowns the FIRST time the user
 *  opens Planning — they can override anything. Never called on
 *  subsequent renders so user choices stick. */
export function suggestDropdowns(
  objective: string,
  cloud: Cloud,
  regionCatalog: string[],
): {
  envType: EnvType;
  scope: ServiceScope;
  networking: NetworkingScope;
  multiEnv: boolean;
  mode: PlanMode;
  region: string;
  strictMode: boolean;
} {
  const s = objective.toLowerCase();
  const isPoc = has(s, "poc", "proof of concept", "demo", "test", "quick", "minimal", "tiny", "spike", "playground", "throwaway", "just for");
  const isProd = has(s, "production", "prod", "customer-facing", "ga ", "go live", "enterprise");
  const wantsPrivate = has(s, "private", "no public", "internal only");
  const wantsMultiEnv = has(s, "multi-env", "multi env", "dev/qa", "promotion", "dev qa prod");
  const wantsHa = has(s, "ha", "high availability", "multi-region", "multi region", "dr", "disaster", "resilient");
  const envType: EnvType =
    isProd ? "production"
    : isPoc ? "poc"
    : wantsMultiEnv ? "dev"
    : "dev";
  const mode: PlanMode = isPoc ? "quick" : isProd ? "best-practice" : "quick";
  const scope: ServiceScope =
    isPoc ? "minimal"
    : isProd || wantsHa ? "enterprise"
    : "recommended";
  const networking: NetworkingScope =
    wantsPrivate || isProd ? "advanced"
    : isPoc ? "none"
    : "basic";
  const region = detectRegionInObjective(objective, regionCatalog) ?? DEFAULT_REGION[cloud];
  return {
    envType, scope, networking, multiEnv: wantsMultiEnv || isProd,
    mode, region,
    strictMode: isPoc, // POC briefs default to strict; user can flip
  };
}


// ─── inferRequirements (legacy) — kept for back-compat ──────────────
// Older callers + older locked plans went through this path. v2 leaves
// the body alone but adds the new typed fields so the new generator
// has everything it needs on first call.

/** AI pre-fill: derive structured requirements from a free-text
 *  objective. Returns the legacy 5 string fields populated as before
 *  for back-compat, PLUS the typed v2 fields seeded via
 *  suggestDropdowns. */
export function inferRequirements(objective: string, cloud: Cloud): PlanRequirements {
  const s = objective.toLowerCase();
  const workloads =
    has(s, "kubernetes", "k8s", "aks", "eks", "gke", "container", "microservice") ? "Containerized microservices on managed Kubernetes"
    : has(s, "ai", "ml", "gpu", "inference", "model", "llm", "openai", "databricks") ? "AI/ML inference + training workloads"
    : has(s, "data", "lake", "lakehouse", "analytics", "warehouse", "etl") ? "Data platform / lakehouse + analytics"
    : "Web application + API services";
  const compliance =
    has(s, "pci", "payment", "bank", "card") ? "PCI-DSS"
    : has(s, "hipaa", "health", "phi") ? "HIPAA"
    : has(s, "gdpr") ? "GDPR"
    : has(s, "soc2", "soc 2") ? "SOC 2"
    : "CAF baseline (no specific framework)";
  // Seed v2 dropdown defaults from the same heuristics so the UI
  // lands on a reasonable first pick. The user can override before
  // generating.
  const dd = suggestDropdowns(objective, cloud, REGION_BY_CLOUD[cloud]);

  const regionsStr = dd.multiEnv && dd.envType === "production"
    ? `Multi-region — ${dd.region} (primary) + ${DR_REGION[cloud]} (DR)`
    : `Single region — ${dd.region}`;

  const scale =
    dd.envType === "production" ? "Production / HA with autoscaling"
    : dd.envType === "poc" ? "POC (single environment, minimal)"
    : "Standard (single environment scale)";

  const constraintParts: string[] = [];
  constraintParts.push(dd.mode === "quick" ? "Quick mode (POC scope)" : "Best Practice (CAF / Well-Architected)");
  if (dd.scope === "minimal") constraintParts.push("Strict scope — only explicitly requested services");
  if (dd.networking === "none") constraintParts.push("No networking (default managed)");
  else if (dd.networking === "advanced") constraintParts.push("Private networking only (hub-spoke + PE)");
  if (dd.strictMode) constraintParts.push("Strict mode (no auto-added services)");

  return {
    workloads,
    compliance,
    regions: regionsStr,
    scale,
    constraints: constraintParts.join(". "),
    envType: dd.envType,
    scope: dd.scope,
    networking: dd.networking,
    multiEnv: dd.multiEnv,
    mode: dd.mode,
    strictMode: dd.strictMode,
    region: dd.region,
  };
}


// ─── Plan content generation (v2 — dropdown-driven) ─────────────────

/** Service entry with provenance so the rendered plan can say why
 *  each line was included. Drives the "Why this is included?"
 *  tooltip when surfaced in a richer UI. */
interface PlannedService {
  name: string;
  category: "compute" | "data" | "ai" | "storage" | "security" | "networking" | "observability";
  /** Free-text reason — what triggered the inclusion. The UI shows
   *  this in a tooltip so the user always knows the source. */
  reason: string;
}


/** Detect named services in the objective so Strict Mode can emit
 *  EXACTLY those and nothing else. Supports the most common Azure
 *  AI/data services since that's the most-asked POC shape; extend
 *  per cloud as needed. */
function detectNamedServices(objective: string, cloud: Cloud): PlannedService[] {
  // Pad with spaces so leading/trailing-space patterns (like ` vm `)
  // hit at the start/end of the objective too.
  const s = ` ${objective.toLowerCase()} `;
  const found: PlannedService[] = [];
  const want = (kw: string[], svc: Omit<PlannedService, "reason">) => {
    if (kw.some((k) => s.includes(k))) {
      found.push({ ...svc, reason: `Named in your objective ("${kw.find((k) => s.includes(k))!}").` });
    }
  };
  // Kept aligned with sample-arch.ts's detectNamedServices — same
  // keyword sets so the plan markdown and the canvas show the same
  // service list. Typo aliases live here too (real users typed
  // 'datarbicks' / 'open ai' / 'gpt4').
  if (cloud === "azure") {
    want(["databricks", "datarbicks", "data bricks", "data-bricks", "dbx"], { name: "Azure Databricks Workspace", category: "data" });
    want(["azure openai", "openai", "open ai", "open-ai", "gpt-4", "gpt-4o", "gpt 4", "gpt4", "azure ai studio"], { name: "Azure OpenAI", category: "ai" });
    want(["ai foundry"], { name: "Azure AI Foundry", category: "ai" });
    want(["ai search", "cognitive search"], { name: "Azure AI Search", category: "ai" });
    want(["synapse"],           { name: "Azure Synapse Analytics", category: "data" });
    want(["data factory", "adf"], { name: "Azure Data Factory", category: "data" });
    want(["adls", "data lake storage"], { name: "ADLS Gen2", category: "storage" });
    want(["aks", "kubernetes", "k8s", "azure kubernetes service"], { name: "Azure Kubernetes Service (AKS)", category: "compute" });
    want(["app service", "web app"], { name: "Azure App Service", category: "compute" });
    // Match "virtual machine(s)" / "VM" / "VMs" / "azure vm". Padded
    // " vm " avoids accidental matches inside "vmware" or "vmm".
    want(["virtual machine", " vm ", " vms ", " vm,", " vms,", "azure vm"], { name: "Azure Virtual Machine", category: "compute" });
    want(["postgres", "postgresql"], { name: "Azure Database for PostgreSQL", category: "data" });
    want(["cosmos"],            { name: "Azure Cosmos DB", category: "data" });
    want(["sql server", "sql database", " sql "], { name: "Azure SQL Database", category: "data" });
    want(["redis"],             { name: "Azure Cache for Redis", category: "data" });
    want(["storage account", "blob storage"], { name: "Storage Account", category: "storage" });
    want(["key vault"],         { name: "Azure Key Vault", category: "security" });
    want(["log analytics", "azure monitor", "monitor"], { name: "Log Analytics Workspace", category: "observability" });
  } else if (cloud === "aws") {
    want(["eks"],               { name: "Amazon EKS", category: "compute" });
    want(["ec2"],                { name: "Amazon EC2", category: "compute" });
    want(["lambda"],            { name: "AWS Lambda", category: "compute" });
    want([" s3", " s3 ", "amazon s3"], { name: "Amazon S3", category: "storage" });
    want(["rds", "aurora"],     { name: "Amazon RDS", category: "data" });
    want(["redshift"],          { name: "Amazon Redshift", category: "data" });
    want(["dynamodb"],          { name: "Amazon DynamoDB", category: "data" });
    want(["bedrock"],           { name: "Amazon Bedrock", category: "ai" });
    want(["sagemaker"],         { name: "Amazon SageMaker", category: "ai" });
    want(["elasticache"],       { name: "Amazon ElastiCache", category: "data" });
    want(["kms"],               { name: "AWS KMS", category: "security" });
    want(["cloudwatch", "cloud watch"], { name: "Amazon CloudWatch", category: "observability" });
  } else {
    want(["gke", "google kubernetes engine"], { name: "Google Kubernetes Engine (GKE)", category: "compute" });
    want(["cloud run"],         { name: "Cloud Run", category: "compute" });
    want(["bigquery"],          { name: "BigQuery", category: "data" });
    want(["cloud storage", "gcs"], { name: "Cloud Storage", category: "storage" });
    want(["vertex"],            { name: "Vertex AI", category: "ai" });
    want(["cloud sql"],         { name: "Cloud SQL", category: "data" });
    want(["cloud kms"],         { name: "Cloud KMS", category: "security" });
  }
  return found;
}


/** Build the full plan markdown from the dropdown-driven requirements.
 *  Strict Mode + Minimal Scope = render ONLY the user-named services.
 *  Recommended/Enterprise scope add supporting layers with explicit
 *  "Added because: …" reasons attached to each line.
 *
 *  `extractionOverride` lets the LLM-driven path inject its result
 *  in place of the regex detector. When supplied, the plan markdown
 *  uses those services + tags the QA section as AI-detected. */
export function generatePlanContent(
  project: Pick<Project, "name" | "cloud" | "iacFormat">,
  objective: string,
  req: PlanRequirements,
  extractionOverride?: PlannedService[],
  source: "ai" | "regex" = "regex",
  rawExtraction?: ServiceExtraction | null,
): string {
  const cloud = project.cloud;
  const svc = SERVICES[cloud];
  const cloudLabel = CLOUD_META[cloud].label;
  const iac = IAC_META[project.iacFormat ?? "terraform"].label;

  // Resolve the effective dropdown values. Older locked plans without
  // the typed fields fall back to legacy heuristics so they don't
  // crash or render emptily.
  const envType: EnvType = req.envType ?? (req.scale?.toLowerCase().includes("production") ? "production" : "dev");
  const mode: PlanMode = req.mode ?? (req.constraints?.toLowerCase().includes("best practice") ? "best-practice" : "quick");
  const scope: ServiceScope = req.scope ?? (mode === "best-practice" ? "enterprise" : "recommended");
  const networking: NetworkingScope = req.networking ?? (req.constraints?.toLowerCase().includes("private") ? "advanced" : "basic");
  const strictMode = req.strictMode ?? (scope === "minimal" && mode === "quick");
  const multiEnv = req.multiEnv ?? false;
  const region = req.region ?? DEFAULT_REGION[cloud];

  // LLM extraction wins when supplied — fall back to the regex
  // detector when it's absent (Foundry down, caller didn't await
  // the async path, legacy projects). Same downstream code either
  // way — the LLM path just pre-feeds a better list.
  const named = extractionOverride ?? detectNamedServices(objective, cloud);

  // Prescriptive brief = the user named specific services. Treat that
  // as their final word: respect the list verbatim, no enterprise
  // template padding. The enterprise auto-adds (Key Vault, Log
  // Analytics, WAF) are reserved for vague briefs ("give me an
  // enterprise landing zone") where the user gave us nothing to
  // ground on. Naming services is the implicit opt-out from the
  // template — the user explicitly typed what they want.
  //
  // Only auto-add allowed for prescriptive briefs: a Storage Account
  // when the brief has a data/AI workload but no storage. That's
  // the one safety net most users actually want (data workloads
  // genuinely need durable storage).
  const prescriptive = named.length > 0;

  // Build the service list in priority order:
  //   1. Always include user-named services.
  //   2. If Strict Mode is OFF and scope > minimal, add supporting
  //      services flagged as "Added because: …".
  const planned: PlannedService[] = [...named];

  // Storage backfill — the one auto-add we keep even for prescriptive
  // briefs. Data/AI workloads without storage in the named list get
  // a Storage Account added. Strict mode opts out.
  if (!strictMode && (scope === "recommended" || scope === "enterprise")) {
    const hasData = named.some((n) => n.category === "data" || n.category === "ai");
    const hasStorage = named.some((n) => n.category === "storage");
    if (hasData && !hasStorage) {
      planned.push({
        name: svc.data,
        category: "storage",
        reason: `Added because: Data/AI workload needs durable storage. (Disable by adding "${svc.data}" or its equivalent to your brief, or turning Strict Mode ON.)`,
      });
    }
  }

  // Enterprise safety net — ONLY when the brief is vague (no named
  // services). When the user listed specific services, treat it as
  // an opt-out from the template; we don't bolt on Key Vault, Log
  // Analytics, or WAF behind their back. Re-enable by clearing the
  // brief of service names.
  if (!strictMode && scope === "enterprise" && !prescriptive) {
    planned.push({ name: svc.secrets,  category: "security",      reason: "Added because: Enterprise scope (secrets management baseline)." });
    planned.push({ name: svc.monitor,  category: "observability", reason: "Added because: Enterprise scope (observability baseline)." });
    if (networking === "advanced") {
      planned.push({ name: svc.waf, category: "networking", reason: "Added because: Advanced networking + Enterprise scope (edge WAF + ingress)." });
    }
  }

  // Final dedupe — case-insensitive on the service name. Defends
  // against legacy reasons or future enterprise auto-adds adding a
  // service the user already named with a slightly different
  // capitalisation.
  const seen = new Set<string>();
  for (let i = planned.length - 1; i >= 0; i--) {
    const key = planned[i].name.toLowerCase().trim();
    if (seen.has(key)) planned.splice(i, 1);
    else seen.add(key);
  }

  // Networking line + topology — driven by the dropdown, not by free text.
  const networkingLine =
    networking === "none"
      ? "- **Networking:** Default managed networking — no VNet / VPC, services use their built-in public endpoints."
      : networking === "basic"
        ? `- **Networking:** Single ${cloudLabel} VNet with public ingress restricted to needed services. No hub-spoke.`
        : `- **Networking:** Hub-spoke topology. Private endpoints on every PaaS surface; no public ingress except a WAF.`;

  // Environment line — single vs multi.
  // Environment line — list the envs actually detected from the
  // brief, not a hardcoded DEV/QA/UAT/PROD. When the LLM extraction
  // detected env labels, use those. Otherwise mirror the dropdown
  // (single vs multi). The previous hardcoded list was the source of
  // the "I asked for 3 envs, got 4" bug.
  const detectedEnvs = rawExtraction?.detected_environments ?? [];
  const envLine = detectedEnvs.length > 0
    ? `- **Environments:** ${detectedEnvs.map((e) => e.toUpperCase()).join(" → ")}, identical topology with environment-scoped sizing/policy/cost.`
    : multiEnv
      ? "- **Environments:** Multi-env (Dev / Prod), identical topology with environment-scoped sizing/policy/cost."
      : `- **Environments:** Single ${envType.toUpperCase()} environment.`;

  // Region line — DR comes from the LLM extraction (or stays absent
  // when the brief didn't ask for it). v2 removed the "production +
  // multi-env auto-adds DR" surprise; DR is now ONLY rendered when
  // the extractor pulled a `dr_region` from the brief.
  const drFromExtraction = (rawExtraction?.dr_region ?? "").trim();
  const regionsLine = drFromExtraction
    ? `- **Regions:** ${region} (primary) + ${drFromExtraction} (DR — same topology mirrored, cross-region peering).`
    : `- **Regions:** Single region — ${region}.`;

  // Compose the plan body. Each architecture line shows the service +
  // its reason in parentheses so "Why included?" is answered inline.
  const archLines = planned.length === 0
    ? [`- _No services named in your objective and Strict Mode / Minimal scope active — nothing to provision. Add services to the objective and Regenerate._`]
    : planned.map((p) => `- **${p.name}** _(${p.category})_  \n  · _${p.reason}_`);

  const strictBanner = strictMode
    ? `\n> 🔒 **Strict Mode is ON.** The plan contains ONLY services you named in the objective. To get supporting services / best-practice scaffolding, turn Strict Mode OFF or raise the Service Scope.`
    : "";
  const modeBanner = `\n> ⚙️ **${envType.toUpperCase()}** · ${mode === "quick" ? "Quick mode" : "Best Practice mode"} · Scope: **${scope}** · Networking: **${networking}** · ${multiEnv ? "Multi-env" : "Single-env"}`;

  return [
    `# ${project.name} — Project Plan`,
    ``,
    `> Target cloud: **${cloudLabel}** · IaC: **${iac}** · Status: _draft_`,
    modeBanner,
    strictBanner,
    ``,
    `## 1. Objective`,
    objective.trim() || "_Describe what you want to build._",
    ``,
    `## 2. Requirements (from your dropdowns)`,
    `- **Environment:** ${envType}`,
    `- **Service scope:** ${scope}`,
    `- **Networking:** ${networking}`,
    `- **Multi-env:** ${multiEnv ? "yes" : "no"}`,
    `- **Region:** ${region}`,
    `- **Compliance:** ${req.compliance}`,
    `- **Strict mode:** ${strictMode ? "ON — no extras" : "OFF — supporting services allowed"}`,
    ``,
    `## 3. Architecture`,
    ...archLines,
    ``,
    // QA Agent confirmation block — explicit list of what the planner
    // extracted from the objective + a preview of how those services
    // will be laid out across the canvas. The user confirms BOTH
    // before locking. If a service is missing from the detected
    // list, the brief needs rewording (or a detector keyword
    // adding). If a service ends up in the wrong VNet, the brief
    // didn't make the placement clear.
    `## 4. QA — what we extracted from your brief`,
    source === "ai"
      ? `_Source: **AI extractor** (LLM read your brief, resolved aliases, picked hub-vs-spoke placement)._`
      : `_Source: **regex detector** (keyword match — LLM was unavailable, falling back to deterministic patterns)._`,
    ``,
    named.length === 0
      ? `_No services explicitly named. The planner will use scope defaults._`
      // Dedupe by name — the LLM emits one entry per (service,
      // placement) so a service in both hub+spoke appears twice in
      // `named`. The Detected list should show each unique service
      // once. (Section 3 above + the topology preview below carry
      // the placement detail.)
      : (() => {
          const seenDet = new Set<string>();
          const uniq: PlannedService[] = [];
          for (const n of named) {
            if (seenDet.has(n.name)) continue;
            seenDet.add(n.name);
            uniq.push(n);
          }
          return `**Detected services:**\n${uniq.map((n) => `- ✓ **${n.name}** _(${n.category})_`).join("\n")}`;
        })(),
    ``,
    ...buildTopologyPreview(objective, named, rawExtraction).map((line) => line),
    ``,
    `## 5. Networking & environments`,
    networkingLine,
    regionsLine,
    envLine,
    ``,
    `## 6. Delivery (IaC & CI/CD)`,
    `- Generate **${iac}** from the Architecture Studio (one-way for now).`,
    `- GitOps PR flow: fmt/validate → security scan → gated apply.`,
    ``,
    `## 7. Next step`,
    `Lock this plan to generate the **${cloudLabel}** architecture in the Architecture Studio. The Studio runs a QA pass after generation — any missing/unexpected services land in a banner above the canvas.`,
  ].join("\n");
}


/** Condense a locked plan into a prompt that buildProjectArchitecture
 *  understands. v2: also encodes the strict-mode + scope signals into
 *  the prompt so the backend agent has them. */
/** Topology preview lines for the plan markdown.
 *
 * Mirrors sample-arch.ts's hub-spoke decisions (same regexes for
 * "hub" / "central" / "transit" segments, same env detection) so the
 * user sees the same layout in the plan that the canvas will render.
 * Hidden when the brief doesn't ask for hub-spoke topology.
 */
function buildTopologyPreview(
  objective: string,
  named: PlannedService[],
  extraction?: ServiceExtraction | null,
): string[] {
  if (named.length === 0) return [];
  const p = objective.toLowerCase();
  // LLM extraction wins for hub-detection — operator's `topology_hint`
  // is the authoritative signal. Regex fallback for legacy / extraction-
  // less paths.
  const wantsHub = extraction
    ? extraction.topology_hint === "hub-spoke"
    : /\bhub(\s|-|&)?(and|spoke)|\bcentral\b|\btransit\b/i.test(p);
  if (!wantsHub) return [];

  // Environments — LLM extraction first, regex fallback. Title-case
  // for display.
  const envsLower: string[] = extraction && extraction.detected_environments.length > 0
    ? [...extraction.detected_environments]
    : (() => {
        const e: string[] = [];
        if (/\b(dev|development)\b/i.test(p))     e.push("dev");
        if (/\bqa\b/i.test(p))                    e.push("qa");
        if (/\buat\b/i.test(p))                   e.push("uat");
        if (/\b(stag|staging)\b/i.test(p))        e.push("staging");
        if (/\b(prod|production)\b/i.test(p))     e.push("prod");
        return e.length > 0 ? e : ["main"];
      })();
  const envs = envsLower.map((e) => e.charAt(0).toUpperCase() + e.slice(1));

  // Split — LLM placement is authoritative when extraction present.
  // The LLM emits one entry per (service, placement, env-tuple) so
  // hub services + spoke services are already pre-bucketed. Important:
  // a service in BOTH hub and spoke (e.g. central Databricks +
  // per-env Databricks) appears twice in extraction.services. The
  // topology preview should show it ONCE in each bucket — dedupe
  // by name within each list. Before this dedupe, the preview read
  // "Hub: Databricks, AppGW, APIM, Databricks" (duplicate).
  let hubSvcs: PlannedService[];
  let spokeSvcs: PlannedService[];
  if (extraction) {
    const hubSet = new Set<string>();
    const spokeSet = new Set<string>();
    for (const svc of extraction.services) {
      if (svc.placement === "hub") hubSet.add(svc.name);
      else if (svc.placement === "spoke") spokeSet.add(svc.name);
      else if (svc.placement === "either") spokeSet.add(svc.name); // default to spokes
    }
    const seenHub = new Set<string>();
    const seenSpoke = new Set<string>();
    hubSvcs = named.filter((n) => {
      if (!hubSet.has(n.name) || seenHub.has(n.name)) return false;
      seenHub.add(n.name);
      return true;
    });
    spokeSvcs = named.filter((n) => {
      if (!spokeSet.has(n.name) || seenSpoke.has(n.name)) return false;
      seenSpoke.add(n.name);
      return true;
    });
  } else {
    // Regex fallback — original sentence-scanning heuristic.
    const segments = objective
      .split(/(?:\n\s*#{1,6}\s+)|(?:\n\s*\*\*[^*]+\*\*\s*\n)|(?:[.;]\s+)|(?:,\s+)/i)
      .map((s) => s.trim())
      .filter(Boolean);
    const isHub = (text: string) => /\b(hub|central|transit|shared\s+(?:across|between))\b/i.test(text);
    const isSpoke = (text: string) => /\b(spoke|workload|environment|dev\b|development|prod\b|production|qa|uat|staging)\b/i.test(text);
    const hubMentions = new Set<string>();
    const spokeMentions = new Set<string>();
    for (const seg of segments) {
      const segLower = seg.toLowerCase();
      const inHub = isHub(segLower);
      const inSpoke = isSpoke(segLower);
      if (!inHub && !inSpoke) continue;
      for (const svc of named) {
        if (!segLower.includes(svc.name.toLowerCase())) continue;
        if (inHub) hubMentions.add(svc.name);
        if (inSpoke) spokeMentions.add(svc.name);
      }
    }
    hubSvcs = named.filter((n) => hubMentions.has(n.name));
    spokeSvcs = named.filter((n) =>
      spokeMentions.has(n.name) || (!hubMentions.has(n.name) && !spokeMentions.has(n.name)),
    );
  }

  const fmt = (svcs: PlannedService[]) => svcs.length === 0
    ? "_(nothing placed — peering only)_"
    : svcs.map((s) => s.name).join(", ");

  const drLine = extraction?.dr_region
    ? [`- 🌐 **DR mirror**: ${extraction.dr_region} (same topology, cross-region peering)`]
    : [];

  const lines = [
    "**Topology preview** (regenerate the plan to refresh after editing the brief):",
    `- 🏛️ **Hub**: ${fmt(hubSvcs)}`,
    ...envs.map((env) => `- 🔌 **${env} spoke**: ${fmt(spokeSvcs)}`),
    ...drLine,
  ];
  // Sanity hint — when something looks off (no hub services, brief
  // mentions "central" + a service), tell the user how to fix it.
  if (hubSvcs.length === 0 && /\b(central|transit|shared)\b/i.test(p)) {
    lines.push(
      `> ⚠️ The brief mentions a central/transit hub but no service was placed in it. Rephrase a service line as e.g. _"central <Service> in the hub"_ and regenerate.`,
    );
  }
  return lines;
}


// ─── LLM-driven extraction (async wrapper around generatePlanContent) ─
//
// Called by the Planning UI's "Generate plan" button. Tries the
// backend's /api/agents/extract-services endpoint first — the LLM
// reads aliases, hub/spoke placement, and per-env mapping the regex
// detector can't. Falls back to the regex path when the backend is
// unreachable or the response is malformed, so the surface stays
// usable offline.


import type { ServiceCategory as LlmCategory, ServiceExtraction, ExtractedService } from "../../lib/api/agents";

/** Map the LLM's category vocabulary to PlannedService's category. */
function _llmCatToPlanned(c: LlmCategory): PlannedService["category"] {
  // The two vocabularies are almost identical; "integration" + "ai-foundry"
  // collapse to existing buckets to avoid breaking the markdown layout.
  switch (c) {
    case "ai-foundry": return "ai";
    case "integration": return "compute"; // ACR / Service Bus / Logic Apps render as compute-adjacent
    default: return c as PlannedService["category"];
  }
}

/** Convert the LLM extraction into PlannedService[] so the rest of
 *  plan-gen works unchanged. The reason string carries placement +
 *  env hints so the rendered markdown explains WHY the service was
 *  picked — same UX as the regex path's "Named in your objective" line. */
export function plannedFromExtraction(extraction: ServiceExtraction): PlannedService[] {
  const out: PlannedService[] = [];
  const seen = new Set<string>();
  for (const svc of extraction.services) {
    // Dedupe at the (name + placement) level so a service listed in
    // BOTH hub and spoke shows up twice (correct), but the same
    // name+placement combo doesn't repeat (would happen if the LLM
    // emits duplicates).
    const key = `${svc.name.toLowerCase()}|${svc.placement}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const envPart = svc.environments.length === 0
      ? "(env-agnostic)"
      : svc.environments.includes("all")
        ? "all envs"
        : svc.environments.join(", ");
    const placementPart = svc.placement === "either" ? "" : `${svc.placement}, `;
    out.push({
      name: svc.name,
      category: _llmCatToPlanned(svc.category),
      reason: `Detected by AI: ${placementPart}${envPart}. "${svc.reason}"`,
    });
  }
  return out;
}

/** Plan-generation entry point that prefers the LLM extractor and
 *  falls back to the regex detector. UI callers should await this
 *  instead of the sync generatePlanContent. Returns the plan
 *  markdown plus the extraction (when the AI path succeeded), so
 *  the caller can persist it on the ProjectPlan for the canvas. */
export async function generatePlanContentWithAi(
  project: Pick<Project, "name" | "cloud" | "iacFormat">,
  objective: string,
  req: PlanRequirements,
): Promise<{ content: string; source: "ai" | "regex"; extraction: ServiceExtraction | null }> {
  // Pull the extractor in lazily — keeps the synchronous helper free
  // of the agents client + lets bundlers tree-shake when callers
  // only use the sync path.
  try {
    const { extractServicesFromObjective } = await import("../../lib/api/agents");
    const extraction = await extractServicesFromObjective(objective, project.cloud);
    if (!extraction.services || extraction.services.length === 0) {
      // LLM returned nothing — fall through to regex so the user
      // sees at least the keywords we can match deterministically.
      return {
        content: generatePlanContent(project, objective, req, undefined, "regex", null),
        source: "regex",
        extraction: null,
      };
    }
    const planned = plannedFromExtraction(extraction);
    return {
      content: generatePlanContent(project, objective, req, planned, "ai", extraction),
      source: "ai",
      extraction,
    };
  } catch (err) {
    // 502 / network error / parse failure — surface visibly via the
    // source badge, but never block plan generation.
    if (typeof console !== "undefined") {
      console.warn("[plan-gen] AI extractor unavailable, falling back to regex:", err);
    }
    return {
      content: generatePlanContent(project, objective, req, undefined, "regex"),
      source: "regex",
      extraction: null,
    };
  }
}

// Re-export for callers that want the raw extraction (e.g. to encode
// it as a tag in planToPrompt for the canvas to consume).
export type { ServiceExtraction, ExtractedService };


export function planToPrompt(plan: ProjectPlan): string {
  const r = plan.requirements;
  const tags: string[] = [];
  if (r.envType)    tags.push(`env=${r.envType}`);
  if (r.scope)      tags.push(`scope=${r.scope}`);
  if (r.networking) tags.push(`networking=${r.networking}`);
  if (r.mode)       tags.push(`mode=${r.mode}`);
  if (r.strictMode) tags.push("strict-mode=on");
  if (r.region)     tags.push(`region=${r.region}`);
  if (r.multiEnv)   tags.push("multi-env=on");
  const tagLine = tags.length ? `[${tags.join("; ")}]` : "";

  // Encode the LLM extraction (when present) as a JSON-in-tag block.
  // sample-arch.ts parses this block first and uses it verbatim,
  // bypassing the regex detector. Falls back gracefully when absent.
  let extractionLine = "";
  if (plan.extraction && plan.extraction.services.length > 0) {
    try {
      extractionLine = `[extraction=${JSON.stringify(plan.extraction)}]`;
    } catch {
      // Stringify shouldn't fail on a typed Plain Old Object — but if
      // it does, prefer to lose the tag than crash plan-to-prompt.
      extractionLine = "";
    }
  }

  return [plan.objective, tagLine, extractionLine, r.workloads, r.compliance, r.regions, r.scale, r.constraints]
    .filter(Boolean)
    .join(". ");
}
