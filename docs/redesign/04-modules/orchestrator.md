# Module · Conversational Orchestrator

**Owns:** the golden-flow state machine, HITL gates, and the live event stream.
**Serves UI:** AI Workspace (prompt + reasoning), Agent Control Tower.

This is the spine that turns a single prompt into a coordinated, streamed, explainable run
across Design → Generate → Govern → Deliver (→ Operate). It is **new** (today's agents run
independently, request/response).

## Responsibilities

- Compile the golden flow into a **LangGraph** typed state graph (`RunState` in
  [03-architecture.md](../03-architecture.md)).
- Drive nodes in order, fanning out the Generate stage, looping Govern→Design on findings.
- Insert **HITL gates** as graph nodes (architecture sign-off, deploy approval) that block
  until a `gate.resolved` event arrives.
- **Checkpoint** state after each transition (resume after crash; replay for audit).
- Emit the **event stream** (see the contract in [05-agents-and-mcp.md](../05-agents-and-mcp.md))
  consumed by the AI Workspace right panel and Control Tower.

## Modes

The orchestrator honors each module's **mode** (Suggest/Approve/Apply) and the tenant's
config:
- **Suggest:** agents produce artifacts + recommendations; nothing is written.
- **Approve:** write/deploy actions are drafted and routed to the approval gate.
- **Apply:** actions execute within their tier; T3/T4 still require approval.

## Conversation, not forms

- The prompt is the entry; follow-up messages steer the run ("use OpenTofu", "add a DR
  region", "target GitLab"). Steering messages are queued and processed in order.
- The orchestrator maintains run **memory** so later turns refine earlier artifacts rather
  than restarting.

## Reuse

- Agent calls go through `core.run_structured_agent` (unchanged).
- Persistence generalizes the existing `sessions` table into `runs` + checkpoints
  ([08-data-model.md](../08-data-model.md)).
- The LLM `mock` provider lets a full run stream believable reasoning offline.
