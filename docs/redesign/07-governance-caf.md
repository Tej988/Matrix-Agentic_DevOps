# 07 · Governance — CAF, Well-Architected & scoring

Governance is a first-class, continuous capability — not a final gate. It runs **live** while
the architecture is edited and again at generate time, and it produces the scores the
Architecture Studio and Security & Governance Center display.

## Frameworks evaluated

| Framework | Source | What it checks |
|---|---|---|
| **AWS CAF** | AWS Cloud Adoption Framework | governance, security, operations, platform perspectives |
| **Azure CAF** | Microsoft Cloud Adoption Framework | landing-zone design, management groups, policy, networking |
| **Well-Architected** | AWS WAF / Azure WAF pillars | reliability, security, cost, performance, operational excellence |
| **Compliance overlays** | PCI-DSS, SOC2, HIPAA | control-by-control checklists mapped onto the architecture |

## Rule packs (policy-as-code)

- Rules are **policy-as-code** (OPA / Rego + Conftest), versioned in the repo, grouped into
  packs per framework (`caf-aws`, `caf-azure`, `waf`, `pci`, `soc2`, `hipaa`).
- Two evaluation levels:
  - **Architecture-level** (Design/live): runs against the normalized `Architecture` JSON —
    e.g. *"public subnet detected", "no multi-region DR", "AKS missing Defender", "no backup
    policy"*.
  - **Code-level** (Generate): Checkov/tfsec/gitleaks against the `IaCBundle` + secret scan.
- A rule declares: `id`, `framework`, `severity`, `message`, `remediation`, and the node/line
  it binds to (so findings deep-link into Architecture Studio / Infrastructure Composer).

## Scoring model

| Metric | Computation | Surfaced in |
|---|---|---|
| **Compliance score (%)** | per framework: passed-controls ÷ applicable-controls, severity-weighted | Arch Studio, Security Center |
| **Security score (%)** | 100 − Σ(scanner findings × severity weight), floored at 0 | Security Center |
| **Risk heatmap** | findings bucketed by severity × likelihood | Security Center |
| **DR readiness** | none/low/medium/high from architecture features (multi-region, backups, failover, RTO/RPO) | Arch Studio |
| **Compliance overlays** | ✔/✖ per PCI/SOC2/HIPAA control group | Security Center |
| **Secrets / drift** | gitleaks hits + drift findings count | Security Center, Composer |

Scores are attached to the run and streamed as `validation.finding` + `cost.updated`-style
events so the UI updates live.

## Live validation (the differentiator)

```
edit in Architecture Studio → debounce → validate(Architecture) against active rule packs
   → ValidationReport (findings + scores) → render inline on canvas + right panel
```

Implemented like the existing `useAutoSave` debounce, but calling the validation endpoint;
reuses the deterministic-validator pattern from the current network agent.

## Enforcement

- Findings are **advisory in Suggest mode**, **blocking at the Deliver gate in Approve/Apply
  mode** (a `govern.policy.violated` event blocks deploy until resolved or overridden).
- Overrides are explicit, recorded in the **audit ledger**, and visible in the Agent Control
  Tower — never silent.
- Tiering: governance reads/evaluates only (T0); it never writes — it gates writes performed
  by Deliver.
