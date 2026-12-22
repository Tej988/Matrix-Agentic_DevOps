# 09 · Frontend redesign

Keep the design system; change the **information architecture**, add a **module registry**,
and replace the inline-`fetch` + `sessionStorage` shuttle with a **central API client +
streaming hooks**.

## Information architecture

- **Shell:** `sidebar` + `topbar` + a **Run Context bar** (active run + golden-flow position).
- **8 surfaces** = the Mission-Control modules ([01-mission-control-ui.md](01-mission-control-ui.md)),
  each a feature folder.
- **AI Workspace is home** (`/`); other surfaces are reachable from the sidebar and from
  deep-links emitted during a run.

## Proposed folder layout

```
ui/
├─ components/            # DESIGN SYSTEM — unchanged (ui/ layout/ charts/ arch-editor/)
├─ lib/
│  ├─ api/                # NEW: typed client (REST) + stream client (SSE/WS)
│  │   ├─ client.ts       #   fetch wrapper, error envelope, base from import.meta.env
│  │   ├─ stream.ts       #   run-event subscription (seq-based reconnect/dedupe)
│  │   └─ endpoints.ts    #   typed endpoint map per module
│  ├─ registry.ts         # NEW: module registry (drives sidebar + routes)
│  ├─ run-context.tsx     # NEW: active-run context provider
│  ├─ utils.ts            # KEEP
│  └─ tooltips.ts         # KEEP
├─ features/              # NEW: one folder per Mission-Control module
│  ├─ ai-workspace/       #   pages + hooks + types (uses design system)
│  ├─ architecture-studio/#   wraps components/arch-editor
│  ├─ infra-composer/
│  ├─ pipeline-studio/
│  ├─ security-governance/
│  ├─ agent-control-tower/
│  ├─ gitops-hub/
│  └─ operations/         #   later phase
├─ routes/                # layout shell (KEEP, generalized)
└─ main.tsx               # routes generated from registry
```

(`pages/*` mock screens migrate into `features/*`; `lib/*-data.ts` fixtures become typed
mock responses behind the API client until the backend lands.)

## Module registry (config-driven sidebar/routes)

```ts
export const MODULES: ModuleDef[] = [
  { id: "ai-workspace", label: "AI Workspace", icon: Sparkles, route: "/", element: AIWorkspace, stage: "ga" },
  { id: "architecture-studio", label: "Architecture Studio", icon: Network, route: "/architecture", element: ArchitectureStudio, stage: "beta" },
  // … 6 more; sidebar + <Routes> both render from this list
];
```

Mirrors the backend module manifest — one source of truth for "what modules exist, their
label/icon/route/lifecycle stage." Adding a module = one registry entry + a feature folder.

## Data layer

- **REST client** (`lib/api/client.ts`): typed GET/POST, error envelope → `useToast`, base
  from `import.meta.env.VITE_API_BASE ?? "/api"` (Vite proxy already configured).
- **Stream client** (`lib/api/stream.ts`): subscribes to a run's event stream; **stream-first**
  (open before sending the prompt), **`seq`-based reconnect + dedupe**, terminal on
  `run.finished`. Powers the AI Workspace reasoning panel + Agent Control Tower.
- **Per-feature hooks** (`useRun`, `useArchitecture`, `useArtifacts`, `useValidation`, …) wrap
  the clients; pages never call `fetch` directly.
- **Replace the `sessionStorage` shuttle:** run state lives server-side (the `run` entity);
  surfaces read it by `run_id` from the Run Context, enabling refresh, deep-link, and resume.

## Streaming UX

- Long agent work streams into `agent-trace`/`timeline`; the UI never blocks on a full-run
  spinner.
- Mock mode: the stream client can replay a canned event sequence so all 8 surfaces demo a
  full run with no backend.

## What stays exactly the same

All of `components/*` (incl. `arch-editor`), `index.css` tokens, CVA/clsx/tailwind-merge
conventions, `lib/utils`, `lib/tooltips`, `vite.config.ts` proxy. See
[02-design-system-reuse.md](02-design-system-reuse.md).
