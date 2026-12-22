# Backend module ownership map

The portal has two journeys — **Build** (greenfield) and **Operate**
(brownfield IT4IT / SRE). Modules in this directory are tagged with
their owning journey via the namespace shims in `build/`, `operate/`,
and `shared/`. **Matrix AI** owns the bridge across both.

Today the shims are **re-exports** — files still live at their
historical paths (`matrix_mado.modules.<name>`) and the namespace
packages just re-export them. A future commit physically moves the
files under their owners and breaks the old paths; for now this
keeps every import in the codebase working.

## Ownership

### `build/` — Greenfield platform engineering

| Module | Purpose |
|---|---|
| `agents/` | Network · IaC · CI/CD · Policy · Branching · Triage · Intent · Proposal · Assessment LLM agents |
| `code_quality/` | Quality gates (CAF / WAF / CIS / OPA) for IaC + pipelines |
| `iac_assistant/` | IaC chat assistant — review + propose edits on staged bundles |
| `modernization/` | Discovery → dependency map → roadmap → landing zone |
| `gitops/` | Push generated code to GitHub / GitLab / Bitbucket / Azure DevOps |

### `operate/` — Brownfield IT4IT / SRE

| Module | Purpose |
|---|---|
| `cloud_connect/` | Live cloud inventory scan (Azure / AWS / GCP) — read-only |
| `l1_ops/` | L1 Operations console — tickets, runbooks, workflow runs, approvals, shifts |
| `sre/` | SRE Triad — Triage + RCA + Mitigation agents |

### `shared/` — Both journeys

| Module | Purpose |
|---|---|
| `orgs/` | Org + Workspace store (incl. workspace.mode) |
| `projects/` | Top-level project store |
| `knowledge/` | RAG retrieval over repos + wikis + tickets |
| `orchestration/` | Workflow orchestrator + SSE streaming |
| `platform/` | Cross-module data accessors (operations snapshot, etc.) |

### `platform_engineer/` — Matrix AI (top-level, owns both)

The Matrix AI agent itself. Loads either `prompts/platform_engineer.md`
(Build persona) or `prompts/sre_responder.md` (Operate persona) based
on `WorkspaceContext.workspace_mode`. Tool registry is mode-tagged via
`tool_modes()` so the per-turn prompt prioritises mode-relevant tools
while still surfacing the full set for cross-mode actions.

## When to use the new shim paths vs the old ones

- **Documentation, planning specs, `tool_registry.wraps` strings** —
  use the new shim paths (`modules.build.agents.iac`, etc.). Signals
  ownership without breaking the codebase.
- **Existing imports inside the backend** — keep using the historical
  paths (`modules.agents.iac`) until the physical-move commit. No
  rush; the historical paths are stable.
- **New code being written today** — feel free to use either. Once
  the physical move lands, the old paths become deprecated aliases.

## Future: physical move

The dedicated commit will:

1. `git mv` each canonical module into its new namespace.
2. Update every import across `routers/`, `modules/`, and `tests/`
   (~45 files) with a structured Python script.
3. Update `tool_registry.wraps` strings if any drifted.
4. Confirm `pytest -m "not live"` is 188 passed under mock provider.
5. Land in one commit so the history is bisectable.

Until then: this ownership map is the documentation-level source of
truth; the namespace shims provide the import path for new code.
