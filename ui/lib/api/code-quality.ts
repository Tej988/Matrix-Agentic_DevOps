// Backend Code Quality scan (matrix_mado /api/code-quality/scan, deterministic).
// The UI computes the scan locally for an instant result; when the backend is
// reachable it returns the authoritative score. Maps the backend's snake_case
// payload onto the frontend ScanResult shape. Throws on failure → caller falls
// back to the local engine.
import type { Cloud, NetworkArchitecture } from "../../components/arch-editor/types";
import type { QualitySeverity } from "../../features/code-quality/rules";
import { SEVERITY_ORDER } from "../../features/code-quality/rules";
import type { QualityFinding, ScanResult } from "../../features/code-quality/scan";

interface BackendFinding {
  rule_id: string; title: string; category: "iac" | "cicd"; severity: QualitySeverity;
  framework: string; rationale: string; remediation: string; status: "pass" | "fail";
}
interface BackendScan {
  score: number; grade: string; iac_score: number; cicd_score: number;
  total: number; passed: number; by_severity: [string, number][];
  findings: BackendFinding[]; passes: BackendFinding[];
}

const mapFinding = (f: BackendFinding): QualityFinding => ({
  ruleId: f.rule_id, title: f.title, category: f.category, severity: f.severity,
  framework: f.framework, rationale: f.rationale, remediation: f.remediation, status: f.status,
});

export async function scanArchitectureViaBackend(arch: NetworkArchitecture, cloud: Cloud, signal?: AbortSignal): Promise<ScanResult> {
  const res = await fetch("/api/code-quality/scan", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ architecture: arch, cloud }),
    signal,
  });
  if (!res.ok) throw new Error(`scan → ${res.status}`);
  const d = (await res.json()) as BackendScan;

  const bySeverity = SEVERITY_ORDER.reduce((acc, s) => { acc[s] = 0; return acc; }, {} as Record<QualitySeverity, number>);
  for (const [sev, n] of d.by_severity) bySeverity[sev as QualitySeverity] = n;

  // Backend returns only the context-rule scan today — the TF-string scanner
  // is frontend-only. Fill the new TF fields with neutral defaults so the
  // backend result still satisfies the (now-wider) ScanResult shape; the
  // frontend's local TF scan runs in parallel and is grafted on at render time.
  return {
    score: d.score, grade: d.grade, iacScore: d.iac_score, cicdScore: d.cicd_score,
    total: d.total, passed: d.passed, bySeverity,
    findings: d.findings.map(mapFinding), passes: d.passes.map(mapFinding),
    tfFindings: [], tfScore: 100, tfFiles: 0,
  };
}
