# 06 · Multi-cloud & connectors

Every external system — cloud, SCM, CI — is reached through a **connector** exposed as an
**MCP server** with a uniform contract. Agents target capabilities, not vendors; adding a
provider never touches agent code.

## Providers in scope

| Kind | Providers | MCP server |
|---|---|---|
| **Cloud** | AWS, Azure | `cloud-aws`, `cloud-azure` |
| **SCM** | GitHub, GitLab, Bitbucket, Azure Repos | `scm-github`, `scm-gitlab`, `scm-bitbucket`, `scm-azure-repos` |
| **CI** | GitHub Actions, GitLab CI, Azure DevOps, Jenkins | `ci-actions`, `ci-gitlab`, `ci-azdo`, `ci-jenkins` |
| **IaC** | Terraform / OpenTofu | `iac-terraform` |
| **Automation** | Ansible | `automation-ansible` |
| **Scanners** | Checkov, tfsec, gitleaks, OPA, Conftest | `scanners` |

> GCP is out of scope now but the stencil catalog already includes it — adding it later is a
> new `cloud-gcp` MCP server satisfying the same contract.

## Uniform cloud connector contract

Each `cloud-*` server implements the same capability set, so the Architecture/Cost/Monitor
agents are cloud-agnostic:

| Capability | Tools (normalized) | Tier |
|---|---|---|
| discovery | `regions.list`, `sku.list`, `quota.get` | T0 |
| inventory | `resource.describe`, `network.get`, `state.read` | T0 |
| pricing | `pricing.get` (per resource/region) | T0 |
| provision | `deployment.create/update`, `apply` | **T4** |

The platform maps a normalized resource model (vnet/subnet/service/…) to provider-specific
shapes inside each connector — agents emit the normalized `Architecture`, connectors realize
it.

## Uniform SCM connector contract

| Capability | Tools | Tier |
|---|---|---|
| read | `repo.get`, `branch.list`, `file.read` | T0 |
| propose | `branch.create`, `file.put`, `pr.create`, `pr.comment` | T1/T2 |
| integrate | `pr.merge`, `tag.create` | T3 |

GitOps flows are identical across all four SCMs; only the connector differs. Credentials come
from the **vault** and are injected by the connector (never exposed to the agent/sandbox).

## Uniform CI connector contract

| Capability | Tools | Tier |
|---|---|---|
| author | `workflow.render`, `workflow.validate` (actionlint / gitlab-ci-lint / azdo-validate / jenkins-lint) | T0 |
| run | `pipeline.trigger`, `run.status`, `run.logs` | T2 |

The Pipeline agent emits a normalized `PipelineBundle`; each CI connector renders it to that
platform's native YAML/Jenkinsfile.

## Selection & configuration

- A **project** declares its target cloud(s), SCM, and CI platform (Control Plane).
- The Module Runtime resolves the right MCP servers for the run from the project's connectors.
- **Mock mode:** every connector ships a `mock` implementation returning schema-valid stub
  data, so a full multi-cloud run streams end-to-end with zero real credentials.

## Why MCP

- **Security boundary:** agents can only do what a tool exposes; the Guardrail layer tiers and
  gates each tool call; credentials stay server-side.
- **Extensibility:** new vendor = new server, same contract — mirrors the existing
  provider-routing decoupling in `llm/client.py`.
- **Testability:** connectors are independently testable (and mockable) without agents.
