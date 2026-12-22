# Module · Design

**Owns:** (1) natural-language requirements, (2) enterprise architecture generation,
(3) CAF / Well-Architected validation.
**Serves UI:** AI Workspace, Architecture Studio.

## Agents

| Agent | Input → Output | Notes |
|---|---|---|
| Requirements/Intent | prompt → `Requirements` | multi-cloud spec: clouds, regions, workloads, compliance regimes, DR, scale, budget |
| Architecture | `Requirements` → `Architecture` | per-cloud vnets/subnets/services/connections; chooses patterns (hub-spoke, landing zone, multi-region DR) |
| Validation | `Architecture` → `ValidationReport` | CAF/WAF findings + scores; **runs live** as the user edits in Architecture Studio |

Reuses `pre_sales` intent + network agents and the multi-cloud stencil catalogs.

## Flow

```
prompt → Requirements → Architecture → Validation ⇄ (loop on findings) → design.architecture.ready
```

- Architecture generation is **multi-cloud** (AWS + Azure, hybrid) — the stencil catalog
  (`azure_stencils.yaml`, `aws_stencils.yaml`, `gcp_stencils.yaml`) already supports this.
- Validation emits `validation.finding` events that render inline in Architecture Studio's
  right panel (compliance %, risks, DR readiness) and the canvas.

## UI surfaces

- **AI Workspace:** the prompt + suggested templates (Kubernetes Platform, AI Workload,
  Banking Landing Zone, Multi-cloud App) seed `Requirements`.
- **Architecture Studio:** the `arch-editor` canvas renders/edits `Architecture`; the
  Validation agent provides **live CAF validation**.

## Outputs & events

- Artifact: `Architecture` (JSON, editable). Emits `design.architecture.ready`,
  `design.validation.failed`.
- Tier: T0 (read-only cloud metadata + RAG). No writes.

## MCP tools

`cloud-aws.read`, `cloud-azure.read` (regions/SKUs), `scanners.opa`/`conftest` (CAF rule
packs), `knowledge.rag` (reference architectures).
