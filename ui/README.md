# Matrix Agentic DevOps — UI Prototype

React 19 + Vite 6 + Tailwind v4 + react-router-dom v7. Mirrors `Matrix-code-quality-tool` UI patterns so we can graduate to a unified admin portal.

## Run (local dev)

```bash
bun install         # or: npm install
bun dev             # or: npm run dev
# open http://localhost:5173
```

A **quick tour** auto-launches on first visit (localStorage flag `matrix-mado-tour-seen`). Hit the `?` button in the top-right to relaunch it any time.

## Deploy to a VM

See **[`../_workspace/docs/11-deployment.md`](../_workspace/docs/11-deployment.md)** for three paths (bare nginx · Docker · Docker + Caddy auto-TLS). The repo ships a multi-stage [`Dockerfile`](./Dockerfile), a SPA-aware [`nginx.conf`](./nginx.conf), and a `.dockerignore` so `docker build -t matrix-mado . && docker run -p 80:80 matrix-mado` is a 2-line deploy.

### WSL on Windows users

Vite's dep-optimizer cache lives at `os.tmpdir()` (configured in `vite.config.ts`) instead of `node_modules/.vite/` — this avoids `EACCES: permission denied, rename '...deps_temp...'` races between `/mnt/c/` and Windows. File watching uses polling for the same reason. **No further action needed.**

If you still hit cache issues after a long-running session, kill the dev server and:
```bash
rm -rf "$(node -e 'console.log(require(\"os\").tmpdir())')/vite-cache-mado"
```

## What's wired

This prototype runs **standalone** with mock data in `lib/mock-data.ts`. There is no backend. To wire to FastAPI later, replace mock-data exports with `fetch('/api/...')` calls (the Vite dev server already proxies `/api` to `localhost:8000`).

## Pages

```
/dashboard                                       → org-wide KPIs, module health, live activity
/modules                                         → module catalog cards
/modules/pre-sales                               → module home + recent sessions
/modules/pre-sales/new                           → intake (free text + file upload)
/modules/pre-sales/sessions/:id/confirm          → confirm extracted spec (token-saving step)
/modules/pre-sales/sessions/:id/generation       → live agent fan-out
/modules/pre-sales/sessions/:id/output           → artifact bundle preview (drawio + DOCX + IaC + CI/CD + ...)
/modules/pr-validation                           → PR list + AI comment preview
/modules/cicd-generator                          → workload picker + config + stage pattern
/modules/deployment-rca                          → RCA report viewer
/modules/code-quality                            → wraps existing Matrix engine
/modules/finops                                  → cost trend + breakdown + RI calculator + sources/pipeline
/platform-watch                                  → live ADF / Databricks / AKS / App Service / VMs · AI vs human resolver
/admin                                           → tenants · users · modules matrix · integrations · compliance · kill switches
/approvals                                       → inbox + diff preview + approve/deny
/audit                                           → searchable ledger + chain integrity
/settings                                        → profile / tenant / models / integrations / RBAC / kill switch
```

## Key components

**Layout & shell**
- `components/layout/sidebar.tsx` — primary nav (modules + platform sections)
- `components/layout/topbar.tsx` — search + theme toggle + notifications + agent-health pulse

**Primitives**
- `components/ui/card.tsx`, `button.tsx`, `badge.tsx`, `input.tsx`, `progress.tsx`, `section.tsx` — base primitives
- `components/ui/tabs.tsx` — `<Tabs>` (underline) + `<PillTabs>` (segmented)
- `components/ui/info.tsx` — `<InfoTooltip>`: hover-peek + click-pin popover. See **Tooltip catalog** below

**Visual / data**
- `components/ui/number-ticker.tsx` — animated number that tweens from 0 → value (rAF, no deps)
- `components/ui/code-viewer.tsx` — read-only code block with line numbers, copy button, line highlights
- `components/ui/diff-viewer.tsx` — unified-diff view with inline AI comments anchored per line
- `components/ui/file-tree.tsx` — collapsible file/folder explorer
- `components/ui/agent-topology.tsx` — animated radial graph: orchestrator hub + specialist agents, pulsing connections
- `components/ui/platform-topology.tsx` — hex/orbital map of all modules with health rings (dashboard hero)
- `components/ui/stage-flow.tsx` — horizontal pipeline visualization with stage cards + approval gates
- `components/ui/timeline.tsx` — vertical replay timeline with kind-coded dots
- `components/ui/agent-trace.tsx` — **the flagship**: vertical AI reasoning steps with click-to-expand reasoning, tool calls per step, model/tokens/cost meta. Used on every module's "AI Process" tab.
- `components/ui/decision-tree.tsx` — visual gate-by-gate auto-fix flow with the run's actual path highlighted
- `components/ui/integration-flow.tsx` — 3-column data-flow diagram (sources → pipeline → outputs) for FinOps + others
- `components/ui/live-resource.tsx` — live infrastructure card (status + AI/human resolver badge) for Platform Watch
- `components/ui/toast.tsx` — `<ToastProvider>` + `useToast()`; bottom-right notifications with action button
- `components/charts/sparkline.tsx` — flat line sparkline
- `components/charts/area-spark.tsx` — gradient-filled area, used on KPI tiles

## Tooltip catalog

Plain-language explanations of platform concepts live in [`lib/tooltips.ts`](./lib/tooltips.ts) — one source of truth for module descriptions, modes (Suggest/Approve/Apply), blast tiers (T0–T4), stages (draft/beta/ga/trusted), token-optimization, prompt caching, audit chain, and per-agent steps. Pages import from `TOOLTIPS` and render via `<InfoTooltip>`.

To add a new tooltip:
1. Add an entry in `lib/tooltips.ts` (`title` + `body`)
2. In any page: `<InfoTooltip title={TOOLTIPS.your_key.title}>{TOOLTIPS.your_key.body}</InfoTooltip>`
3. Default placement: `side="top"`. Use `side="bottom"` near top edges, `side="right"` in dense rows.

## Theme

Tokens live in `index.css`. Same palette as Matrix-code-quality-tool (neutral foreground, status pills for pass/fail/warn/info/purple) + new tokens for module **mode** (suggest/approve/apply) and blast **tier** (T0–T4).

Dark mode: toggle via Topbar; respects `.dark` class on `<html>`.

## Demo path for leadership pitch (the AI-first version)

The recurring complaint about agentic platforms is "where's the AI?" — every module page now opens on its **AI Process** tab, showing the real reasoning steps the agent took. Click any step to expand input → reasoning → tool calls → output.

1. **Dashboard** — animated platform topology hero + module health
2. **Pre-sales · New** → confirm → generation (animated agent topology) → output → click `architecture.drawio` to download (real Blob; opens in drawio); same for `.pptx`
3. **PR Validation** — opens on **AI Process** tab. Click "Auto-fix flow" sub-tab to see the decision tree with the path the agent took marked
4. **CI/CD Generator** — config → generate → opens on **AI Process** showing template selection, parameter mapping, self-correction loop, eval gate. Then "How to advance" tab
5. **Deployment RCA** — opens on **AI Process** showing parallel evidence gathering + hypothesis math. "Decision flow" tab shows why this run only recommended (mode=suggest)
6. **Platform Watch** — live ADF / Databricks / AKS / App Service / VMs. Click an issue → drawer slides in with the AI's resolver trace **or** human runbook steps depending on the resource
7. **FinOps** — Overview → Breakdown → RI Calculator (drag the slider) → **Sources & Pipeline** tab to see the integration flow
8. **Audit** — hit Play on the replay panel
9. **Admin Portal** — tenants matrix, modules-per-tenant matrix, integrations health, compliance posture, kill switches

Total walkthrough: 11–14 minutes.

## Wiring to backend (later)

In `lib/api.ts` (to be added), implement:
```ts
export const api = {
  modules: () => fetch('/api/modules').then(r => r.json()),
  presales: {
    create: (intake) => fetch('/api/modules/pre-sales/sessions', { method: 'POST', body: JSON.stringify(intake) }),
    confirm: (id, spec) => fetch(`/api/modules/pre-sales/sessions/${id}/confirm`, { method: 'POST', body: JSON.stringify(spec) }),
    artifacts: (id) => fetch(`/api/modules/pre-sales/sessions/${id}/artifacts`).then(r => r.json()),
  },
  // ...
};
```

Replace direct mock-data imports in pages with hooks that call `api.*`. Pages stay unchanged otherwise.
