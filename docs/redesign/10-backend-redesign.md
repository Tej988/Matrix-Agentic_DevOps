# 10 · Backend redesign

Generalize `matrix_mado` from "one hardcoded module" into a **module-registry platform**
with an **orchestrator**, an **MCP tool layer**, and **guardrails** — while keeping the seams
that already work (`run_structured_agent`, provider routing + `mock`, the DRY agent pattern,
SQLAlchemy/Alembic).

## Proposed package layout

```
backend/matrix_mado/
├─ api.py                  # app factory; mounts routers FROM the registry (not hardcoded)
├─ settings.py             # KEEP + extend (providers, vault, streaming)
├─ runtime/                # NEW: module runtime
│  ├─ registry.py          #   discovers + validates module manifests
│  ├─ manifest.py          #   manifest schema (id, modes, agents, tools, events, ui)
│  └─ lifecycle.py         #   Suggest→Approve→Apply enforcement
├─ orchestrator/           # NEW: LangGraph golden-flow graph
│  ├─ graph.py             #   RunState + nodes + edges
│  ├─ gates.py             #   HITL gate nodes
│  └─ events.py            #   run-event emitter (SSE/WS) + checkpointing
├─ core/                   # KEEP
│  ├─ agent_runner.py      #   run_structured_agent (reused verbatim)
│  └─ schemas.py
├─ llm/                    # KEEP (client.py provider routing + mock, cost.py)
├─ mcp/                    # NEW: MCP tool layer
│  ├─ base.py              #   connector contract + tier metadata
│  ├─ registry.py          #   resolve servers for a project
│  ├─ cloud/{aws,azure}.py
│  ├─ scm/{github,gitlab,bitbucket,azure_repos}.py
│  ├─ ci/{actions,gitlab,azdo,jenkins}.py
│  ├─ iac/terraform.py     #   tofu-compatible
│  ├─ automation/ansible.py
│  ├─ scanners.py          #   checkov/tfsec/gitleaks/opa/conftest
│  └─ mock.py              #   schema-valid stub results for all of the above
├─ guardrails/             # NEW
│  ├─ tiers.py             #   T0–T4 classification (declared per tool)
│  ├─ policy.py            #   OPA eval seam
│  ├─ approvals.py         #   gate engine
│  └─ killswitch.py
├─ services/               # NEW platform services
│  ├─ vault.py             #   connector credential store
│  ├─ audit.py             #   append-only signed ledger
│  ├─ events.py            #   run-event bus → stream
│  └─ cost.py              #   KEEP/extend
├─ modules/                # one package per capability-module
│  ├─ design/   {agents/, prompts/, schemas.py, manifest.yaml}
│  ├─ generate/ {agents/, prompts/, schemas.py, manifest.yaml}
│  ├─ govern/   {agents/, prompts/, schemas.py, rule-packs/, manifest.yaml}
│  ├─ deliver/  {agents/, prompts/, schemas.py, manifest.yaml}
│  └─ operate/  {agents/, prompts/, schemas.py, manifest.yaml}
├─ routers/                # thin HTTP per module + a streaming router
│  ├─ runs.py              #   POST /api/runs (start), GET stream, approvals
│  └─ <module>.py
├─ db/                     # KEEP + extend (runs, projects, connectors, events, …)
└─ alembic/                # KEEP + new revision (sessions → runs)
```

The existing `modules/pre_sales/*` migrates into `modules/design` + `modules/generate` +
`modules/govern` (see [11-migration-and-phasing.md](11-migration-and-phasing.md)).

## What's reused (unchanged seams)

- **`core.run_structured_agent`** — every agent still loads prompt + schema + model alias and
  gets a validated Pydantic object + usage. New agents = prompt + schema + 15-line wrapper.
- **`llm/client.py`** provider routing incl. **`mock`**; per-agent model aliases in
  `settings.py`.
- **DRY agent pattern**, prompt-as-`.md`, self-repair loop.
- **SQLAlchemy + Alembic**; the JSON-sparse artifacts approach.
- **Multi-cloud stencil YAMLs** for the Architecture agent.

## What's new

1. **Module runtime + manifest** — `api.py` mounts routers/agents/events from the registry
   instead of `app.include_router(pre_sales.router)` hardcoded.
2. **Orchestrator** — LangGraph graph + HITL gates + checkpointing + the event emitter
   (today's agents are independent request/response).
3. **MCP tool layer** — the only way agents touch clouds/SCM/CI/IaC/scanners; each server has
   a `mock` mode.
4. **Guardrails** — tier classification per tool, OPA policy eval, approval engine, kill
   switch, audit signing.
5. **Platform services** — credential vault, audit ledger, event bus/stream, cost rollups.
6. **Streaming endpoints** — `POST /api/runs` starts a run; `GET /api/runs/{id}/events`
   streams (SSE) the contract in [05-agents-and-mcp.md](05-agents-and-mcp.md).

## Provider/credential flow

- Connectors + vaulted credentials are configured in the Control Plane; the MCP registry
  resolves the right servers per project; credentials are injected server-side at call time
  (never in prompts or run state).

## Local dev (zero credentials) — preserved

`MADO_LLM_PROVIDER=mock` + MCP `mock` mode → a full run streams believable reasoning and
produces stub artifacts with no cloud/LLM/SCM credentials, exactly like the current backend's
mock path. Real providers are an env/connector change, not a code change.
