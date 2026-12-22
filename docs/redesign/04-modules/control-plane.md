# Module · Control Plane (Admin)

**Owns:** tenants, cloud accounts & connectors/credentials, repositories, RBAC, audit, cost,
kill switch.
**Serves UI:** Admin / Settings (within the shell) and the AI Workspace sidebar
(Cloud Accounts, Repositories, Agent Marketplace).

## Responsibilities

| Area | What it manages |
|---|---|
| Tenants & users | tenant config, user→tenant resolution, role assignment |
| **Connectors & credentials** | cloud accounts (AWS/Azure), SCM/CI connections; secrets in the **credential vault**, never in prompts/state |
| Repositories | linked repos per project (for GitOps) |
| RBAC | role → allowed module → allowed mode → allowed tier (OPA-enforced) |
| Audit | append-only, signed run/event ledger; powers Control Tower replay |
| Cost | per-run / per-tenant token + cloud cost rollups; budgets + alerts |
| Kill switch | global / per-module / per-tenant halt |
| Agent Marketplace | catalog of available agents/modules a tenant can enable |

## Credential vault (key design)

- Cloud and SCM/CI credentials live in a vault; **MCP servers fetch them at call time** and
  inject them after the request leaves the agent boundary — the agent/sandbox never sees the
  secret (mirrors the GitOps token-proxy pattern).
- Adding a cloud account or repo = creating a connector + vaulted credential; the matching
  MCP server picks it up.

## RBAC & tiers

Reuses the legacy role matrix: `viewer` (T0) → `member` (suggest, T0–T1) → `approver`
(approve T2–T3) → `tenant_admin` (apply T0–T2, T3 w/ chain) → `platform_admin` (all).
Enforced by OPA in the Guardrail layer; the Control Plane is where roles are assigned.

## UI surfaces

- **Settings/Admin pages** reuse the existing `admin`/`settings` page scaffolding (mock today)
  and the design-system primitives.
- **AI Workspace sidebar** items (Cloud Accounts, Repositories, Agent Marketplace) read from
  the Control Plane.

## Reuse

Generalizes the current `sessions` persistence and `settings.py` configuration; adds the
connector/credential vault, RBAC, and audit ledger as platform services.
