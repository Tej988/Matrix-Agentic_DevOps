# 00 · Vision

## One-liner

**An AI-native Cloud Engineering Workspace** — describe the platform you want in plain
English, and autonomous agents design it, validate it against enterprise frameworks,
generate the Terraform/OpenTofu + pipelines + automation, push it through Git with the
right approvals, deploy it, and keep it healthy.

## Positioning

It should feel like these tools combined into **one** intelligent workspace:

| Reference | What we borrow |
|---|---|
| **Cursor** (for infrastructure) | conversational, AI-pair-engineering feel; inline "fix it" actions |
| **GitHub Copilot Workspace** | prompt → plan → artifacts, all reviewable before commit |
| **Backstage** | a single developer/platform portal; catalog of projects, templates, repos |
| **Datadog** | live operational health, observability, anomaly surfacing |
| **Harness** | deployment/pipeline control plane with gates and rollback |
| **Humanitec** | platform-orchestration / internal developer platform abstractions |

## Three primary goals

1. **Prompt-to-Infrastructure.** *"Create a PCI-compliant AKS + EKS multi-cloud platform
   with GitHub Actions and DR."* → agents autonomously produce architecture → validation →
   Terraform → pipelines → PR → deployment.
2. **Enterprise governance.** Validate against **AWS CAF**, **Azure CAF**, and
   **Well-Architected**; report security and compliance posture (PCI, SOC2, HIPAA);
   enforce architecture best practices.
3. **Autonomous platform engineering.** The system self-corrects, recommends improvements,
   detects drift, and proposes remediation — with a human in the loop for anything risky.

## Principles

- **Conversational, never form-based.** No "fill 100 cloud forms." A prompt plus a live,
  explainable agent run is the primary interaction.
- **Explainable & trusted.** Users *see the AI think* (Agent Control Tower). Every action is
  attributable, approvable, and reversible. Enterprises will not adopt opaque autonomy.
- **AI agents + MCP.** Specialist agents act only through **MCP tools**; the tool layer is
  the security and extensibility boundary.
- **GitOps + policy-as-code.** Change flows through Git with policy gates; infrastructure
  state is reconciled, not hand-applied.
- **Fluid + autonomous + explainable** is the UX bar for every screen.

## Personas

| Persona | Primary surfaces | Job to be done |
|---|---|---|
| Platform Engineer | AI Workspace, Infrastructure Composer, GitOps Hub | Stand up & evolve golden-path platforms |
| Cloud Architect | Architecture Studio, Security & Governance | Design compliant, cost-aware multi-cloud architecture |
| DevOps Engineer | Pipeline Studio, GitOps Hub | CI/CD generation, environment promotion |
| SRE | Operations & Observability, Agent Control Tower | Drift/incident remediation, self-healing |
| Security / Compliance | Security & Governance Center | Posture, policy violations, framework attestations |
| Enterprise Architect | Architecture Studio, Security & Governance | Standards enforcement across teams/clouds |

## Scope

**In scope (this product):**
- Clouds: **AWS, Azure**.
- SCM: **GitHub, GitLab, Bitbucket, Azure Repos**.
- CI: **GitHub Actions, GitLab CI, Azure DevOps, Jenkins**.
- IaC: **Terraform / OpenTofu**; automation: **Ansible**.
- Governance: AWS CAF, Azure CAF, Well-Architected; compliance overlays PCI / SOC2 / HIPAA.
- The 8 Mission-Control UI modules (Operations & Observability is a later phase).

**Out of scope (for now):**
- GCP and other clouds (the stencil catalog already includes GCP, so it's a later add via a connector).
- On-prem/bare-metal provisioning.
- Full SaaS multi-tenant billing.
- Mobile UI.

## What "done" looks like for the redesign blueprint

A reader can trace the golden flow end-to-end — from a single prompt to a deployed,
monitored platform — and see, at each stage, which **UI surface**, **agent(s)**,
**MCP tool(s)**, **guardrail tier**, and **data entities** are involved, with the
existing design system reused throughout.
