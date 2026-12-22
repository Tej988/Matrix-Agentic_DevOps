# 08 · Data model

Generalizes today's single `sessions` table ([backend/matrix_mado/db/models.py](../../backend/matrix_mado/db/models.py))
into a small set of entities that support the golden flow, multi-cloud projects, GitOps, and
audit/replay. Postgres (SQLite for local dev); pgvector for the knowledge store.

## Entities

| Entity | Key fields | Notes |
|---|---|---|
| **tenant** | id, name, config, modules_enabled | multi-tenant root; RLS scoping |
| **user** | id, tenant_id, email, roles[] | role → mode/tier via OPA |
| **project** | id, tenant_id, name, clouds[], scm, ci_platform, repo_id | declares target providers |
| **connector** | id, tenant_id, kind(cloud/scm/ci), provider, credential_ref | credential in vault, not here |
| **template** | id, name, prompt_seed, tags | AI Workspace suggested templates |
| **run** | id, project_id, prompt, status, stage, mode, checkpoint, created_by | replaces/extends `sessions`; the orchestrator state |
| **requirements** | run_id, spec(json) | Design output |
| **architecture** | id, run_id, graph(json), version | editable; Architecture Studio |
| **artifact** | id, run_id, kind(iac/pipeline/ansible/proposal/policy), path, language, content, tokens, cost_usd | sparse, like today's `artifacts` map |
| **validation_report** | id, run_id, scope(arch/code), findings[], scores(json) | CAF/WAF/security |
| **pipeline** | id, run_id, platform, stages(json), content | Pipeline Studio |
| **scan** | id, run_id, tool, findings[], severity_counts | Checkov/tfsec/gitleaks |
| **pull_request** | id, run_id, connector_id, repo, branch, number, url, status | GitOps |
| **deployment** | id, run_id, environment, method(gitops/direct), status, applied_at | promotion + rollback |
| **drift_finding** | id, project_id, resource, expected, actual, severity | Operate |
| **agent_trace / run_event** | id, run_id, seq, type, agent, stage, tier, payload, ts | the streamed events; powers Control Tower + audit |
| **approval** | id, run_id, gate, tier, requester, approver, decision, note, ts | HITL gates |
| **audit_event** | id, tenant_id, run_id, event_type, payload, prev_hash, hash | append-only, HMAC-chained (per legacy security design) |
| **cost_record** | id, run_id/tenant_id, tokens, llm_cost_usd, cloud_cost_estimate | budgets + rollups |

## Relationships (high level)

```
tenant 1─* user
tenant 1─* project 1─* run 1─* {requirements, architecture, artifact, validation_report,
                                pipeline, scan, pull_request, deployment, run_event, approval}
project 1─* connector        project 1─1 repository(connector)
run     1─* run_event ──────→ audit_event (signed)
project 1─* drift_finding ──→ run (remediation)
```

## Reuse & change

- **Reuse:** the JSON-sparse `artifacts` pattern (one row/entry per artifact kind, storing
  `{result, usage}`); the status state-machine idea; SQLAlchemy + Alembic.
- **Change:** `session` → `run` (richer status/stage/checkpoint); split artifacts into typed
  rows where cross-queries help (validation, scan, pull_request, deployment); add
  `run_event`/`audit_event` for streaming + replay; add `project`/`connector`/`approval`.
- **Migration:** an Alembic revision evolves `sessions` → `runs` (+ new tables); the existing
  `0001_initial_sessions` stays as history. See [11-migration-and-phasing.md](11-migration-and-phasing.md).

## Knowledge store

pgvector tables (per-tenant collections) for reference architectures, past proposals, and
remediation patterns — consumed by the Architecture/Proposal/Remediation agents via RAG
(reusing today's `retrieval.py` interface).
