// Deterministic offline synthesizer — produces credible Modernization
// Discovery outputs (dependency map, roadmap, landing zone) directly from
// the parsed intake, with no LLM call. Used as a fallback when the backend
// agent is unreachable AND as the initial v1 demo path while the real
// gpt-4.1-backed modernization agents land. Same return shape as the real
// /api/modernization/discover endpoint.
import { buildProjectArchitecture } from "../architecture-studio/sample-arch";
import { detectResources, type DetectedResource } from "./intake-parsers";
import type {
  ModernizationIntake, DependencyMap, DepMapNode, DepMapEdge,
  ModernizationRoadmap, RoadmapPhase, DiscoverResult,
} from "./types";

/** Map a detected kind to an opinionated topology layer for the dep-map. */
const LAYER_BY_KIND: Record<DetectedResource["kind"], string> = {
  compute: "application",
  data: "data",
  storage: "data",
  network: "platform",
  security: "security",
  integration: "integration",
  ai: "ai",
  monitoring: "observability",
  other: "platform",
};

function depMapFromResources(resources: DetectedResource[], hint?: string): DependencyMap {
  // Always seed an "ingress" + "user" node so the graph isn't a sea of islands.
  const nodes: DepMapNode[] = [
    { id: "user", type: "user", label: "Users", layer: "presentation" },
    { id: "ingress", type: "ingress", label: "Ingress / Load Balancer", layer: "presentation" },
  ];
  const edges: DepMapEdge[] = [
    { from: "user", to: "ingress", kind: "http" },
  ];

  // Add each detected resource as a node and connect intelligently.
  const compute = resources.filter((r) => r.kind === "compute");
  const data = resources.filter((r) => r.kind === "data" || r.kind === "storage");
  const security = resources.filter((r) => r.kind === "security");
  const integration = resources.filter((r) => r.kind === "integration");
  const monitoring = resources.filter((r) => r.kind === "monitoring");
  const ai = resources.filter((r) => r.kind === "ai");

  for (const r of resources) {
    nodes.push({ id: r.type, type: r.kind, label: r.label, layer: LAYER_BY_KIND[r.kind], technology: r.label });
  }
  // ingress → every compute service
  for (const c of compute) edges.push({ from: "ingress", to: c.type, kind: "http" });
  // compute → every data service (best-effort; assume each service can hit each data layer)
  for (const c of compute) for (const d of data) edges.push({ from: c.type, to: d.type, kind: d.kind === "storage" ? "blob" : "sql" });
  // compute → every queue/integration (events)
  for (const c of compute) for (const q of integration) edges.push({ from: c.type, to: q.type, kind: "queue" });
  // every compute/data → security (key vault / KMS)
  for (const s of security) {
    for (const c of compute) edges.push({ from: c.type, to: s.type, kind: "iam", label: "secrets" });
    for (const d of data)    edges.push({ from: d.type, to: s.type, kind: "iam", label: "kms" });
  }
  // compute → AI (RAG / model calls)
  for (const c of compute) for (const a of ai) edges.push({ from: c.type, to: a.type, kind: "http", label: "inference" });
  // every node → monitoring (best-effort)
  for (const m of monitoring) for (const n of [...compute, ...data]) edges.push({ from: n.type, to: m.type, kind: "telemetry" });

  const assumptions = [
    "Edges are inferred from the intake artefacts — verify the actual call graph against runtime traces.",
    "Ingress assumed at the edge; refine when a real LB / gateway is observed.",
  ];
  if (hint) assumptions.push(`Source system identified as "${hint}".`);
  if (resources.length === 0) assumptions.push("No resources detected in the intake — the AI roadmap will infer from the free-text description.");

  return { nodes, edges, assumptions };
}

function roadmapFromResources(resources: DetectedResource[], intake: ModernizationIntake): ModernizationRoadmap {
  const hasLegacyDB = resources.some((r) => r.type === "postgres" || r.type === "mysql" || r.type === "aws_db_instance" || /azurerm_postgresql|azurerm_mssql/.test(r.type));
  const hasMQ      = resources.some((r) => r.type === "kafka" || r.type === "rabbitmq");
  const hasK8s     = resources.some((r) => r.type === "kubernetes" || /eks|aks|gke/.test(r.type));
  const hasAI      = resources.some((r) => r.kind === "ai");

  const phases: RoadmapPhase[] = [];

  // Phase 1 — always: foundation (networking + identity + observability + landing zone).
  phases.push({
    name: "Phase 1 — Foundation",
    goal: `Establish the ${intake.target_cloud.toUpperCase()} landing zone, identity, network topology, and observability baseline.`,
    why: "Modernisation lands faster and safer once the platform substrate (network, IAM, secrets, logging) is in place. This phase is independent of the workload migrations and sets the contract every subsequent phase relies on.",
    components_targeted: ["VNet / VPC", "Identity & secrets", "Centralised logging", "Edge ingress + WAF"],
    effort: "medium",
    risk: "low",
    gains: ["Per-workload teams unblocked to migrate in parallel", "Audit + observability from day one", "Single GitOps target landed"],
    kpi: "100% of new workloads provisioned via the landing-zone modules.",
  });

  // Phase 2 — workload modernisation (containers / managed runtimes).
  const phase2Components = [hasK8s ? "Kubernetes workloads" : "VM workloads", "Stateless services", "Edge config"];
  phases.push({
    name: "Phase 2 — Modernise workloads",
    goal: hasK8s
      ? `Migrate workloads to managed Kubernetes (${intake.target_cloud === "aws" ? "EKS" : intake.target_cloud === "gcp" ? "GKE" : "AKS"}) with horizontal autoscaling, ingress + WAF, and policy-as-code.`
      : `Containerise stateless workloads onto managed compute (${intake.target_cloud === "aws" ? "ECS / App Runner" : intake.target_cloud === "gcp" ? "Cloud Run" : "App Service / Container Apps"}); retire bare VMs where feasible.`,
    why: "Stateless workloads see the largest cost + reliability gains from managed runtimes. Migrate stateful systems in Phase 3 once dependencies are clear.",
    components_targeted: phase2Components,
    effort: "high",
    risk: "medium",
    dependencies: ["Phase 1 — Foundation"],
    gains: ["Faster deploys (≤10 min)", "Autoscaling + spot economics", "Reduced platform team toil"],
    kpi: "≥80% of stateless services on managed runtime within 90 days.",
  });

  // Phase 3 — data + integration (the harder middle).
  if (hasLegacyDB || hasMQ) {
    phases.push({
      name: "Phase 3 — Move data + integration",
      goal: [
        hasLegacyDB ? `Migrate databases to managed (${intake.target_cloud === "aws" ? "RDS / Aurora" : intake.target_cloud === "gcp" ? "Cloud SQL" : "Azure Database for PostgreSQL / Azure SQL"}) with private endpoints + automatic backup.` : "",
        hasMQ ? "Move message buses to managed equivalents (event hubs / EventBridge / Pub-Sub) with dead-letter + replay." : "",
      ].filter(Boolean).join(" "),
      why: "Data + integration is where modernisation pays back the most — managed services remove the toil of patching, backup, and HA. Treat it as one phase so cutover is coordinated.",
      components_targeted: [hasLegacyDB ? "Primary databases" : "", hasMQ ? "Message buses" : "", "Connection strings + private endpoints"].filter(Boolean),
      effort: "high",
      risk: "high",
      dependencies: ["Phase 1 — Foundation"],
      gains: ["Eliminate ops burden", "Automatic patching + HA", "Encryption at rest by default"],
      kpi: "Zero un-managed databases and queues in scope.",
    });
  }

  // Phase 4 — AI + cost.
  phases.push({
    name: `Phase ${phases.length + 1} — Govern + optimise`,
    goal: hasAI
      ? "Wire centralised AI governance (per-tenant LLM routing, token budgets, prompt audit), add cost guardrails, and document the operational runbook."
      : "Add cost guardrails, finalise the operational runbook, and onboard the platform team to MATRIX's Operations + FinOps views.",
    why: "Modernisation only sticks if the ops + cost story is closed out. This phase is where the platform team takes ownership and the dashboards become the source of truth.",
    components_targeted: ["FinOps tagging", "AI governance policies", "Runbooks", "Operations dashboards"],
    effort: "medium",
    risk: "low",
    dependencies: phases.map((p) => p.name),
    gains: ["Predictable monthly bill", "Auditable AI usage", "Platform team self-sufficient"],
    kpi: "Monthly cost variance ≤10% of forecast; zero unbudgeted runaway workloads.",
  });

  return {
    phases,
    assumptions: [
      "Roadmap durations + ordering are deterministic from the intake — the real AI agent will refine based on org context.",
      `Target cloud: ${intake.target_cloud.toUpperCase()}; source: ${intake.source}.`,
    ],
    success_criteria: [
      "All workloads run on managed runtimes or governed VMs.",
      "Every data store has automatic backup + encryption.",
      "Cost, security, and reliability KPIs are dashboarded and owned.",
    ],
  };
}

/** Build the target landing-zone NetworkArchitecture from the intake.
 *  Reuses buildProjectArchitecture so it drops straight into the Studio. */
function landingZoneFromIntake(intake: ModernizationIntake): DiscoverResult["landingZone"] {
  const prompt = [
    intake.description.trim(),
    intake.constraints?.compliance ? `Compliance: ${intake.constraints.compliance}.` : "",
    intake.constraints?.regions ? `Regions: ${intake.constraints.regions}.` : "",
    intake.constraints?.scale ? `Scale: ${intake.constraints.scale}.` : "",
    `Target a hub-spoke landing zone with private endpoints, central observability, and managed compute on ${intake.target_cloud.toUpperCase()}.`,
  ].filter(Boolean).join(" ");
  return buildProjectArchitecture(intake.target_cloud, prompt);
}

/** Synthesize all three outputs offline. Deterministic, no AI call. */
export function synthesizeDiscover(intake: ModernizationIntake): DiscoverResult {
  const resources = detectResources(intake);
  return {
    intake,
    dependencyMap: depMapFromResources(resources, intake.hint),
    roadmap: roadmapFromResources(resources, intake),
    landingZone: landingZoneFromIntake(intake),
    source: "offline",
  };
}
