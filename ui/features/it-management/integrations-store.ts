// IT Management integrations store. Each integration (ServiceNow,
// Jira, PagerDuty, Ansible Tower, ...) gets a tiny config record
// the user fills via a mock-connect modal. Real OAuth lands in Q2;
// this layer's contract is exactly what the real connector will use.
//
// Org-scoped (not per-project) — these are tenant-wide capabilities
// the IT-for-IT agents fan out into. Listener-pattern + localStorage.
import { useEffect, useState } from "react";

export type IntegrationKind =
  | "servicenow" | "jira" | "pagerduty" | "ansible" | "github" | "slack";

export interface Integration {
  kind: IntegrationKind;
  /** User-set friendly label (defaults to the kind's display name). */
  label: string;
  /** Whether the user clicked through the mock-connect flow. */
  connected: boolean;
  /** Free-form host / org / project key. */
  endpoint: string;
  /** Optional creds — mock only; never store real secrets here. */
  account?: string;
  /** Last sync timestamp (ISO). */
  lastSyncedAt?: string;
  /** Number of records the agent has touched via this integration. */
  recordsSynced?: number;
  createdAt: string;
  updatedAt: string;
}

const LKEY = "matrix.itm.integrations.v1";

type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

function read(): Integration[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(LKEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Integration[]) : [];
  } catch { return []; }
}
function write(items: Integration[]): void {
  try { localStorage.setItem(LKEY, JSON.stringify(items)); }
  catch (err) { console.error("Failed to persist integrations:", err); return; }
  emit();
}

export interface ConnectInput {
  kind: IntegrationKind;
  label?: string;
  endpoint: string;
  account?: string;
}

export function connectIntegration(input: ConnectInput): Integration {
  const now = new Date().toISOString();
  const cur = read().filter((i) => i.kind !== input.kind); // one per kind for now
  const i: Integration = {
    kind: input.kind,
    label: input.label?.trim() || INTEGRATION_META[input.kind].label,
    connected: true,
    endpoint: input.endpoint.trim(),
    account: input.account?.trim() || undefined,
    lastSyncedAt: now,
    recordsSynced: 0,
    createdAt: now,
    updatedAt: now,
  };
  write([...cur, i]);
  return i;
}

export function disconnectIntegration(kind: IntegrationKind): void {
  write(read().filter((i) => i.kind !== kind));
}

export function listIntegrations(): Integration[] {
  return read();
}

export function getIntegration(kind: IntegrationKind): Integration | undefined {
  return read().find((i) => i.kind === kind);
}

export function useIntegrations(): Integration[] {
  const [v, setV] = useState<Integration[]>(listIntegrations);
  useEffect(() => {
    const l = () => setV(listIntegrations());
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  return v;
}

// ── Catalog of available integrations ─────────────────────────────
export interface IntegrationMeta {
  kind: IntegrationKind;
  label: string;
  description: string;
  endpointHint: string;
  accountHint?: string;
  /** "available" → ships today as a local stub; "coming" → Q2. */
  status: "available" | "coming";
}

export const INTEGRATION_META: Record<IntegrationKind, IntegrationMeta> = {
  servicenow: { kind: "servicenow", label: "ServiceNow", description: "Bidirectional ticket sync — incidents, requests, changes.", endpointHint: "https://yourcorp.service-now.com", accountHint: "matrix-bot@yourcorp", status: "available" },
  jira:       { kind: "jira",       label: "Jira",       description: "Issue-tracker mirror for engineering teams.",          endpointHint: "https://yourcorp.atlassian.net",   accountHint: "matrix-bot@yourcorp",   status: "available" },
  pagerduty:  { kind: "pagerduty",  label: "PagerDuty",  description: "On-call paging + incident escalation policies.",        endpointHint: "https://yourcorp.pagerduty.com",   accountHint: "matrix-bot service-key", status: "available" },
  ansible:    { kind: "ansible",    label: "Ansible Tower", description: "Playbook execution for OS-level remediation.",       endpointHint: "https://ansible.yourcorp.internal", accountHint: "matrix-bot token",        status: "available" },
  github:     { kind: "github",     label: "GitHub",     description: "PRs, status checks, deployments.",                       endpointHint: "https://github.com/yourcorp",      accountHint: "matrix-bot app",          status: "available" },
  slack:      { kind: "slack",      label: "Slack",      description: "Channel notifications + slash commands.",                endpointHint: "https://yourcorp.slack.com",       accountHint: "@matrix-bot",             status: "coming" },
};

export const INTEGRATION_KINDS: IntegrationKind[] = ["servicenow", "jira", "pagerduty", "ansible", "github", "slack"];
