import type { Cloud, NetworkArchitecture, ServiceKind, Subnet, SubnetPurpose, VNet } from "../../components/arch-editor/types";

// Cloud-scoped architecture generation. A project is bound to ONE cloud, so we
// produce a single-cloud baseline the user refines in the Studio.
//
// v3 — this function now honours the structured tags emitted by
// planToPrompt() so the output matches what the user actually asked
// for in the Planning dropdowns:
//
//   `[env=poc; scope=minimal; networking=none; mode=quick;
//     strict-mode=on; region=Central India; multi-env=on]`
//
// Plus a free-text scan for named services (databricks, openai, aks,
// bedrock, vertex, etc) so 'create 1 databricks + openai' lands on
// the canvas as exactly those services, NOT a generic hub-spoke
// template with random extras.
//
// Layered behaviour:
//   strict-mode=on  OR scope=minimal  OR networking=none
//     → single VNet, one subnet, ONLY user-named services. No hub.
//       No firewall. No Key Vault unless named. The cheapest, most
//       honest representation of the user's brief.
//   scope=recommended (default)
//     → adds storage / runtime supporting services for the named
//       workload kind. Still no hub-spoke unless networking=advanced.
//   scope=enterprise / mode=best-practice
//     → falls back to the original hub-spoke template (the v1
//       azureArch/awsArch/gcpArch flow), since that's what
//       enterprise scope is supposed to look like.

// ─── Tag parsing ─────────────────────────────────────────────────────
interface PromptTags {
  env: "poc" | "dev" | "staging" | "production" | null;
  scope: "minimal" | "recommended" | "enterprise" | null;
  networking: "none" | "basic" | "advanced" | null;
  mode: "quick" | "best-practice" | null;
  strictMode: boolean;
  multiEnv: boolean;
  region: string | null;
}

/** Pull the structured tag block out of a prompt. The block looks
 *  like `[env=poc; scope=minimal; networking=none; strict-mode=on; region=Central India]`.
 *  When absent (legacy prompts or free-text only) we return nulls and
 *  let the legacy keyword heuristics drive the build. */
function parseTags(prompt: string): PromptTags {
  const blank: PromptTags = {
    env: null, scope: null, networking: null, mode: null,
    strictMode: false, multiEnv: false, region: null,
  };
  const m = prompt.match(/\[([^\]]+)\]/);
  if (!m) return blank;
  const out = { ...blank };
  for (const part of m[1].split(";")) {
    const [rawK, rawV] = part.split("=").map((s) => s.trim());
    if (!rawK || !rawV) continue;
    const k = rawK.toLowerCase();
    const v = rawV;
    if (k === "env" && (v === "poc" || v === "dev" || v === "staging" || v === "production")) out.env = v;
    else if (k === "scope" && (v === "minimal" || v === "recommended" || v === "enterprise")) out.scope = v;
    else if (k === "networking" && (v === "none" || v === "basic" || v === "advanced")) out.networking = v;
    else if (k === "mode" && (v === "quick" || v === "best-practice")) out.mode = v;
    else if (k === "strict-mode") out.strictMode = v === "on" || v === "true";
    else if (k === "multi-env") out.multiEnv = v === "on" || v === "true";
    else if (k === "region") out.region = v;
  }
  return out;
}


// ─── Named-service detection ─────────────────────────────────────────
interface NamedService {
  name: string;
  kind: ServiceKind;
  /** Hint for which subnet purpose this lands in when we lay out a
   *  single-VNet topology. */
  purpose: SubnetPurpose;
  /** When true the service typically lands inside a private subnet
   *  and exposes a PE. For strict POC mode we keep this `false`
   *  (public endpoints) since the user picked networking=none. */
  preferPe: boolean;
}

function detectNamedServices(prompt: string, cloud: Cloud): NamedService[] {
  // Pad with spaces on both ends so leading/trailing-space patterns
  // (like ` vm `) hit at the start/end of the brief too.
  const s = ` ${prompt.toLowerCase()} `;
  const found: NamedService[] = [];
  const want = (kw: string[], svc: NamedService) => {
    if (kw.some((k) => s.includes(k))) {
      // Dedupe by canonical service name.
      if (!found.some((f) => f.name === svc.name)) found.push(svc);
    }
  };

  if (cloud === "azure") {
    // Databricks — wide alias net because the brand is often
    // typo'd ('datarbicks' showed up in a real user prompt). 'dbx'
    // is the internal shorthand. We match substrings so 'azure
    // databricks' or 'data bricks' both fire.
    want(["databricks", "datarbicks", "data bricks", "data-bricks", "dbx"], { name: "Azure Databricks", kind: "data", purpose: "data", preferPe: true });
    want(["azure openai", "openai", "open ai", "open-ai", "gpt-4", "gpt-4o", "gpt 4", "gpt4", "azure ai studio"], { name: "Azure OpenAI", kind: "ai", purpose: "ai-foundry", preferPe: true });
    want(["ai foundry"],                            { name: "Azure AI Foundry", kind: "ai", purpose: "ai-foundry", preferPe: true });
    want(["ai search", "cognitive search"],         { name: "Azure AI Search", kind: "ai", purpose: "ai-foundry", preferPe: true });
    want(["synapse"],                                { name: "Azure Synapse Analytics", kind: "data", purpose: "data", preferPe: true });
    want(["data factory", "adf"],                    { name: "Azure Data Factory", kind: "integration", purpose: "data", preferPe: true });
    want(["adls", "data lake storage"],              { name: "ADLS Gen2", kind: "storage", purpose: "data", preferPe: true });
    want(["aks", "kubernetes", "k8s"],               { name: "Azure Kubernetes Service", kind: "compute", purpose: "app", preferPe: true });
    want(["app service", "web app"],                 { name: "App Service", kind: "compute", purpose: "app", preferPe: true });
    // Match "virtual machine(s)" / "VM" / "VMs" / "azure vm". " vm "
    // with leading/trailing space avoids accidental matches inside
    // words like "vmware" or "service-vmm".
    want(["virtual machine", " vm ", " vms ", " vm,", " vms,", "azure vm"], { name: "Virtual Machine", kind: "compute", purpose: "app", preferPe: false });
    want(["postgres", "postgresql"],                  { name: "Azure Database for PostgreSQL", kind: "data", purpose: "data", preferPe: true });
    want(["cosmos"],                                   { name: "Cosmos DB", kind: "data", purpose: "data", preferPe: true });
    want(["sql server", "sql database", " sql "],     { name: "Azure SQL Database", kind: "data", purpose: "data", preferPe: true });
    want(["redis"],                                    { name: "Azure Cache for Redis", kind: "data", purpose: "data", preferPe: true });
    want(["storage account", "blob storage"],          { name: "Storage Account", kind: "storage", purpose: "data", preferPe: true });
    want(["key vault"],                                 { name: "Key Vault", kind: "security", purpose: "shared", preferPe: true });
    want(["log analytics", "azure monitor", "monitor"], { name: "Log Analytics Workspace", kind: "monitoring", purpose: "shared", preferPe: false });
  } else if (cloud === "aws") {
    want(["eks"],                       { name: "Amazon EKS", kind: "compute", purpose: "app", preferPe: true });
    want(["ec2"],                        { name: "Amazon EC2", kind: "compute", purpose: "app", preferPe: false });
    want(["lambda"],                     { name: "AWS Lambda", kind: "compute", purpose: "app", preferPe: false });
    want([" s3", " s3 ", "amazon s3"],    { name: "Amazon S3", kind: "storage", purpose: "data", preferPe: true });
    want(["rds", "aurora"],              { name: "Amazon RDS", kind: "data", purpose: "data", preferPe: true });
    want(["redshift"],                   { name: "Amazon Redshift", kind: "data", purpose: "data", preferPe: true });
    want(["dynamodb"],                   { name: "Amazon DynamoDB", kind: "data", purpose: "data", preferPe: false });
    want(["bedrock"],                    { name: "Amazon Bedrock", kind: "ai", purpose: "ai-foundry", preferPe: true });
    want(["sagemaker"],                  { name: "Amazon SageMaker", kind: "ai", purpose: "ai-foundry", preferPe: true });
    want(["elasticache"],                { name: "Amazon ElastiCache", kind: "data", purpose: "data", preferPe: true });
    want(["kms"],                        { name: "AWS KMS", kind: "security", purpose: "shared", preferPe: false });
    want(["cloudwatch", "cloud watch"],   { name: "Amazon CloudWatch", kind: "monitoring", purpose: "shared", preferPe: false });
  } else {
    // gcp
    want(["gke", "kubernetes"],          { name: "Google Kubernetes Engine", kind: "compute", purpose: "app", preferPe: true });
    want(["cloud run"],                   { name: "Cloud Run", kind: "compute", purpose: "app", preferPe: false });
    want(["bigquery"],                    { name: "BigQuery", kind: "data", purpose: "data", preferPe: true });
    want(["cloud storage", "gcs"],         { name: "Cloud Storage", kind: "storage", purpose: "data", preferPe: true });
    want(["vertex"],                       { name: "Vertex AI", kind: "ai", purpose: "ai-foundry", preferPe: true });
    want(["cloud sql"],                    { name: "Cloud SQL", kind: "data", purpose: "data", preferPe: true });
    want(["cloud kms"],                    { name: "Cloud KMS", kind: "security", purpose: "shared", preferPe: false });
  }
  return found;
}


// ─── Region defaults ────────────────────────────────────────────────
const DEFAULT_REGION: Record<Cloud, string> = {
  azure: "UK South",
  aws:   "eu-west-2",
  gcp:   "europe-west2",
};

const VNET_NAME: Record<Cloud, string> = {
  azure: "vnet-app",
  aws:   "vpc-app",
  gcp:   "vpc-app",
};


/** Parse the JSON-in-tag block that `planToPrompt` encodes when the
 *  plan has an LLM extraction (`[extraction={...}]`). Returns the
 *  decoded extraction or null when absent / malformed. */
interface ExtractionFromPrompt {
  services: Array<{
    name: string;
    category: string;
    placement: "hub" | "spoke" | "either" | "standalone";
    environments: string[];
    count: number;
    reason: string;
  }>;
  topology_hint: "hub-spoke" | "single-vnet" | "public" | "unspecified";
  detected_environments: string[];
  /** When set, the canvas mirrors the primary hub-spoke topology
   *  into this region and adds a cross-region peering edge to the
   *  primary hub. */
  dr_region?: string;
  notes: string;
}

function parseExtractionTag(prompt: string): ExtractionFromPrompt | null {
  // Find the `[extraction=` opener, then walk forward counting brace
  // depth to find the matching close. A regex non-greedy match for
  // `\{[\s\S]*?\}` is wrong because the extraction JSON contains
  // nested arrays of objects — the regex would stop at the FIRST
  // `}]` (the inner services array close), capturing invalid JSON
  // that JSON.parse silently rejects and returning null — which then
  // falls through to the regex-keyword path and ignores the LLM
  // extraction entirely. (This was the "first canvas after lock
  // renders as single-vnet despite hub-spoke extraction" bug.)
  const start = prompt.indexOf("[extraction=");
  if (start < 0) return null;
  const braceStart = prompt.indexOf("{", start);
  if (braceStart < 0) return null;
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = braceStart; i < prompt.length; i++) {
    const ch = prompt[i];
    if (escape) { escape = false; continue; }
    if (inString) {
      if (ch === "\\") escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        // Found matching close. Expect `]` next (the tag's outer
        // close); accept either way and try the parse.
        try {
          return JSON.parse(prompt.slice(braceStart, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/** Map the LLM's category vocabulary to ServiceKind. */
function _kindFromCategory(cat: string): ServiceKind {
  if (cat === "ai" || cat === "ai-foundry") return "ai";
  if (cat === "data") return "data";
  if (cat === "storage") return "storage";
  if (cat === "compute") return "compute";
  if (cat === "networking" || cat === "network") return "network";
  if (cat === "security") return "security";
  if (cat === "observability" || cat === "monitoring") return "monitoring";
  if (cat === "integration") return "integration";
  return "compute";
}

/** Map LLM service kind to subnet purpose, mirroring the heuristics
 *  in the regex path's named-service detector. */
function _purposeFromKind(kind: ServiceKind): SubnetPurpose {
  switch (kind) {
    case "data":
    case "storage":      return "data";
    case "ai":           return "ai-foundry";
    case "security":
    case "monitoring":
    case "integration":  return "shared";
    case "compute":
    case "network":
    default:             return "app";
  }
}

/** Convert extraction-tag services into the NamedService shape the
 *  rest of this file uses. Loses placement / env info (consumed
 *  separately by enterpriseFromExtraction). */
function _namedFromExtraction(ext: ExtractionFromPrompt): NamedService[] {
  // Dedupe by canonical name — placement is handled separately, here
  // we just need the unique set of services for strict/recommended
  // paths.
  const seen = new Set<string>();
  const out: NamedService[] = [];
  for (const svc of ext.services) {
    const key = svc.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const kind = _kindFromCategory(svc.category);
    out.push({
      name: svc.name,
      kind,
      purpose: _purposeFromKind(kind),
      preferPe: kind !== "compute" && kind !== "network",
    });
  }
  return out;
}

// ─── Public entry — single dispatch on tags ──────────────────────────
export function buildProjectArchitecture(cloud: Cloud, prompt = ""): NetworkArchitecture {
  const tags = parseTags(prompt);
  // LLM extraction wins over the regex detector when present. plan-
  // gen.ts encodes the extraction as a [extraction={…}] tag in the
  // prompt; parsing it here means the canvas reflects the AI's
  // reading of the brief without re-running keyword matching.
  const extraction = parseExtractionTag(prompt);
  const named = extraction
    ? _namedFromExtraction(extraction)
    : detectNamedServices(prompt, cloud);
  const region = tags.region ?? DEFAULT_REGION[cloud];

  // LLM topology hint wins over the (now-hidden) scope dropdown.
  // When the extractor identified hub-and-spoke language in the
  // brief and at least one service was placed, route directly to
  // the named-services hub-spoke builder — no matter what
  // `scope`/`networking` tags say. The Planning UI pins scope to
  // "minimal" since v3, which would otherwise force strictArch
  // (single VNet) and lose the hub-spoke topology the operator
  // explicitly wrote in their brief.
  if (extraction && extraction.topology_hint === "hub-spoke" && named.length > 0) {
    return enterpriseNamedArch(cloud, prompt, region, named, tags, extraction);
  }

  // STRICT path — strict-mode OR networking=none OR scope=minimal.
  // Produces a single VNet + single subnet containing ONLY the
  // services the user named. If they named nothing we still emit an
  // empty subnet so the canvas isn't blank.
  const wantsStrict =
    tags.strictMode
    || tags.networking === "none"
    || tags.scope === "minimal"
    || (tags.env === "poc" && tags.mode === "quick");

  if (wantsStrict) {
    return strictArch(cloud, region, named);
  }

  // RECOMMENDED path — scope=recommended (default for non-prod). Same
  // single-VNet shape, but the planner adds storage / monitoring for
  // the named workload kind. No hub. Each addition is named after a
  // catalog entry so icons resolve.
  if (tags.scope === "recommended" || tags.scope == null) {
    return recommendedArch(cloud, region, named, tags);
  }

  // ENTERPRISE path — when the user named specific services in the
  // brief, respect them. The v1 hub-spoke template (azureArch /
  // awsArch / gcpArch) hardcodes WAF, App Service, SQL, Firewall,
  // Bastion etc. — fine for a "give me a generic enterprise landing
  // zone" brief, terrible when the user said "Databricks + VMs + ADLS
  // + Key Vault" and got an App Service and SQL DB they didn't ask
  // for. The named-services path produces the same hub-spoke shape
  // but only places the services the user actually named.
  if (named.length > 0) {
    return enterpriseNamedArch(cloud, prompt, region, named, tags, extraction);
  }
  // Truly vague enterprise brief (no named services) — fall back to
  // the v1 templated hub-spoke since the user gave us no constraints.
  return enterpriseArch(cloud, prompt, region);
}


// ─── Hub-and-spoke built from the user's named services ─────────────
//
// Brief-to-topology heuristic:
//   • If the brief mentions "hub" or "central" or "transit" anywhere,
//     produce a hub VNet + 1..N spoke VNets.
//   • If the brief mentions distinct environments (Dev/Prod, Dev/QA/
//     UAT/Prod, etc.), produce one spoke per env. Otherwise one
//     spoke. multi-env tag also forces 2 spokes when present.
//   • Hub services = anything the user mentioned in a "hub" / "central"
//     / "transit" / "shared" sentence. Spoke services = everything
//     named that isn't strictly hub-only. Same service can appear in
//     both (the brief in this PR's user report does exactly this:
//     "central Databricks in the hub … and in each spoke deploy
//     Databricks, VMs, ADLS, Key Vault").
function enterpriseNamedArch(
  cloud: Cloud,
  prompt: string,
  region: string,
  named: NamedService[],
  tags: PromptTags,
  extraction: ExtractionFromPrompt | null,
): NetworkArchitecture {
  const p = prompt.toLowerCase();
  // Prefer the LLM's topology hint over the regex sniffer. When
  // extraction is absent, fall back to the keyword scan.
  const wantsHub = extraction
    ? extraction.topology_hint === "hub-spoke"
    : /\bhub(\s|-|&)?(and|spoke)|\bcentral\b|\btransit\b/i.test(p);

  // No hub language → single VNet with the named services (same
  // shape as strictArch). The user got "enterprise" inferred from
  // "production" but didn't actually ask for hub-spoke.
  if (!wantsHub) {
    return strictArch(cloud, region, named);
  }

  // Detect environment list. LLM extraction wins; regex fallback
  // for legacy / extraction-less prompts.
  const envs = extraction && extraction.detected_environments.length > 0
    ? [...extraction.detected_environments]
    : detectEnvironments(p, tags);

  // Hub vs spoke split. LLM placement decisions are authoritative
  // when present — the LLM read the brief's sentence structure and
  // emitted per-service placement directly, no need to re-derive
  // with sentence regex.
  const { hubOnly, spoke } = extraction
    ? splitHubSpokeFromExtraction(extraction, named)
    : splitHubSpoke(prompt, named);

  // DR region — when the LLM emitted one, the canvas mirrors the
  // primary hub-spoke topology in that region and adds a cross-
  // region peering edge. DR is a region property, NOT a new env.
  const drRegion = (extraction?.dr_region ?? "").trim();
  if (cloud === "azure") return azureHubSpokeNamed(region, envs, hubOnly, spoke, tags, drRegion);
  // AWS / GCP fall back to single-VNet for now — hub-spoke shape
  // there is meaningfully different (Transit Gateway, VPC peering)
  // and the user's brief here is Azure-specific. When the AWS/GCP
  // equivalent lands, this branch grows.
  return strictArch(cloud, region, [...hubOnly, ...spoke]);
}

/** LLM-authoritative variant of splitHubSpoke. Reads `placement` on
 *  each extracted service and buckets accordingly. A service the
 *  LLM placed in BOTH hub and spoke appears in both lists (two
 *  entries in `extraction.services` with the same name + different
 *  placements). */
function splitHubSpokeFromExtraction(
  extraction: ExtractionFromPrompt,
  named: NamedService[],
): { hubOnly: NamedService[]; spoke: NamedService[] } {
  const nameToNamed = new Map<string, NamedService>();
  for (const n of named) nameToNamed.set(n.name.toLowerCase(), n);

  const hubOnly: NamedService[] = [];
  const spoke: NamedService[] = [];
  const seenHub = new Set<string>();
  const seenSpoke = new Set<string>();
  for (const svc of extraction.services) {
    const key = svc.name.toLowerCase();
    const ns = nameToNamed.get(key);
    if (!ns) continue;
    if (svc.placement === "hub" && !seenHub.has(key)) {
      seenHub.add(key);
      hubOnly.push(ns);
    } else if (svc.placement === "spoke" && !seenSpoke.has(key)) {
      seenSpoke.add(key);
      spoke.push(ns);
    } else if (svc.placement === "either" && !seenSpoke.has(key)) {
      // Ambiguous — default to spokes (matches the regex path).
      seenSpoke.add(key);
      spoke.push(ns);
    }
    // standalone services are skipped — they don't live in a VNet at all.
  }
  return { hubOnly, spoke };
}

function detectEnvironments(p: string, tags: PromptTags): string[] {
  const envs: string[] = [];
  if (/\b(dev|development)\b/i.test(p))   envs.push("dev");
  if (/\bqa\b/i.test(p))                  envs.push("qa");
  if (/\buat\b/i.test(p))                 envs.push("uat");
  if (/\b(stag|staging)\b/i.test(p))      envs.push("staging");
  if (/\b(prod|production)\b/i.test(p))   envs.push("prod");
  if (envs.length > 0) return envs;
  if (tags.multiEnv) return ["dev", "prod"];
  return ["main"];
}

function splitHubSpoke(prompt: string, named: NamedService[]): {
  hubOnly: NamedService[];
  spoke: NamedService[];
} {
  // Split the brief into sections. We split on the markdown headers
  // that real users type ("**Hub …**", "### Dev Spoke", "Production
  // Environment"), then fall back to sentence-ish splits for prose
  // briefs without explicit headers. Inside each section we look for
  // hub vs spoke keywords. A service can appear in BOTH lists — the
  // user's "central Databricks in the hub … and in each spoke deploy
  // Databricks, VMs, ADLS, Key Vault" brief means Databricks lives
  // in the hub AND in every spoke, NOT one or the other.
  const segments = prompt
    .split(/(?:\n\s*#{1,6}\s+)|(?:\n\s*\*\*[^*]+\*\*\s*\n)|(?:[.;]\s+)|(?:,\s+)/i)
    .map((s) => s.trim())
    .filter(Boolean);

  const inHubSeg = (text: string) => /\b(hub|central|transit|shared\s+(?:across|between))\b/i.test(text);
  const inSpokeSeg = (text: string) => /\b(spoke|workload|environment|dev\b|development|prod\b|production|qa|uat|staging)\b/i.test(text);

  const hubMentions = new Set<string>();
  const spokeMentions = new Set<string>();
  for (const seg of segments) {
    const segLower = seg.toLowerCase();
    const inHub = inHubSeg(segLower);
    const inSpoke = inSpokeSeg(segLower);
    if (!inHub && !inSpoke) continue;
    for (const svc of named) {
      if (!segLower.includes(svc.name.toLowerCase())) continue;
      if (inHub) hubMentions.add(svc.name);
      if (inSpoke) spokeMentions.add(svc.name);
    }
  }

  // hubOnly = "place a copy of this service in the hub". Not literally
  // hub-exclusive — a service can also be in `spoke` at the same time
  // (which is exactly what the user's brief does for Databricks).
  // spoke = "place a copy of this service in every spoke."
  // Services with no hub/spoke mention default to spoke (the most
  // common case: the user listed services without saying "hub" each
  // time, e.g. "deploy Databricks, VMs, ADLS, KV").
  const hubOnly: NamedService[] = [];
  const spoke: NamedService[] = [];
  for (const svc of named) {
    if (hubMentions.has(svc.name)) hubOnly.push(svc);
    if (spokeMentions.has(svc.name) || (!hubMentions.has(svc.name) && !spokeMentions.has(svc.name))) {
      spoke.push(svc);
    }
  }
  return { hubOnly, spoke };
}

function azureHubSpokeNamed(
  region: string,
  envs: string[],
  hubServices: NamedService[],
  spokeServices: NamedService[],
  _tags: PromptTags,
  drRegion: string = "",
): NetworkArchitecture {
  // Hub VNet — only the services the brief explicitly placed there.
  // The structure-aware subnet allocator handles the production-shape
  // bits Azure needs (Databricks VNet injection, VM subnet, etc.)
  // without inventing services the user didn't ask for.
  const hubVnet: VNet = {
    name: "hub-vnet",
    region,
    cidr: "10.0.0.0/16",
    role: "hub",
    cloud: "azure",
    subnets: buildAzureSubnets("hub", hubServices, 0),
  };

  // One spoke VNet per environment. Each spoke carries every service
  // the user named for the spoke side. CIDR ranges are deterministic
  // (10.<env-index+1>.0.0/16) so reruns produce the same plan.
  const vnets: VNet[] = [hubVnet];
  const connections: NetworkArchitecture["connections"] = [];
  envs.forEach((env, idx) => {
    const base = idx + 1;
    const vnetName = `spoke-${env}-vnet`;
    vnets.push({
      name: vnetName, region, cidr: `10.${base}.0.0/16`,
      role: "spoke-app", cloud: "azure",
      subnets: buildAzureSubnets(env, spokeServices, base),
    });
    connections.push({
      from_vnet: "hub-vnet", to_vnet: vnetName, kind: "peering",
      description: `hub ↔ ${env}`,
    });
  });

  // DR mirror — when the LLM extracted a `dr_region`, append a twin
  // hub + per-env spokes in that region with the SAME services and
  // a cross-region peering edge to the primary hub. DR isn't an env
  // (no "DR" entry in detected_environments); it's a region pair
  // attached to the topology.
  //
  // CIDR plan: primary uses 10.{0..N}.0.0/16. DR uses 11.{0..N}.0.0/16
  // so the two ranges don't overlap (which would break VNet peering).
  const hasDr = drRegion !== "" && drRegion !== region;
  if (hasDr) {
    const drHubName = "hub-vnet-dr";
    vnets.push({
      name: drHubName,
      region: drRegion,
      cidr: "11.0.0.0/16",
      role: "hub",
      cloud: "azure",
      subnets: buildAzureSubnets("hub-dr", hubServices, 0).map((s) => ({
        ...s,
        // Shift the subnet CIDRs into the 11.x.x.x space so they
        // don't overlap with the primary hub's subnets.
        cidr: s.cidr.replace(/^10\./, "11."),
        name: s.name.replace(/^snet-hub-/, "snet-hub-dr-"),
      })),
    });
    connections.push({
      from_vnet: "hub-vnet", to_vnet: drHubName, kind: "peering",
      description: `hub ↔ hub-dr (cross-region: ${region} ↔ ${drRegion})`,
    });
    envs.forEach((env, idx) => {
      const base = idx + 1;
      const drSpokeName = `spoke-${env}-vnet-dr`;
      vnets.push({
        name: drSpokeName, region: drRegion, cidr: `11.${base}.0.0/16`,
        role: "spoke-app", cloud: "azure",
        subnets: buildAzureSubnets(`${env}-dr`, spokeServices, base).map((s) => ({
          ...s,
          cidr: s.cidr.replace(/^10\./, "11."),
        })),
      });
      connections.push({
        from_vnet: drHubName, to_vnet: drSpokeName, kind: "peering",
        description: `hub-dr ↔ ${env}-dr`,
      });
    });
  }

  const distinctRoles = new Set(spokeServices.map((s) => subnetForKind(s.kind)));
  return {
    topology_pattern: hasDr ? "multi-region-hub-spoke" : "hub-spoke",
    vnets, connections,
    dns_strategy: hubServices.length > 0
      ? "Private DNS zones resolved via the hub."
      : "Default cloud-managed DNS.",
    connectivity_strategy: hasDr
      ? `Multi-region hub-spoke — primary in ${region}, DR mirror in ${drRegion}, cross-region peering between hubs. ${envs.length} env${envs.length === 1 ? "" : "s"} mirrored to DR.`
      : `Hub-spoke topology — ${envs.length} environment${envs.length === 1 ? "" : "s"} peered to the hub. Only the services named in the brief are placed; no implicit WAF/SQL/App Service/Firewall extras.`,
    security_controls: ["RBAC on every resource"],
    assumptions: [
      `Strict named-services hub-spoke — only ${spokeServices.length + hubServices.length} services from the brief.`,
      envs.length > 1 ? `Multi-environment: ${envs.join(", ")}.` : "Single environment.",
      hasDr ? `DR region: ${drRegion} (mirrors the primary topology, cross-region peering).` : "Single region.",
      distinctRoles.has("data") ? "Data services placed in a dedicated subnet per spoke." : "Single-subnet spoke layout.",
    ],
  };
}

/** Map a service kind to the subnet purpose that holds it. */
function subnetForKind(kind: ServiceKind): SubnetPurpose {
  switch (kind) {
    case "data":
    case "storage":      return "data";
    case "ai":           return "ai-foundry";
    case "security":
    case "monitoring":
    case "integration":  return "shared";
    case "compute":
    case "network":
    default:             return "app";
  }
}

/** Structure-aware subnet allocator for an Azure VNet.
 *
 * Reads the service list and produces a subnet layout that matches
 * what Azure actually requires for those services — not a "stuff
 * everything into one big snet" dump:
 *
 *   • Azure Databricks → 2 dedicated subnets (public + private) for
 *     VNet injection. This is a hard Azure requirement: a Databricks
 *     workspace launched into a customer-managed VNet binds to a
 *     pair of /26 subnets that must be empty of other resources.
 *   • Virtual Machines → their own `snet-vm` so NSG rules can target
 *     them without touching PaaS.
 *   • Data / storage services (ADLS, SQL, Synapse) → `snet-data` for
 *     private-endpoint placement.
 *   • Security / monitoring (Key Vault, Log Analytics) → `snet-shared`.
 *   • Anything else → `snet-app` (compute fallback).
 *
 * CIDR layout is deterministic and non-overlapping:
 *   10.<base>.0.0/26   snet-<env>-databricks-public  (when Databricks present)
 *   10.<base>.0.64/26  snet-<env>-databricks-private (when Databricks present)
 *   10.<base>.1.0/24   snet-<env>-vm                 (when VMs present)
 *   10.<base>.2.0/24   snet-<env>-data               (when data/storage present)
 *   10.<base>.3.0/24   snet-<env>-shared             (when security/monitoring present)
 *   10.<base>.4.0/24   snet-<env>-app                (always — even if empty)
 *
 * `envLabel` is "hub" for the hub VNet, "dev" / "prod" / etc. for
 * spokes. `base` is the second octet of the VNet's /16 (0 for hub,
 * 1 / 2 / ... for spokes).
 */
function buildAzureSubnets(envLabel: string, services: NamedService[], base: number): Subnet[] {
  const databricks = services.find((s) => /databricks/i.test(s.name));
  const vms = services.filter((s) => /virtual machine|^vm$|azure vm/i.test(s.name));
  const dataSvcs = services.filter((s) => (s.kind === "data" || s.kind === "storage") && !/databricks/i.test(s.name));
  const aiSvcs = services.filter((s) => s.kind === "ai");
  const sharedSvcs = services.filter((s) => s.kind === "security" || s.kind === "monitoring" || s.kind === "integration");
  const used = new Set<string>([
    ...(databricks ? [databricks.name] : []),
    ...vms.map((s) => s.name),
    ...dataSvcs.map((s) => s.name),
    ...aiSvcs.map((s) => s.name),
    ...sharedSvcs.map((s) => s.name),
  ]);
  const otherSvcs = services.filter((s) => !used.has(s.name));

  const subnets: Subnet[] = [];
  // Databricks VNet-injection pair. The host VNet must be /22 or
  // larger — our /16s are fine. Each delegated subnet is /26 per
  // Microsoft's published minimums.
  //
  // The private subnet stays EMPTY on the canvas by design: Azure
  // populates it at runtime with the workspace's secure-cluster-
  // connectivity components. Trying to place user workloads in it
  // fails the workspace deploy. We label its purpose as
  // "management" (not "app") so operators don't read it as an
  // accidentally-empty app subnet — the badge in the canvas reads
  // "MANAGEMENT" instead of "APP". Subnet names stay as
  // `databricks-public/private` so the Databricks resource
  // schema's `custom_parameters` block keeps resolving them.
  if (databricks) {
    subnets.push({
      name: `snet-${envLabel}-databricks-public`,
      cidr: `10.${base}.0.0/26`,
      purpose: "app",
      services: [{ name: databricks.name, kind: databricks.kind, private_endpoint: false }],
    });
    subnets.push({
      name: `snet-${envLabel}-databricks-private`,
      cidr: `10.${base}.0.64/26`,
      purpose: "management",
      services: [],
    });
  }
  if (vms.length > 0) {
    subnets.push({
      name: `snet-${envLabel}-vm`,
      cidr: `10.${base}.1.0/24`,
      purpose: "app",
      services: vms.map((s) => ({ name: s.name, kind: s.kind, private_endpoint: false })),
    });
  }
  if (dataSvcs.length > 0) {
    subnets.push({
      name: `snet-${envLabel}-data`,
      cidr: `10.${base}.2.0/24`,
      purpose: "data",
      services: dataSvcs.map((s) => ({ name: s.name, kind: s.kind, private_endpoint: s.preferPe })),
    });
  }
  if (aiSvcs.length > 0) {
    subnets.push({
      name: `snet-${envLabel}-ai`,
      cidr: `10.${base}.5.0/24`,
      purpose: "ai-foundry",
      services: aiSvcs.map((s) => ({ name: s.name, kind: s.kind, private_endpoint: s.preferPe })),
    });
  }
  if (sharedSvcs.length > 0) {
    subnets.push({
      name: `snet-${envLabel}-shared`,
      cidr: `10.${base}.3.0/24`,
      purpose: "shared",
      services: sharedSvcs.map((s) => ({ name: s.name, kind: s.kind, private_endpoint: s.preferPe })),
    });
  }
  if (otherSvcs.length > 0) {
    subnets.push({
      name: `snet-${envLabel}-app`,
      cidr: `10.${base}.4.0/24`,
      purpose: "app",
      services: otherSvcs.map((s) => ({ name: s.name, kind: s.kind, private_endpoint: s.preferPe })),
    });
  }
  // Always emit at least one subnet so the VNet is structurally valid.
  if (subnets.length === 0) {
    subnets.push({
      name: `snet-${envLabel}`,
      cidr: `10.${base}.4.0/24`,
      purpose: "shared",
      services: [],
    });
  }
  return subnets;
}


// ─── Strict path — single VNet, only named services ─────────────────
function strictArch(cloud: Cloud, region: string, named: NamedService[]): NetworkArchitecture {
  const services = named.map((n) => ({
    name: n.name,
    kind: n.kind,
    private_endpoint: false,
  }));
  // Compute / network services NEED a subnet to bind to (AKS, VMs,
  // App Service, EC2, EKS, GKE). When the canvas has only pure-PaaS
  // (Storage / OpenAI / Cosmos / Key Vault / etc), we flip into
  // PUBLIC MODE — services float free, no VNet/subnet on the canvas,
  // no VNet block in the Terraform. The schema still keeps a
  // synthetic vnet+subnet wrapper because services must live in a
  // subnet structurally, but every consumer (arch-to-flow renderer,
  // terraform-gen, validation) treats it as invisible.
  const needsNetwork = services.some((s) => s.kind === "compute" || s.kind === "network");
  const publicMode = !needsNetwork;

  const vnetName = cloud === "azure" ? "default-network" : "default-vpc";
  const subnetName = "default-subnet";
  return {
    topology_pattern: "single-vnet",
    public_mode: publicMode,
    vnets: [{
      name: vnetName,
      region,
      cidr: "10.0.0.0/24",
      role: "single",
      cloud,
      subnets: [{
        name: subnetName,
        cidr: "10.0.0.0/26",
        purpose: "app",
        services,
      }],
    }],
    connections: [],
    dns_strategy: publicMode
      ? "Public endpoints — no DNS strategy needed beyond the default cloud-managed names."
      : "Default cloud-managed DNS.",
    connectivity_strategy: publicMode
      ? `PUBLIC MODE — no virtual network. Services expose their built-in public endpoints. The architecture is just a flat resource list.`
      : `Placement scaffold — required by ${cloud.toUpperCase()} to host compute (AKS / VM / App Service). Services use their public endpoints (no Private Link, no hub-spoke).`,
    security_controls: ["RBAC on every resource"],
    assumptions: [
      "Strict POC scope — only services named in the brief.",
      publicMode
        ? "PUBLIC MODE — no VNet, no subnet, no private endpoints. Pure-PaaS services with public endpoints. Cheapest possible POC."
        : "Network shown is a placement scaffold (Azure requires a subnet for compute like AKS / VM / App Service). Services use public endpoints.",
      "Single environment.",
    ],
  };
}


// ─── Recommended path — single VNet + supporting services ───────────
function recommendedArch(
  cloud: Cloud, region: string, named: NamedService[], tags: PromptTags,
): NetworkArchitecture {
  // Add a storage account if there's data / AI workload and the user
  // didn't already name one. That's the one supporting service most
  // workloads genuinely need.
  const hasStorage = named.some((n) => n.kind === "storage");
  const hasDataOrAi = named.some((n) => n.kind === "data" || n.kind === "ai");
  const augmented: NamedService[] = [...named];
  if (!hasStorage && hasDataOrAi) {
    augmented.push(
      cloud === "azure" ? { name: "Storage Account", kind: "storage", purpose: "data", preferPe: tags.networking === "advanced" }
      : cloud === "aws" ? { name: "Amazon S3", kind: "storage", purpose: "data", preferPe: tags.networking === "advanced" }
      : { name: "Cloud Storage", kind: "storage", purpose: "data", preferPe: tags.networking === "advanced" },
    );
  }

  const subnets: Subnet[] = [];
  // Group services by subnet purpose so AI Foundry / data / app
  // workloads end up in their own subnets when networking >= basic.
  const groups: Record<SubnetPurpose, NamedService[]> = {} as Record<SubnetPurpose, NamedService[]>;
  for (const s of augmented) {
    if (!groups[s.purpose]) groups[s.purpose] = [];
    groups[s.purpose].push(s);
  }
  // CIDR allocator — /26 chunks inside the /24 VNet (4 subnets max).
  let octet = 0;
  for (const [purpose, items] of Object.entries(groups) as [SubnetPurpose, NamedService[]][]) {
    subnets.push({
      name: subnetNameFor(cloud, purpose),
      cidr: `10.0.0.${octet}/26`,
      purpose,
      services: items.map((it) => ({
        name: it.name,
        kind: it.kind,
        private_endpoint: it.preferPe,
      })),
    });
    octet += 64;
    if (octet >= 256) break; // /24 only holds 4 × /26
  }
  // If the user didn't name anything, give them a single empty app subnet.
  if (subnets.length === 0) {
    subnets.push({
      name: subnetNameFor(cloud, "app"),
      cidr: "10.0.0.0/26",
      purpose: "app",
      services: [],
    });
  }
  return {
    topology_pattern: "single-vnet",
    vnets: [{
      name: VNET_NAME[cloud],
      region,
      cidr: "10.0.0.0/24",
      role: "single",
      cloud,
      subnets,
    }],
    connections: [],
    dns_strategy: tags.networking === "advanced"
      ? "Private DNS zones for PaaS endpoints."
      : "Default cloud-managed DNS.",
    connectivity_strategy: tags.networking === "advanced"
      ? "Single VNet with Private Endpoints on data + AI surfaces; no hub-spoke (recommended scope)."
      : "Single VNet with default public endpoints; private-endpoint optional in Studio.",
    security_controls: [
      "RBAC + identity-based access",
      ...(tags.networking === "advanced" ? ["Private Endpoints on PaaS data"] : []),
    ],
    assumptions: [
      `Recommended scope — named services + supporting storage when applicable.`,
      `Networking: ${tags.networking ?? "basic"}.`,
      tags.multiEnv ? "Multi-environment (Dev/QA/UAT/Prod)." : "Single environment.",
    ],
  };
}

function subnetNameFor(cloud: Cloud, purpose: SubnetPurpose): string {
  const prefix = cloud === "azure" ? "snet" : "subnet";
  return `${prefix}-${purpose}`;
}


// ─── Enterprise path — original templated hub-spoke ─────────────────
// Kept verbatim from v1 because the enterprise scope IS the
// hub-spoke template by design.
interface Flags { k8s: boolean; dr: boolean; data: boolean; ai: boolean }

function parseLegacyFlags(prompt: string): Flags {
  const p = (prompt || "").toLowerCase();
  return {
    k8s: /\b(k8s|kubernetes|aks|eks|gke|container)\b/.test(p),
    dr:  /\b(dr|disaster|multi-?region|failover|resilien|high availab|ha)\b/.test(p),
    data:/\b(data|lakehouse|analytics|warehouse|bigquery|databricks|synapse|etl)\b/.test(p),
    ai:  /\b(ai|ml|gpu|inference|openai|bedrock|vertex|llm|model)\b/.test(p),
  };
}

function enterpriseArch(cloud: Cloud, prompt: string, region: string): NetworkArchitecture {
  const f = parseLegacyFlags(prompt);
  if (cloud === "aws") return awsArch(f, region);
  if (cloud === "gcp") return gcpArch(f, region);
  return azureArch(f, region);
}


/** Back-compat default used by the standalone Studio (Azure). */
export function buildSampleArchitecture(variant = 0): NetworkArchitecture {
  return azureArch({ k8s: true, dr: variant % 2 === 0, data: true, ai: false }, DEFAULT_REGION.azure);
}

/** A blank-but-usable canvas: one VNet + one empty subnet so the user can drag
 *  resources in immediately ("From scratch"). */
export function emptyArchitecture(cloud: Cloud): NetworkArchitecture {
  const region = DEFAULT_REGION[cloud];
  const vnetName = cloud === "azure" ? "vnet-1" : "vpc-1";
  return {
    topology_pattern: "single-vnet",
    vnets: [{
      name: vnetName, region, cidr: "10.0.0.0/16", role: "single", cloud,
      subnets: [{ name: "snet-1", cidr: "10.0.0.0/24", purpose: "app", services: [] }],
    }],
    connections: [],
    dns_strategy: "", connectivity_strategy: "", security_controls: [],
    assumptions: ["Blank canvas — designed from scratch"],
  };
}

// ─── Azure (enterprise hub-spoke) ───────────────────────────────────
function azureArch(f: Flags, region: string): NetworkArchitecture {
  const compute = { name: f.k8s ? "Azure Kubernetes Service" : "App Service", kind: "compute" as const, private_endpoint: true };
  const dataSvcs = [
    { name: "Azure SQL Database", kind: "data" as const, private_endpoint: true },
    { name: "Storage Account", kind: "storage" as const, private_endpoint: true },
    ...(f.data ? [{ name: "Azure Databricks", kind: "data" as const, private_endpoint: true }] : [{ name: "Azure Cache for Redis", kind: "data" as const, private_endpoint: true }]),
  ];
  const hubRegion = region;
  const vnets: VNet[] = [
    { name: "hub-vnet", region: hubRegion, cidr: "10.0.0.0/16", role: "hub", cloud: "azure", subnets: [
      { name: "snet-firewall", cidr: "10.0.0.0/26", purpose: "firewall", services: [{ name: "Azure Firewall", kind: "security", private_endpoint: false }] },
      { name: "snet-gateway", cidr: "10.0.1.0/27", purpose: "gateway", services: [{ name: "VPN Gateway", kind: "network", private_endpoint: false }] },
      { name: "snet-shared", cidr: "10.0.2.0/24", purpose: "shared", services: [
        { name: "Key Vault", kind: "security", private_endpoint: true },
        { name: "Azure Bastion", kind: "security", private_endpoint: false },
        { name: "Log Analytics Workspace", kind: "monitoring", private_endpoint: false },
      ] },
    ] },
    { name: "spoke-app-vnet", region: hubRegion, cidr: "10.1.0.0/16", role: "spoke-app", cloud: "azure", subnets: [
      { name: "snet-ingress", cidr: "10.1.0.0/24", purpose: "app", services: [{ name: "Application Gateway", kind: "network", private_endpoint: false }] },
      { name: "snet-app", cidr: "10.1.4.0/22", purpose: "app", services: [compute] },
      ...(f.ai ? [{ name: "snet-ai", cidr: "10.1.8.0/24", purpose: "ai-foundry" as const, services: [{ name: "Azure OpenAI", kind: "ai" as const, private_endpoint: true }] }] : []),
    ] },
    { name: "spoke-data-vnet", region: hubRegion, cidr: "10.2.0.0/16", role: "spoke-data", cloud: "azure", subnets: [
      { name: "snet-pe", cidr: "10.2.0.0/24", purpose: "private-endpoint", services: dataSvcs },
    ] },
  ];
  const connections = [
    { from_vnet: "hub-vnet", to_vnet: "spoke-app-vnet", kind: "peering" as const, description: "hub ↔ app" },
    { from_vnet: "hub-vnet", to_vnet: "spoke-data-vnet", kind: "peering" as const, description: "hub ↔ data" },
  ];
  if (f.dr) {
    vnets.push({ name: "spoke-app-vnet-dr", region: "West Europe", cidr: "10.3.0.0/16", role: "spoke-app", cloud: "azure", subnets: [
      { name: "snet-app-dr", cidr: "10.3.4.0/22", purpose: "app", services: [compute] },
    ] });
    connections.push({ from_vnet: "hub-vnet", to_vnet: "spoke-app-vnet-dr", kind: "peering", description: "DR region peering" });
  }
  return {
    topology_pattern: f.dr ? "multi-region-hub-spoke" : "hub-spoke",
    vnets, connections,
    dns_strategy: "Private DNS zones resolved via the hub.",
    connectivity_strategy: "Hub-spoke with private endpoints; VPN/ExpressRoute to on-prem." + (f.dr ? " Active-passive across regions." : ""),
    security_controls: ["Azure Firewall egress", "WAF on ingress", "Private endpoints for PaaS data", "CMK", "Defender for Cloud"],
    assumptions: ["Enterprise scope — full CAF baseline.", "Existing Azure AD tenant extended.", f.dr ? "Multi-region DR (active-passive)" : "Single primary region"],
  };
}

// ─── AWS (enterprise) ──────────────────────────────────────────────
function awsArch(f: Flags, region: string): NetworkArchitecture {
  const compute = { name: f.k8s ? "Amazon EKS" : "Amazon EC2", kind: "compute" as const, private_endpoint: true };
  const vnets: VNet[] = [
    { name: "vpc-main", region, cidr: "10.0.0.0/16", role: "single", cloud: "aws", subnets: [
      { name: "subnet-public", cidr: "10.0.0.0/24", purpose: "gateway", services: [
        { name: "Elastic Load Balancing", kind: "network", private_endpoint: false },
        { name: "AWS WAF", kind: "security", private_endpoint: false },
      ] },
      { name: "subnet-app", cidr: "10.0.8.0/21", purpose: "app", services: [
        compute, ...(f.ai ? [{ name: "Amazon Bedrock", kind: "ai" as const, private_endpoint: true }] : []),
      ] },
      { name: "subnet-data", cidr: "10.0.16.0/24", purpose: "private-endpoint", services: [
        { name: "Amazon RDS", kind: "data", private_endpoint: true },
        { name: "Amazon S3", kind: "storage", private_endpoint: true },
        ...(f.data ? [{ name: "Amazon Redshift", kind: "data" as const, private_endpoint: true }] : [{ name: "Amazon ElastiCache", kind: "data" as const, private_endpoint: true }]),
      ] },
      { name: "subnet-shared", cidr: "10.0.20.0/24", purpose: "shared", services: [
        { name: "AWS KMS", kind: "security", private_endpoint: false },
        { name: "Amazon CloudWatch", kind: "monitoring", private_endpoint: false },
      ] },
    ] },
  ];
  const connections: NetworkArchitecture["connections"] = [];
  if (f.dr) {
    vnets.push({ name: "vpc-dr", region: "eu-west-1", cidr: "10.1.0.0/16", role: "single", cloud: "aws", subnets: [
      { name: "subnet-app-dr", cidr: "10.1.8.0/21", purpose: "app", services: [compute] },
      { name: "subnet-data-dr", cidr: "10.1.16.0/24", purpose: "private-endpoint", services: [{ name: "Amazon RDS", kind: "data", private_endpoint: true }] },
    ] });
    connections.push({ from_vnet: "vpc-main", to_vnet: "vpc-dr", kind: "peering", description: "cross-region VPC peering (DR)" });
  }
  return {
    topology_pattern: f.dr ? "multi-region-hub-spoke" : "single-vnet",
    vnets, connections,
    dns_strategy: "Route 53 private hosted zones; VPC resolver.",
    connectivity_strategy: "VPC with public/app/data tiers; PrivateLink for data." + (f.dr ? " Cross-region DR." : ""),
    security_controls: ["WAF + Shield on ALB", "Security groups least-privilege", "KMS encryption", "GuardDuty"],
    assumptions: ["Enterprise scope — full guardrails.", "Single AWS account (expandable to Control Tower)", f.dr ? "Cross-region DR" : "Single region"],
  };
}

// ─── GCP (enterprise) ───────────────────────────────────────────────
function gcpArch(f: Flags, region: string): NetworkArchitecture {
  const compute = { name: f.k8s ? "Google Kubernetes Engine" : "Cloud Run", kind: "compute" as const, private_endpoint: true };
  const vnets: VNet[] = [
    { name: "vpc-main", region, cidr: "10.0.0.0/16", role: "single", cloud: "gcp", subnets: [
      { name: "subnet-ingress", cidr: "10.0.0.0/24", purpose: "gateway", services: [{ name: "Cloud Load Balancing", kind: "network", private_endpoint: false }] },
      { name: "subnet-app", cidr: "10.0.8.0/21", purpose: "app", services: [
        compute, ...(f.ai ? [{ name: "Vertex AI", kind: "ai" as const, private_endpoint: true }] : []),
      ] },
      { name: "subnet-data", cidr: "10.0.16.0/24", purpose: "private-endpoint", services: [
        { name: "Cloud SQL", kind: "data", private_endpoint: true },
        { name: "Cloud Storage", kind: "storage", private_endpoint: true },
        ...(f.data ? [{ name: "BigQuery", kind: "data" as const, private_endpoint: true }] : [{ name: "Memorystore", kind: "data" as const, private_endpoint: true }]),
      ] },
      { name: "subnet-shared", cidr: "10.0.20.0/24", purpose: "shared", services: [
        { name: "Cloud KMS", kind: "security", private_endpoint: false },
        { name: "Cloud Monitoring", kind: "monitoring", private_endpoint: false },
      ] },
    ] },
  ];
  const connections: NetworkArchitecture["connections"] = [];
  if (f.dr) {
    vnets.push({ name: "vpc-dr", region: "europe-west1", cidr: "10.1.0.0/16", role: "single", cloud: "gcp", subnets: [
      { name: "subnet-app-dr", cidr: "10.1.8.0/21", purpose: "app", services: [compute] },
    ] });
    connections.push({ from_vnet: "vpc-main", to_vnet: "vpc-dr", kind: "peering", description: "VPC peering (DR)" });
  }
  return {
    topology_pattern: f.dr ? "multi-region-hub-spoke" : "single-vnet",
    vnets, connections,
    dns_strategy: "Cloud DNS private zones.",
    connectivity_strategy: "Single VPC, regional subnets; Private Service Connect for managed data." + (f.dr ? " Multi-region DR." : ""),
    security_controls: ["Cloud Armor (WAF)", "VPC Service Controls", "Cloud KMS (CMEK)", "Security Command Center"],
    assumptions: ["Enterprise scope — full guardrails.", "Single GCP project (expandable to folders)", f.dr ? "Multi-region DR" : "Single region"],
  };
}
