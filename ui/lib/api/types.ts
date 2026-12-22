// Run-event contract — mirrors docs/redesign/05-agents-and-mcp.md.
// The AI Workspace right panel and the Agent Control Tower both consume this stream.
export type Tier = "T0" | "T1" | "T2" | "T3" | "T4";

export type RunEventType =
  | "run.started"
  | "agent.activated"
  | "agent.idle"
  | "agent.reasoning"
  | "agent.step"
  | "tool.call"
  | "tool.result"
  | "artifact.produced"
  | "validation.finding"
  | "cost.updated"
  | "gate.pending"
  | "run.finished";

export interface RunEvent {
  seq: number;
  ts: string;
  type: RunEventType;
  /** Which agent emitted this (for the Active Agents panel). */
  agent?: string;
  /** Golden-flow stage (for the Run Context bar). */
  stage?: string;
  /** Blast tier, when this is a tool call. */
  tier?: Tier;
  title?: string;
  text?: string;
  /** Type-specific data (artifact payloads, finding details, cost, …). */
  payload?: Record<string, unknown>;
}

export interface AgentState {
  id: string;
  label: string;
  status: "idle" | "running" | "done";
}
