# 05 · Agents, MCP tools, and the live reasoning stream

## Agent roster

Every agent is a thin wrapper over the reused `core.run_structured_agent` seam
([backend/matrix_mado/core/agent_runner.py](../../backend/matrix_mado/core/agent_runner.py)):
load a prompt, pick a model alias, declare an output schema, get a validated Pydantic object
+ usage back. New agents = new prompt + schema + 15-line wrapper.

| Agent | Stage | Input → Output | Model alias | MCP tools used | Reuses |
|---|---|---|---|---|---|
| **Requirements/Intent** | Design | prompt → `Requirements` (multi-cloud spec) | heavy | none (pure reasoning) | `pre_sales/agents/intent.py` |
| **Architecture** | Design | `Requirements` → `Architecture` (vnets/subnets/services/conns, per cloud) | heavy | cloud (read: regions, SKUs), knowledge/RAG | `pre_sales/agents/network.py` |
| **Validation** | Govern | `Architecture` → `ValidationReport` (CAF/WAF findings + scores) | heavy | scanners, policy engine | network validator + new CAF packs |
| **Terraform/OpenTofu** | Generate | `Architecture` → `IaCBundle` (HCL modules) | heavy | terraform/tofu (fmt/validate/plan) | `pre_sales/agents/iac.py` |
| **Pipeline** | Generate | `Architecture`+target → `PipelineBundle` (per CI platform) | heavy | CI connector (lint/validate) | `pre_sales/agents/cicd.py` |
| **Ansible** | Generate | `Architecture` → `AnsibleBundle` (roles/playbooks) | heavy | ansible (lint) | **new** |
| **Security** | Govern | bundle → `SecurityReport` (posture, secrets, compliance) | heavy | scanners (Checkov/tfsec/gitleaks) | `pre_sales/agents/policy.py` |
| **Cost** | Design/Govern | `Architecture` → `CostEstimate` (per resource, monthly) | light | cloud pricing | **new** |
| **GitOps** | Deliver | bundle → `PullRequestRef` (branch, files, PR) | light | SCM connector (repo/branch/PR) | **new** |
| **Remediation** | Operate | `DriftFinding`/incident → remediation PR | heavy | cloud (read), SCM | **new** |
| **Branching** | Deliver | `Requirements` → `BranchingStrategy` | light | none | `pre_sales/agents/branching.py` |

Model aliases (`mado-llm-heavy`/`-light`) and per-agent env binding are reused from
[settings.py](../../backend/matrix_mado/settings.py) — swapping a model is an env change.

## MCP tool layer

All external effects go through **MCP servers** — the single tool/security boundary. An
agent never imports a cloud SDK or shells out directly; it calls a typed MCP tool, and the
**Guardrail layer** classifies that tool's blast tier and gates accordingly.

| MCP server | Tools (examples) | Tier range |
|---|---|---|
| **cloud-aws** | `ec2.describe`, `eks.describe`, `pricing.get`, `s3.head` (read); `cfn.deploy` (write) | T0 read · T4 write |
| **cloud-azure** | `aks.get`, `vnet.get`, `sku.list`, `retail-prices.get`; `deployment.create` | T0 · T4 |
| **scm-github / scm-gitlab / scm-bitbucket / scm-azure-repos** | `repo.read`, `branch.create`, `pr.create`, `pr.comment` (suggest); `pr.merge` | T0/T1/T2 · T3 merge |
| **ci-actions / ci-gitlab / ci-azdo / ci-jenkins** | `workflow.validate`, `pipeline.trigger`, `run.status` | T1/T2 |
| **iac-terraform** (tofu-compatible) | `fmt`, `validate`, `plan` (read/dry); `apply` | T0/T2 · **T4** apply |
| **automation-ansible** | `lint`, `syntax-check`; `playbook.run` | T0 · T4 run |
| **scanners** | `checkov.scan`, `tfsec.scan`, `gitleaks.scan`, `opa.eval`, `conftest.test` | T0 read |

**Adding a provider** (new cloud, SCM, or CI) = implementing/registering one MCP server
that satisfies the connector contract in [06-multicloud-and-connectors.md](06-multicloud-and-connectors.md).
No agent code changes.

**Mock MCP** — each server ships a `mock` mode returning schema-valid stub results
(mirroring the LLM `mock` provider), so the whole workspace runs offline for demos/CI.

## The live reasoning-stream contract (the "magic")

A run emits an ordered event stream consumed by the **AI Workspace right panel** and the
**Agent Control Tower**. Transport: SSE (default) or WebSocket. One event shape:

```jsonc
{
  "run_id": "run_01H…",
  "seq": 42,                        // monotonic, for reconnect/dedupe
  "ts": "2026-05-27T…Z",
  "type": "agent.step",             // see types below
  "agent": "security",              // which agent (for the panel)
  "stage": "validate_arch",         // golden-flow stage (for the run context bar)
  "tier": "T1",                     // blast tier, if a tool call
  "payload": { … },                 // type-specific
  "requires_action": false          // true → HITL gate is waiting
}
```

**Event types:**

| `type` | Meaning | Renders in |
|---|---|---|
| `run.started` / `run.finished` | run lifecycle + final status | Run Context bar |
| `agent.activated` / `agent.idle` | an agent woke/finished | right panel "Active Agents" |
| `agent.reasoning` | a chunk of reasoning text (streamed) | reasoning stream + `agent-trace` |
| `agent.step` | a discrete decision/action ("added WAF") | `agent-trace`, `timeline` |
| `tool.call` / `tool.result` | an MCP tool invocation + result | Control Tower, audit |
| `artifact.produced` | architecture/iac/pipeline/scan ready | deep-links the relevant surface |
| `validation.finding` | a CAF/WAF/security finding | Arch Studio + Security Center |
| `gate.pending` | HITL approval needed (tier-gated) | Control Tower controls |
| `gate.resolved` | approved/rejected/overridden | Control Tower, audit |
| `cost.updated` | running cost estimate | Arch Studio right panel, `number-ticker` |
| `error` | a handled failure | Control Tower, toast |

**Client rules** (reuse the patterns the team already knows): subscribe before sending the
prompt (stream-first); on reconnect, fetch event history by `seq` and dedupe; break on
`run.finished` or a terminal `gate.resolved`. Every event is also written to the **audit
ledger**, so the Control Tower can replay a completed run exactly.

## Why this matters

- **Trust:** enterprises see each agent's reasoning, each tool call, each tier, and can
  approve/override/rollback — the difference between "autonomous" and "uncontrollable."
- **Composability:** because agents only act through MCP tools and emit typed events, new
  agents/providers slot in without touching the UI contract.
