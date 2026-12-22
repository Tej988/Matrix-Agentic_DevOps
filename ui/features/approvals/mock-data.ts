// Offline fixtures for the Approval Inbox. The shape matches the
// backend's planned `/api/approvals` payload (per ADR-004) so when
// the real endpoint lands these become regression fixtures, not
// throwaway content.
import type { Approval } from "../../lib/api/approvals";

// Generate timestamps relative to `now` so the inbox feels alive
// across reloads. Pinned at module load — won't change mid-session.
const now = Date.now();
const iso = (msOffset: number) => new Date(now + msOffset).toISOString();
const HOUR = 60 * 60 * 1000;

export const MOCK_APPROVALS: Approval[] = [
  {
    id: "apr-001",
    agent: "infra",
    agentRunId: "run-1893",
    actionType: "terraform apply",
    target: "rg-prod-payments-eus / aks-cluster",
    severity: "high",
    proposedFix:
      "Apply 12 resources to provision the production AKS cluster with private endpoint and Key Vault integration. Network policy = Calico, node-pool min=3 max=8.",
    diff: `# 12 to add, 0 to change, 0 to destroy

+ azurerm_kubernetes_cluster.aks
+ azurerm_user_assigned_identity.aks_kubelet
+ azurerm_role_assignment.acr_pull
+ azurerm_private_endpoint.aks_kv
+ azurerm_key_vault_secret.aks_admin
+ azurerm_log_analytics_workspace.aks
+ azurerm_monitor_diagnostic_setting.aks
+ azurerm_subnet.aks_nodes
+ azurerm_network_security_group.aks
+ azurerm_subnet_network_security_group_association.aks
+ azurerm_role_assignment.aks_network
+ kubernetes_namespace.matrix`,
    sandbox: {
      status: "passed",
      tier: 2,
      output: "Floci Tier-2 ephemeral RG `sb-matrix-1893`: apply 12/12 succeeded in 4m12s; destroy succeeded.",
      durationMs: 4 * 60 * 1000 + 12_000,
    },
    requestedAt: iso(-2 * HOUR),
    expiresAt: iso(22 * HOUR),
    status: "pending",
  },
  {
    id: "apr-002",
    agent: "l1ops",
    agentRunId: "run-1894",
    actionType: "vm restart",
    target: "vm-prod-app-03 (centralus)",
    severity: "medium",
    rca: "ServiceNow INC0098432 reports HTTP 503 from app-03 since 14:22 UTC. Memory utilisation 96% (threshold 90%); last GC pause 18s. Suspected memory leak in payment-svc v2.18.1 — known issue #4521 from upstream.",
    proposedFix:
      "Rolling restart of vm-prod-app-03. Drain connections via the load balancer first; restart; re-attach after health probe returns 200. Estimated downtime: 0s (LB rotates traffic).",
    sandbox: {
      status: "passed",
      tier: 1,
      output: "Floci Azure local emulator: simulated drain + restart sequence completed in 38s; no errors.",
      durationMs: 38_000,
    },
    requestedAt: iso(-45 * 60 * 1000),
    expiresAt: iso(23.25 * HOUR),
    status: "pending",
  },
  {
    id: "apr-003",
    agent: "security",
    agentRunId: "run-1895",
    actionType: "credential rotation",
    target: "sp-matrix-deploy / federated credential",
    severity: "critical",
    proposedFix:
      "Rotate the federated credential on service-principal sp-matrix-deploy. Reason: 90-day rotation policy hit; secret expires in 4 days. New credential will be issued and pushed to the GitHub OIDC trust; old credential revoked after 24h grace period.",
    sandbox: {
      status: "passed",
      tier: 1,
      output: "Dry-run on Floci local emulator: new federated credential issuance simulated; GitHub OIDC handshake verified.",
      durationMs: 12_000,
    },
    requestedAt: iso(-15 * 60 * 1000),
    expiresAt: iso(23.75 * HOUR),
    status: "pending",
  },
  {
    id: "apr-004",
    agent: "cicd",
    agentRunId: "run-1891",
    actionType: "pipeline merge",
    target: "matrix-core / pr-2104 (release/v1.42)",
    severity: "medium",
    proposedFix:
      "Merge PR #2104 into release/v1.42 after sandbox pipeline run passed all gates (Trivy + Terrascan + unit tests). PR adds rollback step to the production deploy stage.",
    diff: `+ azure-pipelines.yml
+ tests/integration/test_rollback.py
M deploy/scripts/rollback.sh
M README.md`,
    sandbox: {
      status: "passed",
      tier: 1,
      output: "Floci local emulator: pipeline run succeeded; 142 tests passed; Trivy CRITICAL=0; Terrascan HIGH=0.",
      durationMs: 6 * 60 * 1000 + 22_000,
    },
    requestedAt: iso(-4 * HOUR),
    expiresAt: iso(20 * HOUR),
    status: "pending",
  },
  {
    id: "apr-005",
    agent: "rca",
    agentRunId: "run-1888",
    actionType: "config rollback",
    target: "appgw-prod-1 / ssl-policy",
    severity: "high",
    rca: "TLS handshake failures spiked at 09:14 UTC after the ssl-policy was changed to AppGwSslPolicy20220101S (TLS 1.3 only). A subset of customer integrations still use TLS 1.2 — handshake-fail rate jumped from 0.01% to 4.7%.",
    proposedFix:
      "Roll back the App Gateway SSL policy to AppGwSslPolicy20220101 (allows TLS 1.2 + 1.3). Schedule a follow-up to migrate the 4.7% of TLS-1.2 clients over the next 30 days before re-applying the stricter policy.",
    diff: `M ssl-policy:
- policy_name: AppGwSslPolicy20220101S
+ policy_name: AppGwSslPolicy20220101`,
    sandbox: {
      status: "passed",
      tier: 1,
      output: "Floci Azure emulator: ssl-policy revert applied + verified; TLS 1.2 + 1.3 both accepted.",
      durationMs: 18_000,
    },
    requestedAt: iso(-30 * 60 * 1000),
    expiresAt: iso(23.5 * HOUR),
    status: "pending",
  },
  {
    id: "apr-006",
    agent: "quality",
    agentRunId: "run-1880",
    actionType: "dependency update",
    target: "matrix-ui / package.json — react@19.0.0 → react@19.1.0",
    severity: "low",
    proposedFix:
      "Bump React 19.0.0 → 19.1.0 (patch release; security fix CVE-2026-1043, low severity). No breaking API changes. CI matrix passed against 19.1.0 in sandbox.",
    diff: `M package.json
- "react": "^19.0.0",
+ "react": "^19.1.0",
- "react-dom": "^19.0.0",
+ "react-dom": "^19.1.0",`,
    sandbox: {
      status: "passed",
      tier: 1,
      durationMs: 90_000,
    },
    requestedAt: iso(-6 * HOUR),
    expiresAt: iso(18 * HOUR),
    status: "pending",
  },
  // ── Decided rows for history / audit feel ───────────────────────────
  {
    id: "apr-h001",
    agent: "infra",
    agentRunId: "run-1842",
    actionType: "terraform apply",
    target: "rg-prod-data-eus / postgres-flexible",
    severity: "high",
    proposedFix: "Provision a Postgres Flexible Server in HA mode (zone-redundant) for the data platform.",
    sandbox: { status: "passed", tier: 2, durationMs: 5 * 60_000 },
    requestedAt: iso(-26 * HOUR),
    expiresAt: iso(-2 * HOUR),
    status: "applied",
    decidedAt: iso(-25 * HOUR),
  },
  {
    id: "apr-h002",
    agent: "l1ops",
    agentRunId: "run-1820",
    actionType: "disk expansion",
    target: "vm-prod-db-01 / data-disk-0",
    severity: "medium",
    rca: "Disk usage at 92%; nightly backup growth rate suggests fill in 6 days.",
    proposedFix: "Expand data-disk-0 from 1TiB → 2TiB. Online operation; no downtime.",
    sandbox: { status: "passed", tier: 1, durationMs: 22_000 },
    requestedAt: iso(-48 * HOUR),
    expiresAt: iso(-24 * HOUR),
    status: "applied",
    decidedAt: iso(-47 * HOUR),
  },
  {
    id: "apr-h003",
    agent: "security",
    agentRunId: "run-1810",
    actionType: "ip allowlist change",
    target: "kv-prod-secrets / network ACL",
    severity: "high",
    proposedFix: "Add 203.0.113.0/24 to the Key Vault allowlist for the new EU support team office.",
    sandbox: { status: "passed", tier: 1, durationMs: 8_000 },
    requestedAt: iso(-72 * HOUR),
    expiresAt: iso(-48 * HOUR),
    status: "denied",
    decidedAt: iso(-71 * HOUR),
    comment: "Wrong CIDR — security team confirmed the EU office is /28, not /24. Open a new request with the correct range.",
  },
];
