# Redesign Blueprint — AI-native Cloud Engineering Workspace

> **Status:** Blueprint (design-only). No application code is migrated by these docs.
> They are the agreed source of truth for the redesign; implementation follows in
> later passes. The legacy product docs in [`../../_workspace/docs/`](../../_workspace/docs/)
> are kept as history.

## What this is

A redesign of the product from a 6-module "agentic DevOps" prototype into an
**AI-native Cloud Engineering Workspace** — one intelligent workspace that feels like
*Cursor for infrastructure + GitHub Copilot Workspace + Backstage + Datadog + Harness + Humanitec*.

The experience is **conversational, autonomous, and explainable** — never form-based.
A user describes intent in natural language; AI agents reason live; architecture,
validation, cost, risks, and a deployment plan materialize across a set of purpose-built
surfaces ("Mission Control").

## The golden flow

```
Prompt → Architecture → Validation → Terraform → Pipelines → Security Scan → Git Push → Approval → Deployment
        (Arch agent)   (CAF/WAF)    (TF/Tofu)    (CI gen)     (scanners)     (GitOps)   (HITL)      (gated apply)
```

Everything in the workspace is a live view of *one run* moving through this flow.

## Read in this order

| # | Doc | What it covers |
|---|---|---|
| 0 | [00-vision.md](00-vision.md) | Positioning, goals, personas, principles, scope |
| 1 ⭐ | [01-mission-control-ui.md](01-mission-control-ui.md) | **Layer 1 — the 8 UI modules (the most important part)** |
| 2 | [02-design-system-reuse.md](02-design-system-reuse.md) | Which existing components each UI module reuses ("keep UI standards") |
| 3 | [03-architecture.md](03-architecture.md) | Layered platform architecture powering the UI |
| 4 | [04-modules/](04-modules/) | Backend capability-modules (Design/Generate/Govern/Deliver/Operate + Orchestrator + Control Plane) |
| 5 | [05-agents-and-mcp.md](05-agents-and-mcp.md) | Agent roster, MCP tool catalog, live reasoning-stream contract |
| 6 | [06-multicloud-and-connectors.md](06-multicloud-and-connectors.md) | AWS/Azure + GitHub/GitLab/Bitbucket/Azure Repos + CI connectors |
| 7 | [07-governance-caf.md](07-governance-caf.md) | CAF / Well-Architected validation + compliance scoring |
| 8 | [08-data-model.md](08-data-model.md) | Core entities (project, run, architecture, artifact, deployment, …) |
| 9 | [09-frontend-redesign.md](09-frontend-redesign.md) | Frontend IA, module registry, API client + streaming |
| 10 | [10-backend-redesign.md](10-backend-redesign.md) | Backend module registry, package layout, engine reuse |
| 11 | [11-migration-and-phasing.md](11-migration-and-phasing.md) | Current→target mapping, phase order |

## Audience-based entry points

- **Product / leadership:** 00 → 01 → 07.
- **Frontend engineers:** 01 → 02 → 09.
- **Backend / platform engineers:** 03 → 05 → 10 → 06.
- **Security / compliance:** 07 → 04 (Govern) → 05.

## Non-negotiables carried into the redesign

1. **The design system is preserved verbatim** — see [02-design-system-reuse.md](02-design-system-reuse.md).
2. **Conversational, not form-based** — the prompt + streamed reasoning is the primary entry.
3. **Explainable** — every autonomous action is visible and reversible in the Agent Control Tower.
4. **GitOps-first** — generate → PR → CI applies; direct apply is a gated, high-tier action.
5. **MCP is the only tool boundary** — adding a cloud/SCM/CI provider = adding an MCP server.
6. **Runs offline** — the `mock` LLM provider + mock MCP responses keep the workspace demoable with zero credentials.
