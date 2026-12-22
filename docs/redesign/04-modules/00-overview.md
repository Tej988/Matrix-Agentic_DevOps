# 04 · Backend capability-modules — overview

The product is organized as **capability-modules** along the infrastructure lifecycle, plus
a **Conversational Orchestrator** that threads them and a **Control Plane** that administers
them. Each module is self-contained (its own agents, prompts, schemas, MCP tool needs,
events, and a manifest) and plugs into the shared platform via the **Module Runtime**.

## The modules

| Module | Owns (capabilities) | Serves UI module(s) | Spec |
|---|---|---|---|
| **Design** | NL requirements, architecture generation, CAF/WAF validation | AI Workspace, Architecture Studio | [design.md](design.md) |
| **Generate** | Terraform/OpenTofu, CI/CD pipelines, Ansible | Infrastructure Composer, Pipeline Studio | [generate.md](generate.md) |
| **Govern** | security/compliance validation, policy-as-code, scoring | Security & Governance Center, Architecture Studio (live) | [govern.md](govern.md) |
| **Deliver** | Git integration, GitOps PR flow, deploy | GitOps & Deployment Hub | [deliver.md](deliver.md) |
| **Operate** | monitoring, drift, self-healing/remediation | Operations & Observability | [operate.md](operate.md) |
| **Orchestrator** | the golden-flow state machine + streaming | AI Workspace, Agent Control Tower | [orchestrator.md](orchestrator.md) |
| **Control Plane** | tenants, connectors/credentials, RBAC, audit, cost, kill switch | Admin/Settings (within shell) | [control-plane.md](control-plane.md) |

## Module manifest (carried forward from the legacy design)

Each module declares a manifest the **Module Runtime** validates and uses to mount routes,
register agents/events, enforce mode/tier, and render the sidebar entry:

```yaml
module:
  id: design
  name: Design
  version: 1.0.0
modes: { default: apply, available: [suggest, approve, apply] }   # "apply" = produce artifacts
ui:
  surfaces: [ai-workspace, architecture-studio]    # which Mission-Control modules it powers
agents:
  - { id: requirements, model: mado-llm-heavy }
  - { id: architecture, model: mado-llm-heavy }
  - { id: validation,   model: mado-llm-heavy }
tools_required: [cloud-aws.read, cloud-azure.read, scanners.opa, knowledge.rag]
blast_tiers_used: [T0]
events:
  emits:    [design.architecture.ready, design.validation.failed]
  consumes: [project.created]
```

## Lifecycle & trust

Modules graduate **Suggest → Approve → Apply** (per tenant), with tiered tool access T0–T4.
A new module starts advisory; it earns write/apply privileges as its evals pass and its
actions prove safe. See the guardrail layer + modes in [03-architecture.md](../03-architecture.md)
and enforcement/tiers in [07-governance-caf.md](../07-governance-caf.md).

## Composition via events

Modules are decoupled and chain through events on the run:

```
project.created → Design(requirements→architecture→validate) → design.architecture.ready
   → Generate(terraform·pipelines·ansible) → generate.bundle.ready
   → Govern(security scan) → govern.scan.passed | govern.policy.violated
   → Deliver(open PR → approve → deploy) → deliver.deployment.ready
   → Operate(monitor) → operate.drift.detected → Remediation → deliver(remediation PR)
```
