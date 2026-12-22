# 02 · Design-system reuse ("keep UI standards")

The redesign **does not change the visual language**. It reorganizes information
architecture and the data layer, and composes the *existing* components into new surfaces.
This doc is the contract for that reuse.

## What is preserved verbatim

### Theming tokens — [`ui/index.css`](../../ui/index.css)
- Semantic tokens: `background`, `foreground`, `card`, `primary`, `secondary`, `muted`,
  `accent`, `destructive`, `border`, `input`, `ring` (light + dark).
- Status: `status-pass` `status-fail` `status-warning` `status-info` `status-purple`.
- Mode tints: `mode-suggest` `mode-approve` `mode-apply`. Tier tints: `tier-t0…t4`.
- Surfaces/effects: `bg-hero-gradient`, `bg-glass`, `bg-topbar`, `animate-subtle-pulse`,
  `animate-glow`, thin scrollbar, system font stack, `0.5rem` radius.
- Tailwind v4 via `@tailwindcss/vite`; CVA + `clsx` + `tailwind-merge` everywhere.

### Component library — [`ui/components/`](../../ui/components/)
- **UI primitives** (`ui/`): `card`, `button`, `badge` (+ `tierVariant`/`modeVariant`),
  `input`/`textarea`, `tabs`/`PillTabs`, `toast` (+ `useToast`), `section`
  (`PageHeader`/`PageContainer`/`StatCard`), `progress`, `code-viewer`, `file-tree`,
  `timeline`, `number-ticker`, `info` (tooltip), `tour`.
- **Domain viz** (`ui/`): `agent-topology`, `agent-trace`, `decision-tree`, `diff-viewer`,
  `integration-flow`, `live-resource`, `stage-flow`, `platform-topology`.
- **Architecture editor** (`arch-editor/`): `ArchEditor`, `EditPanel`, `ResourceDrawer`,
  `nodes/*`, `stencil-catalog`, `layout`, `mutators`, `arch-to-flow`, `useAutoSave`, `types`
  (depends on `@xyflow/react`).
- **Layout** (`layout/`): `sidebar`, `topbar`. **Charts** (`charts/`): `area-spark`, `sparkline`.
- **Helpers** (`lib/`): `utils` (`cn`, `formatCurrency`, `formatNumber`, `formatRelativeTime`),
  `tooltips`.

## Per-surface reuse map

| UI module | Reuses (existing components) | New (small) pieces |
|---|---|---|
| **1 · AI Workspace** | `layout/sidebar` (re-itemized), `card` (template gallery), `input` (prompt), `agent-trace` + `timeline` + `number-ticker` (right reasoning panel), `badge` | a prompt/composer wrapper; a reasoning-stream subscriber hook |
| **2 · Architecture Studio** | **`arch-editor/*`** (whole canvas), `tabs` + `button` (toolbar lenses), `card` + `progress` + `badge` (right panel), `number-ticker` (cost) | a live-validation panel binding (debounced, like `useAutoSave`) |
| **3 · Infrastructure Composer** | `file-tree` (module tree), `code-viewer` (editor), `card` + `button` (AI assistant + [Fix Automatically]), `badge`/`diff-viewer` (drift) | an "apply fix" action wired to an agent endpoint |
| **4 · Pipeline Studio** | `stage-flow` (stages), `tabs` (platforms), `badge` (gates), `code-viewer` (YAML) | a stage-editor binding |
| **5 · Security & Governance** | `card` + `progress` + `badge` (scores), `diff-viewer` (policy diffs), `StatCard`, `charts/*` | a small risk-heatmap (recharts), compliance checklist component |
| **6 · Agent Control Tower** | **`agent-topology`, `agent-trace`, `decision-tree`, `timeline`** (verbatim), `button` (approve/reject/override/rollback), `badge` | none — this is mostly assembly |
| **7 · GitOps & Deployment Hub** | `stage-flow`/`timeline` (promotion), `diff-viewer` (PR), `card` + `badge` | repo/PR header strip |
| **8 · Operations & Observability** | `live-resource`, `platform-topology`, `area-spark`/`sparkline`, `number-ticker`, `card` | incident/RCA panel (later phase) |

> The only genuinely new UI primitives are: a **risk-heatmap** (recharts-based) and a couple
> of thin composition wrappers (prompt composer, reasoning-stream subscriber, repo header).
> Everything else is the current design system rearranged.

## Rules for new pages

1. **Compose, don't restyle.** New surfaces import primitives from `components/ui/*`; they do
   not introduce new colors, radii, fonts, or shadows outside the token set.
2. **Use the helpers.** `cn()` for class merging; `formatCurrency/Number/RelativeTime` for
   display; `useToast()` for transient feedback; `tooltips` + `info` for explainers.
3. **Status semantics are fixed.** Pass/fail/warning/info/purple and tier/mode tints carry
   meaning — reuse them consistently (e.g. tier badges in the Control Tower, mode badges in
   the module registry).
4. **One layout shell.** All surfaces render inside the `sidebar` + `topbar` shell via the
   router layout; the sidebar is generated from the module registry, not hand-written.
5. **Arch editor is the canonical canvas.** Any "draw the architecture" need reuses
   `arch-editor`; do not fork a second diagram system.
