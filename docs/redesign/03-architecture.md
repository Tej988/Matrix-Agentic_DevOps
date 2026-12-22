# 03 · Platform architecture

The UI (Layer 1) sits on top of a layered engine. Each layer has one job and a clean seam
to the next; most layers already exist in `matrix_mado` in an early form and are
generalized here.

## Layer diagram

```
┌──────────────────────────────────────────────────────────────────────────────┐
│  MISSION CONTROL UI (React + existing design system)          ← Layer 1        │
│  8 modules · conversational · explainable                                       │
└───────────────┬────────────────────────────────────────────────────────────────┘
                │  REST (CRUD) + streaming SSE/WS (live agent reasoning)
┌───────────────▼────────────────────────────────────────────────────────────────┐
│  API GATEWAY (FastAPI)                                                           │
│  auth · tenant resolution · RBAC · rate-limit · audit emit · request envelope    │
└───────────────┬────────────────────────────────────────────────────────────────┘
                │
┌───────────────▼────────────────────────────────────────────────────────────────┐
│  MODULE RUNTIME                                                                  │
│  module registry · manifest validation · lifecycle (Suggest→Approve→Apply)       │
│  mounts each module's routes + UI panels + agents + events from its manifest      │
└───────────────┬────────────────────────────────────────────────────────────────┘
                │
┌───────────────▼────────────────────────────────────────────────────────────────┐
│  CONVERSATIONAL ORCHESTRATOR (LangGraph)                                         │
│  typed state graph for the golden flow · HITL gates · checkpointed · streams events│
└───────────────┬────────────────────────────────────────────────────────────────┘
                │
┌───────────────▼────────────────────────────────────────────────────────────────┐
│  AGENT POOL                                                                      │
│  Architecture · Validation · Terraform · Pipeline · Security · Cost · GitOps · Remediation │
│  (all via core.run_structured_agent — reused)                                    │
└───────────────┬────────────────────────────────────────────────────────────────┘
                │  every external action is a tool call
┌───────────────▼────────────────────────────────────────────────────────────────┐
│  MCP TOOL LAYER                                                                  │
│  cloud(AWS/Azure) · SCM(GitHub/GitLab/Bitbucket/Azure Repos) · CI(Actions/GitLab/ │
│  ADO/Jenkins) · terraform/tofu · ansible · scanners(Checkov/tfsec/OPA/Conftest)   │
└───────────────┬────────────────────────────────────────────────────────────────┘
                │
┌───────────────▼────────────────────────────────────────────────────────────────┐
│  GUARDRAILS (always in-path, fail-closed)                                        │
│  policy-as-code (OPA) · T0–T4 tier classifier · approval engine · kill switch     │
│  audit signer · prompt-injection sanitiser · output filter                        │
└───────────────┬────────────────────────────────────────────────────────────────┘
                │
┌───────────────▼────────────────────────────────────────────────────────────────┐
│  PLATFORM SERVICES (shared by all modules)                                       │
│  LLM gateway (provider routing + mock) · knowledge/RAG (pgvector) · connector &   │
│  credential vault · cost tracker · eval harness · notification hub                │
└───────────────┬────────────────────────────────────────────────────────────────┘
                │
┌───────────────▼────────────────────────────────────────────────────────────────┐
│  STORAGE  ·  Postgres (+pgvector) · object store (artifacts/bundles) · Redis      │
└──────────────────────────────────────────────────────────────────────────────────┘
```

## Layer responsibilities

| Layer | Responsibility | Today vs. new |
|---|---|---|
| **UI** | The 8 Mission-Control surfaces; conversational; explainable | Design system reused; IA + data layer new |
| **API Gateway** | Auth, tenant, RBAC, rate-limit, audit emit; REST + streaming endpoints | FastAPI app exists ([api.py](../../backend/matrix_mado/api.py)); add auth/tenant/streaming |
| **Module Runtime** | Registry + manifest → mounts routes/agents/events/UI panels; enforces lifecycle/mode | **New** — today routers are hardcoded in `api.py` |
| **Orchestrator** | LangGraph state graph for the golden flow; HITL gates; checkpoint; stream events | **New** — today agents are independent request/response |
| **Agent Pool** | Specialist agents producing structured outputs | Reuse `run_structured_agent`; add new agents |
| **MCP Tool Layer** | The only way agents touch the world (clouds, git, IaC, scanners) | **New** — today only LLM calls; no external tools |
| **Guardrails** | Policy-as-code, tier gating, approvals, kill switch, audit, sanitisation | Mostly **new** (tier/OPA in docs only) |
| **Platform Services** | LLM gateway, RAG, credential vault, cost, eval, notifications | LLM gateway + cost + RAG exist; vault/eval/notify new |
| **Storage** | Postgres(+pgvector), object store, Redis | SQLite/Postgres + sessions exist; generalize schema |

## Two request shapes

1. **CRUD / command (REST):** create a project, open a run, fetch artifacts, approve a gate,
   trigger a deploy. Maps to today's router pattern + `_helpers.call_agent` envelope.
2. **Live run (streaming):** a prompt starts an orchestrator run; the UI subscribes to an
   event stream and renders reasoning/artifacts as they arrive. This is the **new core
   capability** — see the event contract in [05-agents-and-mcp.md](05-agents-and-mcp.md).

## The orchestrator graph (golden flow as a state machine)

```python
class RunState(TypedDict):
    run_id: str
    tenant_id: str
    project_id: str
    prompt: str
    requirements: Requirements | None       # Design
    architecture: Architecture | None        # Design
    validation: ValidationReport | None       # Govern (CAF/WAF) — gates Design
    iac: IaCBundle | None                      # Generate
    pipelines: PipelineBundle | None           # Generate
    automation: AnsibleBundle | None           # Generate
    scan: SecurityReport | None                # Govern
    pr: PullRequestRef | None                  # Deliver
    deployment: DeploymentRef | None           # Deliver
    approvals: list[ApprovalRef]               # HITL gates
    events: list[RunEvent]                     # streamed to UI
    errors: list[ErrorEntry]

g = StateGraph(RunState)
g.add_node("requirements",  run_intent_agent)
g.add_node("architecture",  run_architecture_agent)
g.add_node("validate_arch", run_validation_agent)      # CAF/WAF — may loop back
g.add_node("await_arch_ok", human_or_auto_gate)        # HITL (mode-dependent)
g.add_node("generate",      fanout_generators)          # terraform · pipelines · ansible
g.add_node("security_scan", run_security_agent)
g.add_node("git_push",      run_gitops_agent)           # open PR (T2/T3)
g.add_node("await_approve", approval_gate)              # HITL (T3/T4)
g.add_node("deploy",        run_deploy)                 # gated apply (T4)
# edges wire the golden flow; validation failures route back to architecture/generate
```

Properties (mirroring the legacy doc's intent): **checkpointed** (resume/replay for audit),
**HITL is a node** (not a sidecar), **errors are first-class** (route to handlers, not raise).

## Where the design decisions live

- **GitOps-first:** `git_push` opens a PR; `deploy` is a separate, T4-gated node — most
  "deployments" complete via CI on the target SCM, not a direct apply.
- **MCP boundary:** every node that touches the world calls MCP tools; swapping AWS↔Azure or
  GitHub↔GitLab is a tool/connector change, never an agent change.
- **Mode per module/tenant:** Suggest (comment only) → Approve (drafts, human clicks) → Apply
  (executes within tier) — enforced by the Module Runtime + Guardrails.
