// Per-tenant Policy Studio store.
//
// Stage 4 of MATRIX (Governance & Security) lets each project pick
// compliance frameworks, author custom policies, and configure native
// guardrails. Everything authored in the Policy Studio lives here —
// client-side only, keyed by projectId, persisted in localStorage.
// Server-side persistence is a P0 go-live item; the shape is designed
// to round-trip cleanly to a future REST endpoint.
//
// Why localStorage (and not the projects.ts store): policy overrides
// are read by multiple modules (Code Quality scanner skips disabled
// rules; Architecture Studio's TF generator appends emitGovernanceTf
// output). Putting it next to the project mixes concerns and balloons
// projects.ts; keeping it standalone means each consumer imports the
// hook + the two pure helpers and stays decoupled.

import { useEffect, useState } from "react";
import type { Cloud } from "../../components/arch-editor/types";
import type { QualitySeverity } from "../code-quality/rules";

const STORAGE_KEY = "matrix.policy-overrides.v1";

// ── Domain types ─────────────────────────────────────────────────────

export type CustomPolicyEffect = "audit" | "deny" | "modify" | "auditIfNotExists";
export type CustomPolicyScope = "management-group" | "subscription" | "resource-group";

/** A single customer-authored policy. Custom because it's not in the
 *  cloud's built-in catalog; the studio emits it as a definition +
 *  assignment pair on `terraform plan`. */
export interface CustomPolicy {
  id: string;                 // stable client-side uuid
  name: string;
  description: string;
  cloud: Cloud;
  /** Cloud resource type targeted by the policy (e.g. `azurerm_storage_account`,
   *  `aws_s3_bucket`). Stored as a free-form string — the policy
   *  catalog is too large to enum. */
  resourceType: string;
  /** Author-provided expression. Azure: an ARM-style condition JSON
   *  fragment (kept as a string so we can paste it verbatim into the
   *  policy_rule). AWS: a Config rule input parameter map serialised
   *  as JSON. Both are emitted as-is to TF; validation runs cloud-side. */
  condition: string;
  effect: CustomPolicyEffect;
  scope: CustomPolicyScope;
  /** ISO-8601 created-at — surfaced in the table so customers can
   *  tell new entries apart. */
  createdAt: string;
}

/** RBAC role assignment authored in Native Primitives → RBAC. The
 *  emitter turns this into an `azurerm_role_assignment` (Azure) or
 *  an `aws_iam_role_policy_attachment` (AWS). */
export interface RbacAssignment {
  id: string;
  /** Object ID of the AAD principal (user / group / SP) on Azure, or
   *  the IAM principal ARN on AWS. */
  principal: string;
  /** Free-text role — either a built-in name from the dropdown or a
   *  custom role definition id / policy ARN. */
  role: string;
  /** Resource id of the scope target. Empty = subscription / account
   *  root. */
  scope: string;
}

export interface NamingRule {
  /** Cloud resource type the rule applies to (e.g. `azurerm_storage_account`). */
  resourceType: string;
  /** Regex string the resource name must match. Stored as text so the
   *  user can type any pattern; we compile it lazily where needed. */
  pattern: string;
}

export interface TagPolicy {
  /** Tag keys that MUST exist on the resource. */
  requiredKeys: string[];
  /** Optional whitelist of allowed values per tag key. Empty list =
   *  any value accepted. */
  allowedValues: Record<string, string[]>;
}

export type ResourceLockKind = "CanNotDelete" | "ReadOnly";

export interface ResourceLock {
  /** Scope id — management group, subscription, or resource group. */
  scope: string;
  kind: ResourceLockKind;
  reason: string;
}

export interface BudgetAlert {
  /** Monthly budget cap in account currency. */
  amount: number;
  /** Email recipients for the threshold alerts. */
  recipients: string[];
  /** Percentages at which an alert fires (e.g. [50, 80, 100]). */
  thresholds: number[];
}

export interface DefenderConfig {
  /** Plan keys enabled for Defender for Cloud (Azure) — see
   *  DEFENDER_PLANS_AZURE in policy-frameworks.ts for the canonical
   *  list. Values free-form so future plans don't break the store. */
  enabledPlans: string[];
}

export interface SecurityHubConfig {
  /** Standards keys enabled in AWS Security Hub. */
  enabledStandards: string[];
}

export interface NativePrimitivesConfig {
  rbac: RbacAssignment[];
  naming: NamingRule[];
  tags: TagPolicy;
  /** Azure-only; empty array on AWS. */
  locks: ResourceLock[];
  budget?: BudgetAlert;
  /** Mutually exclusive — only one populated per cloud. */
  defender?: DefenderConfig;
  securityHub?: SecurityHubConfig;
}

export interface PolicyOverrides {
  projectId: string;
  cloud: Cloud;
  /** Framework ids enabled for this project — from policy-frameworks.ts. */
  enabledFrameworks: string[];
  /** Built-in rule ids the project explicitly disabled (e.g. IAC001,
   *  TF005, CICD003). Consumers in Code Quality skip these in `runRules`. */
  disabledBuiltInRules: string[];
  /** Per-rule severity bumps. Lets a regulated tenant promote a "low"
   *  to "high" without forking the rule catalog. */
  severityOverrides: Record<string, QualitySeverity>;
  customPolicies: CustomPolicy[];
  nativePrimitives: NativePrimitivesConfig;
  /** ISO-8601 — surfaced in the studio header so customers know how
   *  fresh the overrides are. */
  updatedAt: string;
}

// ── Defaults + factories ─────────────────────────────────────────────

export function emptyNativePrimitives(): NativePrimitivesConfig {
  return {
    rbac: [],
    naming: [],
    tags: { requiredKeys: [], allowedValues: {} },
    locks: [],
    budget: undefined,
    defender: undefined,
    securityHub: undefined,
  };
}

export function defaultOverrides(projectId: string, cloud: Cloud): PolicyOverrides {
  return {
    projectId,
    cloud,
    enabledFrameworks: [],
    disabledBuiltInRules: [],
    severityOverrides: {},
    customPolicies: [],
    nativePrimitives: emptyNativePrimitives(),
    updatedAt: new Date().toISOString(),
  };
}

/** Stable, dependency-free id for a CustomPolicy / RbacAssignment.
 *  We don't need cryptographic uniqueness — this is a client store
 *  scoped to a single browser. */
export function newId(prefix = "pp"): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}${Date.now().toString(36).slice(-4)}`;
}

// ── Persistence layer ────────────────────────────────────────────────

interface StoreFile {
  /** Keyed by projectId. */
  byProject: Record<string, PolicyOverrides>;
}

function readStore(): StoreFile {
  if (typeof window === "undefined") return { byProject: {} };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { byProject: {} };
    const parsed = JSON.parse(raw) as StoreFile;
    if (!parsed || typeof parsed !== "object" || !parsed.byProject) return { byProject: {} };
    return parsed;
  } catch {
    // Malformed JSON — start fresh rather than crash the studio.
    return { byProject: {} };
  }
}

function writeStore(file: StoreFile): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(file));
  } catch {
    // Quota errors are non-fatal — the in-memory React state still
    // reflects the user's edit; persistence will retry on next save.
  }
}

// Cross-tab + in-tab subscription so multiple components reading the
// same project stay in sync. Mirrors the pattern used in projects.ts.
const listeners = new Set<() => void>();
function emitChange(): void {
  for (const l of listeners) l();
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key === STORAGE_KEY) emitChange();
  });
}

// ── Pure accessors (importable by other modules) ────────────────────

/** Synchronous read — used by the TF generator when assembling the
 *  governance bundle. Returns defaults (cloud-agnostic) when no
 *  overrides exist for the project yet. */
export function loadPolicyOverrides(projectId: string, cloud: Cloud): PolicyOverrides {
  const store = readStore();
  const existing = store.byProject[projectId];
  if (!existing) return defaultOverrides(projectId, cloud);
  // Cloud may have changed since the override was written (rare, but
  // possible if a project's cloud was edited). Realign so the emit
  // step doesn't push an Azure pack onto an AWS account.
  if (existing.cloud !== cloud) return { ...existing, cloud };
  return existing;
}

/** Async-style save — synchronous under the hood but returns the
 *  updated row so callers can re-render off the resolved value. */
export function savePolicyOverrides(next: PolicyOverrides): PolicyOverrides {
  const store = readStore();
  const stamped: PolicyOverrides = { ...next, updatedAt: new Date().toISOString() };
  store.byProject[next.projectId] = stamped;
  writeStore(store);
  emitChange();
  return stamped;
}

/** Returns true if the built-in rule is muted for this project. Pure
 *  function so Code Quality's `runRules` can call it on every rule
 *  without an extra hook subscription. */
export function isRuleDisabled(ruleId: string, overrides: PolicyOverrides | null | undefined): boolean {
  if (!overrides) return false;
  return overrides.disabledBuiltInRules.includes(ruleId);
}

/** Returns the effective severity for a rule under the project's
 *  overrides — promoted via severityOverrides if present, otherwise
 *  the default the rule was authored with. */
export function effectiveSeverity(
  ruleId: string,
  defaultSev: QualitySeverity,
  overrides: PolicyOverrides | null | undefined,
): QualitySeverity {
  if (!overrides) return defaultSev;
  return overrides.severityOverrides[ruleId] ?? defaultSev;
}

// ── React hook ───────────────────────────────────────────────────────

export interface UsePolicyOverridesResult {
  overrides: PolicyOverrides;
  save: (next: PolicyOverrides) => void;
  /** Functional update — runs the reducer against the current
   *  overrides and persists the result. Use this for fine-grained
   *  patches (toggle one framework, add one rbac row, etc.). */
  update: (mutator: (prev: PolicyOverrides) => PolicyOverrides) => void;
  reset: () => void;
}

// Server-side round-trip. The backend exposes
// GET/PUT/DELETE /api/governance/overrides/:projectId (see
// backend/matrix_mado/routers/governance.py). Both sides read the
// same PolicyOverrides shape. localStorage stays as the offline
// fallback + optimistic cache; the server is authoritative when
// reachable.

async function fetchServerOverrides(projectId: string): Promise<PolicyOverrides | null> {
  if (typeof window === "undefined") return null;
  try {
    const res = await fetch(`/api/governance/overrides/${encodeURIComponent(projectId)}`);
    if (!res.ok) return null;
    const body = (await res.json()) as { project_id: string; cloud: Cloud; config: unknown; updated_at?: string } | null;
    if (!body || !body.config || typeof body.config !== "object") return null;
    // The server round-trips the client's PolicyOverrides shape verbatim.
    const cfg = body.config as Partial<PolicyOverrides>;
    return {
      projectId: body.project_id,
      cloud: body.cloud,
      enabledFrameworks: cfg.enabledFrameworks ?? [],
      disabledBuiltInRules: cfg.disabledBuiltInRules ?? [],
      severityOverrides: cfg.severityOverrides ?? {},
      customPolicies: cfg.customPolicies ?? [],
      nativePrimitives: cfg.nativePrimitives ?? emptyNativePrimitives(),
      updatedAt: cfg.updatedAt ?? body.updated_at ?? new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

async function pushServerOverrides(next: PolicyOverrides): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    await fetch(`/api/governance/overrides/${encodeURIComponent(next.projectId)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        project_id: next.projectId,
        cloud: next.cloud,
        config: next,
      }),
    });
  } catch {
    // Offline or backend down — the localStorage cache still holds
    // the latest edit, so a later reload can retry.
  }
}

/** Subscribe to a project's policy overrides. Re-renders on any
 *  cross-component or cross-tab write. Hydrates from the backend on
 *  mount when the tenant has server-persisted overrides; mirrors
 *  every write to the backend so a second device sees the latest
 *  edit on next load. */
export function usePolicyOverrides(projectId: string | null | undefined, cloud: Cloud): UsePolicyOverridesResult {
  const initial: PolicyOverrides =
    projectId ? loadPolicyOverrides(projectId, cloud) : defaultOverrides("__sample__", cloud);
  const [state, setState] = useState<PolicyOverrides>(initial);

  // Re-pull on project/cloud change + on any store emit. Kicks off an
  // async server hydrate; when it lands, adopt the server version if
  // it's newer than the local cache. Race with in-progress edits is
  // fine — the local timestamp comparison keeps the freshest write.
  useEffect(() => {
    if (!projectId) {
      setState(defaultOverrides("__sample__", cloud));
      return;
    }
    setState(loadPolicyOverrides(projectId, cloud));
    const refresh = () => {
      if (!projectId) return;
      setState(loadPolicyOverrides(projectId, cloud));
    };
    listeners.add(refresh);

    // Best-effort server hydrate. If the server says something the
    // client hasn't seen yet (or its updatedAt is later than ours),
    // adopt it. Purely a "hey, another device edited this" merge.
    let cancelled = false;
    fetchServerOverrides(projectId).then((server) => {
      if (cancelled || !server) return;
      setState((prev) => {
        const localTs = Date.parse(prev.updatedAt) || 0;
        const serverTs = Date.parse(server.updatedAt) || 0;
        if (serverTs <= localTs) return prev;
        // Server is newer — persist locally + adopt in-memory.
        savePolicyOverrides({ ...server, projectId });
        return server;
      });
    });

    return () => {
      cancelled = true;
      listeners.delete(refresh);
    };
  }, [projectId, cloud]);

  const save = (next: PolicyOverrides) => {
    if (!projectId) {
      // Sample mode — keep edits in-memory so the studio is still
      // explorable without a project, but skip persistence.
      setState({ ...next, updatedAt: new Date().toISOString() });
      return;
    }
    const stamped = savePolicyOverrides({ ...next, projectId });
    setState(stamped);
    // Fire-and-forget server mirror. Backend failure is non-fatal —
    // the local cache already has the edit.
    void pushServerOverrides(stamped);
  };

  const update = (mutator: (prev: PolicyOverrides) => PolicyOverrides) => {
    save(mutator(state));
  };

  const reset = () => {
    save(defaultOverrides(projectId ?? "__sample__", cloud));
  };

  return { overrides: state, save, update, reset };
}
