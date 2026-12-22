# Module · Operate (later phase)

**Owns:** (10) continuous monitoring & remediation.
**Serves UI:** Operations & Observability.

> Scheduled last per the product scope, but designed now so the data model and event stream
> already support it.

## Agents & services

| Component | Input → Output | MCP tools | Tier |
|---|---|---|---|
| Monitor | live cloud state → `HealthSnapshot`, `CostAnomaly` | `cloud-*.read`, pricing | T0 |
| Drift detector | live state vs. IaC state → `DriftFinding[]` | `cloud-*.read`, `iac-terraform.plan` | T0/T2 |
| Incident/RCA | alert/incident → `RootCauseReport` | `cloud-*.read`, logs | T0 |
| Remediation | `DriftFinding`/incident → remediation PR | `scm-*` (via Deliver) | T2 (PR) · T4 (apply) |

## Self-healing loop

```
monitor → drift/incident detected → RCA → Remediation agent drafts fix
   → opens remediation PR (Deliver, GitOps)   [T2]
   → human approves (or auto for low-tier, policy-permitting)   [HITL/policy]
   → CI applies → operate.remediation.done
```

- **Self-healing is GitOps too:** remediation flows back through the Deliver module as a PR,
  so every autonomous fix is reviewable and reversible — not a silent live mutation.
- **Cost anomalies** feed back into the Cost agent's future estimates.

## UI surfaces

- **Operations & Observability:** `live-resource` cards, `platform-topology` map,
  `area-spark`/`sparkline` trends, `number-ticker` KPIs; AI incident analysis + RCA panel.

## Events

Emits `operate.drift.detected`, `operate.incident.opened`, `operate.remediation.done`.
Consumes `deliver.deployment.ready`.
