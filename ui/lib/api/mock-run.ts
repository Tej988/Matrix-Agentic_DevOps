// Mock run generator — replays a believable multi-agent run with no backend.
// In production this is replaced by an SSE/WS subscription to POST /api/runs
// (the event shape is identical — see docs/redesign/05-agents-and-mcp.md).
import type { RunEvent } from "./types";

export interface ScheduledEvent {
  at: number; // ms after run start
  ev: Omit<RunEvent, "seq" | "ts">;
}

const AGENTS = [
  { id: "architecture", label: "Architecture Agent", stage: "architecture" },
  { id: "security", label: "Security Agent", stage: "validate_arch" },
  { id: "terraform", label: "Terraform Agent", stage: "generate" },
  { id: "cost", label: "Cost Agent", stage: "generate" },
  { id: "validation", label: "Validation Agent", stage: "validate_arch" },
];

/** Build a timed event sequence for a prompt. ~9s, ~20 events. */
export function buildMockRun(prompt: string): ScheduledEvent[] {
  const clouds = detectClouds(prompt);
  const compliance = /pci|hipaa|soc/i.test(prompt) ? 87 : 94;
  const s: ScheduledEvent[] = [];
  let t = 0;
  const push = (gap: number, ev: ScheduledEvent["ev"]) => { t += gap; s.push({ at: t, ev }); };

  push(150, { type: "run.started", stage: "requirements", title: "Run started", text: prompt });
  push(500, { type: "agent.activated", agent: "architecture", stage: "requirements", title: "Architecture Agent" });
  push(500, { type: "agent.reasoning", agent: "architecture", stage: "requirements", text: `Parsing intent → clouds: ${clouds.join(" + ")}; detecting workloads, compliance, DR.` });
  push(700, { type: "agent.step", agent: "architecture", stage: "architecture", title: "Chose topology", text: "hub-spoke with private endpoints; multi-region for DR" });
  push(600, { type: "tool.call", agent: "architecture", stage: "architecture", tier: "T0", title: "cloud.regions.list", text: clouds.join(", ") });
  push(500, { type: "artifact.produced", agent: "architecture", stage: "architecture", title: "Architecture drafted", payload: { kind: "architecture", clouds, nodes: 12, vnets: clouds.length * 2, connections: 14 } });

  push(500, { type: "agent.idle", agent: "architecture" });
  push(300, { type: "agent.activated", agent: "security", stage: "validate_arch", title: "Security Agent" });
  push(600, { type: "agent.reasoning", agent: "security", stage: "validate_arch", text: "Evaluating against CAF + Well-Architected; scanning for public exposure & encryption gaps." });
  push(600, { type: "agent.step", agent: "security", stage: "validate_arch", title: "Added WAF automatically", text: "front door + WAF in the public tier" });
  push(500, { type: "validation.finding", agent: "security", stage: "validate_arch", title: "Finding", text: "Public subnet detected on data tier", payload: { severity: "high" } });
  push(400, { type: "validation.finding", agent: "security", stage: "validate_arch", title: "Finding", text: "Missing multi-region DR for stateful store", payload: { severity: "medium" } });

  push(400, { type: "agent.idle", agent: "security" });
  push(300, { type: "agent.activated", agent: "terraform", stage: "generate", title: "Terraform Agent" });
  push(700, { type: "agent.step", agent: "terraform", stage: "generate", title: "Generated modules", text: "networking · compute · security · observability" });
  push(500, { type: "tool.call", agent: "terraform", stage: "generate", tier: "T0", title: "terraform.validate", text: "0 errors" });
  push(400, { type: "artifact.produced", agent: "terraform", stage: "generate", title: "IaC generated", payload: { kind: "iac", files: 18, language: "hcl" } });

  push(300, { type: "agent.idle", agent: "terraform" });
  push(300, { type: "agent.activated", agent: "cost", stage: "generate", title: "Cost Agent" });
  push(600, { type: "cost.updated", agent: "cost", stage: "generate", title: "Estimated cost", payload: { monthlyUsd: 4300 } });
  push(300, { type: "agent.step", agent: "cost", stage: "generate", title: "Suggested savings", text: "reserved instances → ~18% lower" });

  push(300, { type: "agent.idle", agent: "cost" });
  push(300, { type: "agent.activated", agent: "validation", stage: "validate_arch", title: "Validation Agent" });
  push(600, { type: "artifact.produced", agent: "validation", stage: "validate_arch", title: "Compliance scored", payload: { kind: "compliance", score: compliance, risks: 2, dr: "Medium" } });
  push(500, { type: "artifact.produced", agent: "validation", stage: "deliver", title: "Deployment plan ready", payload: { kind: "plan", steps: ["Open PR on target repo", "CI: terraform plan", "Approve (1 reviewer)", "Apply to dev", "Promote → staging → prod (gated)"] } });
  push(300, { type: "agent.idle", agent: "validation" });

  push(300, { type: "gate.pending", stage: "deliver", title: "Approval required", text: "Deploy to dev awaits 1 approver (T3)" });
  push(300, { type: "run.finished", stage: "deliver", title: "Run complete", payload: { compliance, monthlyUsd: 4300, risks: 2 } });

  return s;
}

export const AGENT_LABELS: Record<string, string> = Object.fromEntries(
  AGENTS.map((a) => [a.id, a.label]),
);

function detectClouds(prompt: string): string[] {
  const out: string[] = [];
  if (/\baws|eks\b/i.test(prompt)) out.push("AWS");
  if (/\bazure|aks\b/i.test(prompt)) out.push("Azure");
  return out.length ? out : ["Azure"];
}
