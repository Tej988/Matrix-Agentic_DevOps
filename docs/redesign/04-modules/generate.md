# Module · Generate

**Owns:** (4) Terraform/OpenTofu, (5) CI/CD pipelines, (6) Ansible automation.
**Serves UI:** Infrastructure Composer, Pipeline Studio.

## Agents

| Agent | Input → Output | MCP tools |
|---|---|---|
| Terraform/OpenTofu | `Architecture` → `IaCBundle` (HCL module tree) | `iac-terraform.fmt/validate/plan` |
| Pipeline | `Architecture` + target platform → `PipelineBundle` | `ci-*.validate` (Actions/GitLab/ADO/Jenkins) |
| Ansible | `Architecture` → `AnsibleBundle` (roles/playbooks) | `automation-ansible.lint` |

Reuses `pre_sales` iac + cicd agents (expanded from "plan/templates" to real, validated code).

## Flow

```
design.architecture.ready → (fan-out) terraform ‖ pipelines ‖ ansible
   → each validated by its MCP tool (fmt/validate/lint) → self-repair on failure → generate.bundle.ready
```

- Generation is **deterministic-validated**: every artifact is run through its tool
  (`terraform validate`, `actionlint`, `ansible-lint`) before being accepted; failures loop
  the agent (reusing the self-repair pattern in `run_structured_agent`).
- **OpenTofu compatibility:** the IaC tool targets the Terraform CLI contract; OpenTofu is a
  drop-in via the same MCP server (binary selectable per project).

## UI surfaces

- **Infrastructure Composer:** `file-tree` of the module layout + `code-viewer` editor +
  AI assistant with **[Fix Automatically]** (re-invokes the Terraform agent on a finding) +
  drift overlay.
- **Pipeline Studio:** `stage-flow` visual editor; `tabs` select GitHub Actions / GitLab CI /
  Azure DevOps / Jenkins; security gates + approvals are explicit stages.

## Outputs & events

- Artifacts: `IaCBundle`, `PipelineBundle`, `AnsibleBundle`. Emits `generate.bundle.ready`.
- Tier: T0/T2 (fmt/validate/plan are dry; no apply here — apply lives in Deliver).
