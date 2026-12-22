# 01 · Mission Control — the 8 UI modules ⭐

> This is the most important document in the blueprint. Layer 1 (the UI) is where users
> define requirements, generate infrastructure, approve architecture, review AI decisions,
> deploy, and monitor. The engine exists to serve these surfaces.
>
> Every component named in **bold-mono** already exists in the design system and is reused
> as-is — see [02-design-system-reuse.md](02-design-system-reuse.md). Nothing here invents
> new visual language.

## Global shell

```
┌──────────────────────────────────────────────────────────────────────────┐
│ TOPBAR  search · run status · agents-healthy · theme · help · notifications │  ← layout/topbar
├───────────┬────────────────────────────────────────────────────────────────┤
│ SIDEBAR   │  ACTIVE MODULE SURFACE                                          │
│ (module   │  (one of the 8 modules below)                                  │
│  registry)│                                                                │
│           │                                                                │
└───────────┴────────────────────────────────────────────────────────────────┘
```

- The **sidebar** is driven by a **module registry** (see [09-frontend-redesign.md](09-frontend-redesign.md)),
  not hardcoded — each module declares its label, icon, route, and lifecycle stage.
- A persistent **Run Context bar** under the topbar shows the active run and its position
  in the golden flow, so every surface is "the same run, different lens."

## The golden flow (what every surface is a view of)

```
Prompt → Architecture → Validation → Terraform → Pipelines → Security Scan → Git Push → Approval → Deployment
  │           │             │            │           │             │            │          │           │
 AI WS    Arch Studio   Arch Studio  Infra Comp  Pipeline St  Security Ctr  GitOps Hub  Control   GitOps Hub
                          /Security                                                     Tower
```

---

## 1 · AI Workspace (HOME) — "ChatGPT for Infrastructure Engineering"

The default screen. A single prompt kicks off an autonomous, streamed multi-agent run.

```
┌─ LEFT SIDEBAR ───────────┐┌─ CENTER: AI WORKSPACE ───────────────────┐┌─ RIGHT: REASONING ────────┐
│ Projects                 ││                                          ││ Active Agents             │
│ Templates                ││  "Describe what you want to build…"      ││  ● Architecture Agent      │
│ Cloud Accounts           ││  ┌────────────────────────────────────┐  ││  ● Security Agent          │
│ Agent Marketplace        ││  │  [ prompt box ]              ⌘↵    │  ││  ○ Terraform Agent         │
│ Repositories             ││  └────────────────────────────────────┘  ││  ○ Cost Agent              │
│                          ││                                          ││                            │
│                          ││  Suggested templates                     ││ Live reasoning stream      │
│                          ││  ┌────────┐ ┌────────┐ ┌────────┐        ││  ▸ classifying intent…     │
│                          ││  │ K8s    │ │ AI     │ │ Banking│        ││  ▸ choosing hub-spoke…     │
│                          ││  │Platform│ │Workload│ │Landing │        ││  ▸ adding WAF (PCI)…       │
│                          ││  └────────┘ └────────┘ └────────┘        ││  ▸ est. cost $4.3k/mo      │
└──────────────────────────┘└──────────────────────────────────────────┘└────────────────────────────┘
```

**Sidebar items:** Projects · Templates · Cloud Accounts · Agent Marketplace · Repositories.

**Behavior — "the magic" (Jarvis for Cloud):** the user types e.g.
*"Create a PCI-compliant AKS and EKS multi-cloud platform with GitHub Actions and DR."*
Then, streamed live (no page reload, no forms):
1. **Agents light up** in the right panel as they activate (Architecture → Security → Terraform → Cost → Validation).
2. The **reasoning stream** shows each agent's steps/decisions as they happen.
3. As outputs land, the workspace offers to open the relevant surface: architecture →
   *Architecture Studio*, code → *Infrastructure Composer*, etc.
4. A **summary card** assembles: architecture preview, compliance score, estimated cost,
   risk count, and a deployment plan — each a deep-link into its module.

**Streaming contract:** the right panel and Agent Control Tower subscribe to the same
run event stream (SSE/WS) — see [05-agents-and-mcp.md](05-agents-and-mcp.md).

---

## 2 · Architecture Studio — "Figma for Cloud Architecture"

AI-generated, drag-drop-editable, multi-cloud architecture with **live CAF validation**.

```
┌─ TOOLBAR ──────────────────────────────────────────────────────────────────┐
│ AWS │ Azure │ Hybrid │ Security │ Cost          [ Regenerate ] [ Validate ]  │
├──────────────────────────────────────────────┬───────────────────────────────┤
│ VISUAL ARCHITECTURE CANVAS                     │ RIGHT PANEL                   │
│                                                │  Compliance Score   87% ▰▰▰▱  │
│   [VPC]──[EKS]──[RDS]                           │  Estimated Cost  $4,300/mo    │
│     │       │                                   │  Security Risks      2        │
│   [WAF]   [Redis]                               │  DR Readiness    Medium       │
│                                                │                               │
│                                                │  Live findings:               │
│                                                │   ⚠ Public subnet detected     │
│                                                │   ⚠ No backup policy           │
│                                                │   ⚠ AKS missing Defender       │
└──────────────────────────────────────────────┴───────────────────────────────┘
```

- **Canvas** = the existing **`arch-editor`** (xyflow) — region/vnet/subnet/service/external
  nodes, drag-drop, the `ResourceDrawer` stencil palette, `EditPanel`, auto-layout.
- **Toolbar** lenses (AWS · Azure · Hybrid · Security · Cost) recolor/annotate the canvas.
- **Right panel** = compliance %, est. cost, security risk count, DR readiness.
- **★ Differentiator — live CAF validation:** as the user edits, the Validation agent +
  policy engine re-evaluate and surface findings inline (*"Public subnet detected,"
  "No multi-region DR," "AKS missing Defender"*). Debounced auto-validate, like today's
  `useAutoSave` but calling the validation endpoint.

---

## 3 · Infrastructure Composer — "AI Terraform Studio"

Generated Terraform/OpenTofu with side-by-side AI explanation and one-click fixes.

```
┌─ LEFT: TF TREE ─────────┐┌─ CENTER: EDITOR ───────────────────────┐┌─ RIGHT: AI ASSISTANT ─────┐
│ networking/             ││ resource "azurerm_kubernetes_cluster"  ││ "This cluster lacks a     │
│   main.tf               ││   "aks" {                               ││  private endpoint."       │
│   variables.tf          ││   name = var.cluster_name               ││  [ Fix Automatically ]    │
│ compute/                ││   ...                                   ││                           │
│ security/               ││ }                                       ││ Module recommendations    │
│ observability/          ││                                         ││ Policy validation: 2 ⚠    │
└─────────────────────────┘└─────────────────────────────────────────┘└────────────────────────────┘
```

- **Left** = **`file-tree`** of the generated module layout.
- **Center** = **`code-viewer`** (read + AI-assisted edit) for the selected file.
- **Right** = AI assistant: inline findings ("lacks private endpoint") with
  **[Fix Automatically]** actions, module recommendations, and policy validation results.
- **Drift visualization** overlays planned vs. live state (diff badges on tree nodes).

---

## 4 · Pipeline Studio — "Visual CI/CD Builder + AI"

AI-generated pipelines, visually editable, multi-platform, with gates and rollback.

```
┌─ PLATFORM TABS ────────────────────────────────────────────────────────────┐
│ GitHub Actions │ GitLab CI │ Azure DevOps │ Jenkins                          │
├─────────────────────────────────────────────────────────────────────────────┤
│  [ Lint ]→[ Plan ]→[ Security Gate ]→[ Approval ]→[ Apply dev ]→[ Promote ]   │
│                         🔒 OPA/Checkov            👤 1 approver                │
└─────────────────────────────────────────────────────────────────────────────┘
```

- **`stage-flow`** renders the pipeline as editable stages; **`tabs`** switch target
  platform (GitHub Actions · GitLab CI · Azure DevOps · Jenkins).
- **Security gates** and **approval workflows** are first-class stages (`badge`-marked).
- **Rollback automation** is configured per environment.
- Generated YAML is viewable via **`code-viewer`**; the Pipeline agent regenerates on edits.

---

## 5 · Security & Governance Center — enterprise compliance cockpit

The enterprise goldmine: posture, framework attestations, and risk in one place.

```
┌──────────────────────────────────────────────────────────────────────────┐
│ Security Score   91% ▰▰▰▰▰▰▰▰▰▱        DR Readiness  Medium                  │
├───────────────────────────────┬────────────────────────────────────────────┤
│ Critical issues               │ Compliance                                  │
│  ✖ 2 public databases          │   ✔ PCI    ✔ SOC2    ✖ HIPAA                 │
│  ✖ 1 exposed secret            │                                            │
│  ✖ missing backup retention    │ Risk heatmap   [ severity × likelihood ]    │
└───────────────────────────────┴────────────────────────────────────────────┘
```

- **CAF scoring** (AWS + Azure), **compliance posture** (PCI/SOC2/HIPAA checklists),
  **security posture**, **policy violations**, **risk heatmap**, **secrets exposure**,
  **drift analysis**.
- Built from **`card` + `progress` + `badge`** for scores, **`diff-viewer`** for policy
  diffs, and a small heatmap on **recharts**.
- Findings link back to the offending node in Architecture Studio or line in Infrastructure
  Composer. Powered by the Security agent + CAF/policy engine ([07-governance-caf.md](07-governance-caf.md)).

---

## 6 · Agent Control Tower — "see the AI think" (the trust layer)

Without visible reasoning, enterprises won't trust autonomy. This is where humans observe,
approve, override, and roll back.

```
┌──────────────────────────────────────────────────────────────────────────┐
│ Active agents          │ Reasoning / actions          │ Controls            │
│  ● Terraform Agent      │  Terraform Agent              │  [ Approve ]        │
│  ● Security Agent       │   - generated networking.tf   │  [ Reject ]         │
│  ● Validation Agent     │  Security Agent               │  [ Override ]       │
│  ○ Cost Agent           │   - added WAF automatically   │  [ Rollback ]       │
│                         │  Validation Agent             │                     │
│                         │   ✖ rejected public subnet     │  Human-in-the-loop  │
│                         │  Cost Agent                   │  gate: 1 pending     │
│                         │   - suggested reserved insts. │                     │
└──────────────────────────────────────────────────────────────────────────┘
```

- **`agent-topology`** (the DAG of agents), **`agent-trace`** (step-by-step with inputs/
  outputs/tool calls), **`decision-tree`** (why a branch was taken), **`timeline`** (ordered
  events). All already exist.
- **Agent memory** and **actions** are inspectable per agent.
- **Approval workflows**, **human override**, and **rollback** are the controls; tier-gated
  actions (T3/T4) pause here until approved.

---

## 7 · GitOps & Deployment Hub — AI-native deployment control plane

```
┌──────────────────────────────────────────────────────────────────────────┐
│ Repo: github.com/acme/platform   branch: feat/aks-eks-dr   PR #128 (open)   │
├──────────────────────────────────────────────────────────────────────────┤
│ dev ✔ ──→ staging ⏸ (approval) ──→ prod ○                                   │
│                                                                            │
│ PR diff  [ +312 / −18 ]   drift: 0   last apply: 4m ago                      │
└──────────────────────────────────────────────────────────────────────────┘
```

- **PR generation**, **repo integration** (GitHub · GitLab · Bitbucket · Azure Repos),
  **environment promotion**, **drift detection**, **rollback**, **deployment visualization**.
- **`stage-flow`/`timeline`** for env promotion, **`diff-viewer`** for the PR, **`card`+`badge`**
  for status. Powered by the GitOps engine + SCM connectors + deploy service.
- Deploy = open PR → CI plans/applies (GitOps-first); direct apply is a T4 gated action.

---

## 8 · Operations & Observability — Datadog-style (later phase)

```
┌──────────────────────────────────────────────────────────────────────────┐
│ Infra health  ●●●●○     Cost anomalies  1     Open incidents  0             │
├──────────────────────────────────────────────────────────────────────────┤
│ [AKS] [EKS] [RDS] [Redis] …   live resource cards w/ status + sparkline     │
│ AI incident analysis · root cause · self-healing workflow · drift remediation│
└──────────────────────────────────────────────────────────────────────────┘
```

- **AI incident analysis**, **root-cause analysis**, **self-healing workflows**,
  **drift remediation** (→ remediation PR back through the GitOps Hub), **cost anomalies**,
  **infra health**.
- **`live-resource`**, **`platform-topology`**, **`area-spark`/`sparkline`**, **`number-ticker`**.
- Built last (per scope), but designed now so the data model and event stream support it.

---

## Cross-surface rules

- **One run, many lenses.** Selecting a run in any surface updates the Run Context bar; other
  surfaces reflect the same run.
- **Everything is explainable.** Any artifact (diagram node, TF line, pipeline stage, finding)
  links to the agent + reasoning that produced it in the Control Tower.
- **Streaming everywhere.** Long-running agent work streams progress; the UI never blocks on a
  spinner for a whole run.
- **Mock-friendly.** With the `mock` provider + mock MCP responses, all 8 surfaces render a
  believable run end-to-end with zero credentials (for demos and local dev).
