# Module · Deliver

**Owns:** (7) Git integration, GitOps PR flow, (9) deployment.
**Serves UI:** GitOps & Deployment Hub.

## Agents & services

| Component | Input → Output | MCP tools | Tier |
|---|---|---|---|
| GitOps agent | bundle → `PullRequestRef` | `scm-*.branch.create`, `pr.create`, `pr.comment` | T2 (write branch), T1 (comment) |
| Branching | `Requirements` → `BranchingStrategy` | none | T0 |
| Deploy service | approved PR → `DeploymentRef` | `ci-*.trigger`, `iac-terraform.apply` | **T4** (gated) |

Reuses `pre_sales` branching agent; GitOps agent + deploy service are new.

## GitOps-first model

```
generate.bundle.ready + govern.scan.passed
   → GitOps agent opens a PR on the target SCM (files = IaC/pipelines/ansible)   [T2/T3]
   → CI on the SCM runs plan + gates (the generated pipeline)
   → human approval at the gate (Agent Control Tower / Deployment Hub)            [HITL]
   → apply via CI (preferred) or deploy service (direct, T4)                      [T4]
   → deliver.deployment.ready
```

- **Deployment is a PR, not a button by default.** The platform pushes change through Git
  and lets CI reconcile it (GitOps). A **direct `terraform apply`** is available but is a
  **T4** action requiring 2 approvers + change window.
- **Multi-SCM:** identical flow across GitHub, GitLab, Bitbucket, Azure Repos — the only
  difference is which `scm-*` MCP server is selected (uniform connector contract, see
  [06-multicloud-and-connectors.md](../06-multicloud-and-connectors.md)).
- **Environment promotion** (dev → staging → prod) is modeled as successive gated applies.
- **Rollback** = revert PR (and, for direct applies, re-apply the previous state).

## UI surfaces

- **GitOps & Deployment Hub:** repo/PR header, `diff-viewer` (PR diff), `stage-flow`/`timeline`
  (env promotion), drift indicator, rollback control.
- Approvals surface in the **Agent Control Tower**.

## Events

Emits `deliver.pr.opened`, `deliver.deployment.ready`, `deliver.rollback.done`. Consumes
`generate.bundle.ready`, `govern.scan.passed`, `operate.drift.detected` (remediation PRs).
