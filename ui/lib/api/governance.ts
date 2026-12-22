// Governance API — Stage 4 · live compliance posture.
//
// The backend endpoint (routers/governance.py) queries Azure Policy
// Insights (or AWS Config) and returns per-initiative compliant /
// non-compliant counts. When ARM_* creds aren't set OR the query
// fails, the backend returns a schema-valid STUB — flagged with
// `stub: true` + `stub_reason` so the UI can badge the numbers as
// view-time only.

export interface NonCompliantResource {
  resource_id: string;
  resource_type: string;
  policy_name: string;
  reason: string;
}

export interface InitiativeSummary {
  id: string;
  name: string;
  built_in_id: string;
  compliant: number;
  non_compliant: number;
  score: number;                          // 0-100
  top_non_compliant: NonCompliantResource[];
}

export interface ComplianceReport {
  cloud: "azure" | "aws";
  subscription_id: string;
  scanned_at: string;                     // ISO-8601
  stub: boolean;                          // true → view-time stub, no live query
  stub_reason: string;                    // why we fell back
  initiatives: InitiativeSummary[];
}

/** Query live compliance posture from the customer's cloud.
 *
 * @param cloud            "azure" or "aws"
 * @param subscriptionId   Azure sub / AWS account. Optional — when
 *                         empty the backend still returns a stub so
 *                         the UI can render.
 * @param initiativeIds    Optional filter (e.g. ["iso27001","pci_dss"])
 *                         to skip initiatives the customer hasn't
 *                         enabled. Empty = return all seven Azure /
 *                         five AWS.
 */
export async function getCompliancePosture(
  cloud: "azure" | "aws",
  subscriptionId: string,
  initiativeIds?: string[],
  signal?: AbortSignal,
): Promise<ComplianceReport> {
  const qs = new URLSearchParams({ cloud, subscription_id: subscriptionId });
  if (initiativeIds && initiativeIds.length > 0) {
    qs.set("initiative_ids", initiativeIds.join(","));
  }
  const res = await fetch(`/api/governance/compliance?${qs.toString()}`, { signal });
  if (!res.ok) throw new Error(`compliance → ${res.status}`);
  return res.json() as Promise<ComplianceReport>;
}
