# Module · Govern

**Owns:** (8) security/compliance validation, policy-as-code, posture scoring.
**Serves UI:** Security & Governance Center, and the **live validation** in Architecture Studio.

## Agents & engine

| Component | Input → Output | Tools |
|---|---|---|
| Validation (shared w/ Design) | `Architecture` → CAF/WAF `ValidationReport` | `scanners.opa`, `conftest` (CAF rule packs) |
| Security agent | `IaCBundle`/`Architecture` → `SecurityReport` | `checkov`, `tfsec`, `gitleaks` |
| Policy engine (deterministic) | any artifact → pass/fail + violations | OPA / Rego policy-as-code |

Reuses the `pre_sales` policy agent (OPA + Azure Policy) and the network validator pattern.

## Scoring model (powers the dashboards)

- **Compliance score (%)** per framework: AWS CAF, Azure CAF, Well-Architected.
- **Security score (%)**: weighted by scanner findings severity.
- **Compliance overlays:** PCI / SOC2 / HIPAA checklists (✔/✖ per control).
- **Risk heatmap:** severity × likelihood.
- **DR readiness:** none / low / medium / high (from architecture features: multi-region,
  backups, failover).
- **Secrets exposure & drift:** counts surfaced as critical issues.

See [07-governance-caf.md](../07-governance-caf.md) for the rule-pack model and how scores
are computed.

## Flow

```
generate.bundle.ready → security_scan (checkov/tfsec/gitleaks) + policy.eval (OPA)
   → SecurityReport + scores → govern.scan.passed | govern.policy.violated (blocks Deliver)
```

- Runs **live** during design (architecture-level CAF) and again at **generate** time
  (code-level scanners) — two passes, same scoring surface.
- A `govern.policy.violated` event blocks the Deliver gate until resolved or explicitly
  overridden in the Agent Control Tower (audited).

## UI surfaces

- **Security & Governance Center:** scores (`progress`), critical issues (`badge`),
  compliance checklist, risk heatmap (recharts), policy diffs (`diff-viewer`).
- **Architecture Studio (right panel):** live findings as the user edits.

## Tier

T0 (read-only scans/eval). Enforcement (blocking a deploy) is a guardrail, not a write.
