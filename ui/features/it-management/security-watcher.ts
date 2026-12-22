// Security finding watcher — derives "open security incidents" from
// the active project's cloud-connect cache without persisting yet.
// Each critical / high-severity finding becomes a candidate for the
// Security Remediator agent to work.
//
// Per-project; pure reader (read-side only) — the remediation flow
// writes via the Security Remediation workflow which posts back to
// tickets-store + the agent's mock S3 / IAM / SecurityHub APIs.
//
// In Q2 this hook gets replaced with a real subscription to the
// backend's Security Hub stream + the per-project scan-completion
// event so new findings trigger the workflow automatically.
import { useEffect, useMemo, useState } from "react";
import {
  listAllScansSync, listInventorySync, runFindingRulesSync,
} from "../../lib/api/cloud-connect";
import type { AssessmentFinding } from "../cloud-assessment/cloud-assessment-types";

export interface SecurityIncident {
  finding: AssessmentFinding;
  scanId: string;
  /** ISO timestamp — when this finding entered the cache. */
  discoveredAt: string;
  /** Has the user kicked off the remediation workflow on it? */
  remediating: boolean;
}

const REMEDIATING_KEY = "matrix.security.remediating.v1";

function readRemediating(): Set<string> {
  if (typeof localStorage === "undefined") return new Set();
  try {
    const raw = localStorage.getItem(REMEDIATING_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed) : new Set();
  } catch { return new Set(); }
}

function writeRemediating(ids: Set<string>): void {
  try { localStorage.setItem(REMEDIATING_KEY, JSON.stringify(Array.from(ids))); }
  catch { /* non-fatal */ }
}

export function markRemediating(findingId: string): void {
  const cur = readRemediating();
  cur.add(findingId);
  writeRemediating(cur);
}

export function clearRemediating(findingId: string): void {
  const cur = readRemediating();
  cur.delete(findingId);
  writeRemediating(cur);
}

/** Returns the per-project security incidents derived from the
 *  cloud-connect cache. Filters to critical + high; lower severities
 *  show under the Cloud Assessment module's Findings tab. */
export function useSecurityIncidents(projectId: string | undefined): SecurityIncident[] {
  // Triggering a re-derive requires a tiny refresh tick because the
  // cloud-connect cache emits via its own listeners — we don't
  // subscribe (the demo path is static enough). A useState bump on
  // 5s intervals catches any external changes; cheap.
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 5000);
    return () => clearInterval(id);
  }, []);

  return useMemo(() => {
    if (!projectId) return [];
    const out: SecurityIncident[] = [];
    const remediating = readRemediating();
    const scans = listAllScansSync(projectId);
    for (const scan of scans) {
      const inv = listInventorySync(projectId, scan.id);
      if (inv.length === 0) continue;
      const report = runFindingRulesSync(scan.id, inv);
      for (const f of report.findings) {
        if (f.severity !== "critical" && f.severity !== "high") continue;
        out.push({
          finding: f,
          scanId: scan.id,
          discoveredAt: scan.finished_at ?? scan.started_at,
          remediating: remediating.has(f.id),
        });
      }
    }
    return out;
    // tick is intentionally a dep so the effect re-runs on the interval.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, tick]);
}
