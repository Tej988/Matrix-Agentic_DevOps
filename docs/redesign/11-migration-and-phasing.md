# 11 · Migration & phasing

How we get from today's `feature/27-05-26` codebase to the redesigned platform —
**UI-first**, reusing every working seam, with Operations last.

## Current → target mapping

### Backend (`matrix_mado`)

| Today | Target home | Action |
|---|---|---|
| `core/agent_runner.run_structured_agent` | `core/` (unchanged) | reuse verbatim |
| `llm/client.py` (+ `mock`), `llm/cost.py` | `llm/` (unchanged) | reuse; extend pricing |
| `modules/pre_sales/agents/intent.py` | `modules/design` (Requirements agent) | move |
| `modules/pre_sales/agents/network.py` (+ validator, drawio, stencils, layout) | `modules/design` (Architecture + Validation) | move; stencils feed multi-cloud |
| `modules/pre_sales/agents/iac.py` | `modules/generate` (Terraform/OpenTofu) | move; expand to validated code |
| `modules/pre_sales/agents/cicd.py` | `modules/generate` (Pipeline) | move; multi-CI |
| `modules/pre_sales/agents/branching.py` | `modules/deliver` (Branching) | move |
| `modules/pre_sales/agents/policy.py` | `modules/govern` (Security/policy) | move; add scanners + CAF packs |
| `modules/pre_sales/agents/proposal.py` + `retrieval.py` | knowledge/RAG service + Design | keep as optional proposal output |
| `routers/pre_sales.py` (hardcoded mount) | `runtime/registry.py` + `routers/runs.py` | replace hardcode with registry mount |
| `db/models.py` `Session` | `db/` `Run` + new tables | Alembic revision (sessions→runs) |
| `settings.py` | `settings.py` | extend (connectors, vault, streaming) |

### Frontend (`ui`)

| Today | Target home | Action |
|---|---|---|
| `components/ui/*`, `layout/*`, `charts/*`, `arch-editor/*`, `index.css` | unchanged | **reuse verbatim** |
| `pages/pre-sales/*` (intake/confirm/generation/output) | `features/ai-workspace` + `features/architecture-studio` + `features/infra-composer` | recompose into the new surfaces |
| `pages/*` (code-quality, cicd, finops, platform, admin, …) | `features/*` (governance, pipeline-studio, operations, control-plane) | migrate; back with API client (mock until BE) |
| inline `fetch` + `sessionStorage` keys | `lib/api/*` + `lib/run-context` | replace shuttle with server-side `run` |
| hardcoded sidebar | `lib/registry.ts` | config-driven |

## Phase order (UI-first)

```
P0  Blueprint (this doc set)                                          ✅ deliverable of this pass
P1  Skeleton + registry (FE + BE)
     - module registry (FE sidebar/routes; BE manifest mounting)
     - central API client + stream client (mockable)
     - run entity + Alembic sessions→runs
     - shell + Run Context bar
P2  AI Workspace + Architecture Studio (Design module)
     - orchestrator MVP (Requirements→Architecture→Validation) with live event stream
     - reuse arch-editor; live CAF validation (rule packs v1, architecture-level)
     - mock provider end-to-end (no creds)
P3  Infrastructure Composer + Pipeline Studio (Generate module)
     - Terraform/OpenTofu + multi-CI generation, tool-validated
     - Infra Composer (file-tree + code-viewer + Fix Automatically)
P4  Security & Governance Center + Agent Control Tower (Govern + Orchestrator)
     - scanners + scoring; risk heatmap; compliance overlays
     - full reasoning stream + approvals/override/rollback
P5  GitOps & Deployment Hub (Deliver) + MCP connectors
     - SCM connectors (GitHub/GitLab/Bitbucket/Azure Repos), PR flow, env promotion
     - real cloud connectors (AWS/Azure) behind tiers; gated apply
P6  Operations & Observability (Operate) — LAST
     - monitoring, drift, RCA, self-healing → remediation PRs
```

Each phase is independently demoable in **mock mode** (zero credentials), then "lit up" with
real providers via connector config — no code rewrite.

## Branch & safety

- Do the restructure on a dedicated branch off `feature/27-05-26` (e.g. `redesign/workspace`),
  not on `main`.
- The prior session's exploratory backend is preserved on `session-local-backend`; the team
  backend on `feature/27-05-26` is the base.
- Keep the legacy `docs/` and the working pre-sales flow runnable until P2 reaches parity, so
  there is always a demoable build.

## Definition of done (per phase)

- The phase's UI surface(s) render with the design system, driven by the registry.
- A run streams through the relevant golden-flow stages in **mock mode** end-to-end.
- New agents have a prompt + schema + eval; new MCP servers have a `mock` + a contract test.
- Alembic migration applies cleanly; `mock` provider path stays green in CI.
