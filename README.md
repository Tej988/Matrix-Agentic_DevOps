# 🧠 Matrix — AI-Native Autonomous Platform Engineering

**Describe your cloud in plain English. Matrix designs it, secures it, builds the Terraform, wires the pipelines, prices it, documents it — and keeps a human in the approval loop the whole way.**

![Python](https://img.shields.io/badge/Python-3.12-blue?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-backend-009688?logo=fastapi&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![Terraform](https://img.shields.io/badge/IaC-Terraform-7B42BC?logo=terraform&logoColor=white)
![Multi--Cloud](https://img.shields.io/badge/Cloud-Azure%20%7C%20AWS-informational)
![License](https://img.shields.io/badge/License-Proprietary-lightgrey)

---

<p align="center">
  <img src="media/screenshots/03-architecture-studio.png" alt="Matrix Architecture Studio: a hub-spoke Azure landing zone on the canvas with live compliance, security, cost and risk scores" width="100%">
</p>
<p align="center"><em>One canvas, every artifact: draw the landing zone, and Matrix scores its compliance, security, cost and DR readiness live.</em></p>

---

## 🎥 Watch it work

**[▶ Watch the 60-second demo](media/matrix-code-quality-demo.mp4)**: a pull request goes through 8 analysis engines, gets one quality score, and is held until the critical finding is fixed.

---

## How it works: brief in, governed cloud out

```mermaid
flowchart LR
    A["💬 Business brief<br/>(plain English)"] --> B["🧠 AI Architect<br/>drafts the plan"]
    B --> C["🗺️ Architecture canvas<br/>landing zone design"]
    C --> D["🛡️ Governance<br/>ISO · PCI · NIST · CIS"]
    C --> E["🏗️ Terraform<br/>multi-env IaC"]
    C --> F["💰 Cost model<br/>5-year TCO"]
    C --> G["📄 Docs<br/>exec brief + runbooks"]
    D --> H["🔁 CI/CD pipelines<br/>with quality gates"]
    E --> H
    H --> I{"✅ Human approval<br/>Inbox"}
    I -->|approved| J["☁️ Deployed to<br/>Azure / AWS"]
    I -->|denied| C
```

Every box above is generated from the **same canvas**, so what you see, what gets reviewed, and what gets deployed never drift apart.

---

## 🖼️ Product tour

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="media/screenshots/01-landing.png" alt="Matrix sign-in page">
      <p><b>1 · Sign in.</b> One workspace for building and operating cloud platforms, with enterprise SSO, RBAC and audit logs.</p>
    </td>
    <td width="50%" valign="top">
      <img src="media/screenshots/02-build-operate.png" alt="Choose Build or Operate mode">
      <p><b>2 · Pick a journey.</b> <i>Build</i> designs new platforms; <i>Operate</i> runs AI agents against live infrastructure and incidents.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="media/screenshots/03-architecture-studio.png" alt="Architecture Studio canvas">
      <p><b>3 · Design on the canvas.</b> ~150 Azure / AWS / GCP stencils, CAF templates, and live scores for compliance, security, cost and risk.</p>
    </td>
    <td width="50%" valign="top">
      <img src="media/screenshots/04-infra-studio.png" alt="Infra Studio">
      <p><b>4 · Generate Terraform.</b> The canvas becomes modular, multi-environment Terraform you can push to Git or deploy.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="media/screenshots/05-governance.png" alt="Governance dashboard">
      <p><b>5 · Govern.</b> Enable ISO 27001, PCI-DSS, SOC 2 or CAF and get real policy Terraform, with posture scored per framework.</p>
    </td>
    <td width="50%" valign="top">
      <img src="media/screenshots/06-pipeline-studio.png" alt="Pipeline Studio">
      <p><b>6 · Ship pipelines.</b> CI/CD templates with security gates and human approval for GitHub, Azure DevOps, GitLab, Jenkins and Bitbucket.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="media/screenshots/07-code-quality.png" alt="Code Quality Center">
      <p><b>7 · Gate quality.</b> IaC and pipeline scans roll up into one score; AI proposes the fix and the Inbox approves it.</p>
    </td>
    <td width="50%" valign="top">
      <img src="media/screenshots/08-cost.png" alt="Cost Optimization">
      <p><b>8 · Know the bill.</b> Monthly, annual and 5-year TCO from the canvas, plus FinOps savings you can apply as a GitOps PR.</p>
    </td>
  </tr>
</table>

---

## The problem

Platform teams spend weeks turning a one-paragraph business brief into something a cloud will actually run: an architecture, a governance posture, Terraform, CI/CD, a cost model, and documentation a steering committee will sign off on. Most of that work is translation, not judgment, and every hand-off is a place where drift creeps in between what was designed, what was reviewed, and what actually got deployed.

**Matrix collapses that pipeline into one system where a single canvas is the source of truth for everything downstream.** Every stage emits real artifacts, not mockups: Microsoft Policy initiative GUIDs, AWS Config conformance packs, OIDC-federated pipelines and branded PDF briefs, for **Azure and AWS today, GCP next.**

---

## What's in the product

### The 8 stages, by module

| Stage | Module | What it does |
|---|---|---|
| 1 — Business Intent | **AI Workspace** | Customer pastes a free-text brief. AI Architect Agent drafts a plan, user reviews + locks. |
| 2 — AI Analysis | **Architecture Studio** | Drag-drop canvas (React Flow) with ~150 stencils across Azure / AWS / GCP. Live CAF validation, blast-radius classification, undo/redo, auto-layout (ELK). Per-resource config forms (~25 schemas, Brainboard-style). |
| 3 — Landing Zone Design | *(within Architecture Studio)* | Management groups, hub-spoke / VWAN, private endpoints, DNS zones, routing, multi-region paired DR. |
| 4 — Governance & Security | **Governance** (Policy Studio) | Three layers in one Studio: **Frameworks** (7 Microsoft initiative GUIDs + 5 AWS Config conformance packs — ISO 27001, PCI-DSS, NIST 800-53, CIS, HIPAA, FedRAMP), **Custom Definitions** (structured authoring → real Azure Policy / AWS Config JSON), **Native Primitives** (RBAC, naming, tagging, locks, budgets, Defender / Security Hub). Emits real `governance/*.tf` into the deploy bundle. |
| 5 — IaC Generation | **Infra Studio** | Modular Terraform: versions / providers / backend / network module / services / outputs. Multi-env (dev/qa/uat/prod) with scaling factors. Push-to-Git ships the full bundle + `docs/` folder. |
| 6 — CI/CD Pipelines | **Pipeline Studio** | All 7 SDLC stages × 5 providers × 2 clouds = **70 production-ready pipelines**: lint → SAST + secrets → Policy-as-Code (conftest) → what-if plan → apply → post-deploy compliance (`az policy state list` / `aws configservice`) → rollback. OIDC federated auth, no plaintext secrets. |
| 7 — Cost Estimation | **Cost Optimization** | 36 Azure + 33 AWS pricing entries. Per-env cost, rightsizing, RI / Savings Plan, storage lifecycle, off-hours shutdown, 5-year TCO with 3% YoY escalation. |
| 8 — Documentation | **Documentation** | One Executive Brief (cover, brief, plan, **live canvas embedded**, topology, security, cost, deployments, DR). Two exports: branded PDF (pdfmake, ~6 pages) + markdown pack, pushed to git alongside the Terraform. |

### Lifecycle modules (always-on)

| Module | What it does |
|---|---|
| **Approval Inbox** | Every cloud-mutating action lands here as `pending`. A Security Agent classifies it (allow / escalate / deny) before an operator approves and an executor runs it. Inline `Fix with AI` reads the apply log + `.tf`, proposes a patch, and persists it for the next retry. |
| **Deployments** | Lifecycle timeline (pending → approved → running → success/failed). Per-row drawer with apply log, plan diff, resources affected, and an auto-generated Deploy Report. **Destroy with two-gate safety**: typed confirmation + Inbox approval. |
| **GitOps & Deployment** | Push-to-PR flow with the quality gate baked in — `main.tf`, `services.tf`, `governance/*.tf`, `.github/workflows/terraform.yml`, and `docs/*.md` in one PR, plus drift detection. |
| **Code Quality** | Two scan layers — **architecture rules** (over the canvas object: WAF, encryption, monitoring) and **Terraform-string rules** (over the rendered HCL: naming, public network access, weak TLS, hardcoded secrets, open SSH/RDP). Every finding deep-links to `file:line`. |
| **Operations** | AI-driven incident triage + RCA + mitigation. |
| **Cloud Assessment** | Live scan of connected Azure / AWS accounts — risks, cost, compliance findings, with `terraform import` to auto-codify click-ops resources. |
| **Matrix AI** | Global launcher (⌘K). A Platform Engineer agent that answers questions and proposes pipelines, always structured as Summary · Analysis · Risks · Recommended · Plan · Validation · Rollback. |

### What makes Matrix different

- **The canvas is the source of truth.** Terraform, governance TF, cost, docs, and runbooks all regenerate from one architecture object on every render — nothing drifts between what's on screen and what ships.
- **Approval gates everything.** Every cloud-mutating action flows through the same Inbox, with one audit trail and one rollback path.
- **Real artifacts, not labels.** Enabling "ISO 27001" in Policy Studio produces a real `azurerm_management_group_policy_assignment` block pointing at Microsoft's published initiative GUID — not a marketing checkbox.
- **Auto-doc that goes into git.** Push-to-Git ships the Terraform *and* a `docs/` folder with rendered runbooks, so PR reviewers read the brief next to the diff.
- **Vendor-swappable LLM.** OpenAI strict-mode JSON schemas + Anthropic forced-tool-use produce schema-valid JSON either way — swap providers with one env-var change (`MADO_LLM_PROVIDER`).

---

## Quickstart — local dev

### Prerequisites

| Tool | Version | Why |
|---|---|---|
| Python | 3.12 | FastAPI backend — `from datetime import UTC` needs 3.11+ |
| Bun | 1.1+ | Vite UI dev server |
| Terraform | 1.5+ | Only needed for real `apply` runs |
| Git | any | |

### One-time setup

```bash
git clone https://github.com/Tej988/Matrix-Agentic_DevOps.git
cd Matrix-Agentic_DevOps

# Backend deps + DB migration
cd backend
python -m pip install -r requirements.txt
python -m alembic upgrade head             # creates backend/mado.db

# Frontend deps
cd ../ui
bun install

# LLM creds (or skip and use the mock provider — works fully offline)
cd ..
cp backend/.env.example backend/.env
# edit backend/.env — fill in AZURE_OPENAI_* or set MADO_LLM_PROVIDER=mock
```

### Run both servers

**Terminal 1 — backend:**

```bash
cd backend
python -m uvicorn matrix_mado.api:app --reload --port 8000 --host 0.0.0.0
```

**Terminal 2 — frontend:**

```bash
cd ui
bun dev
```

Open <http://localhost:5173/>.

> **Windows + WSL:** the backend must bind to `0.0.0.0`, not `127.0.0.1` — Vite's proxy from WSL gets `ECONNREFUSED` against the loopback address otherwise. See [START.md](START.md) for the full split-shell (Windows backend / WSL frontend) setup, including an all-WSL alternative.

### Smoke test

```bash
curl -I http://localhost:8000/docs       # FastAPI's interactive API docs
curl http://localhost:5173/        # 200 + the SPA shell
```

---

## Project layout

```text
Matrix-Agentic_DevOps/
├── backend/                ← FastAPI app (Python 3.12)
│   ├── matrix_mado/        ← Routers · modules · agents · executor
│   ├── alembic/            ← DB migrations
│   ├── tests/              ← pytest (unit + @pytest.mark.live)
│   ├── requirements.txt
│   ├── .env.example
│   └── Dockerfile
├── ui/                      ← React 19 + Vite 6 + Tailwind v4
│   ├── features/            ← One folder per module
│   ├── components/          ← Reusable UI primitives + arch-editor
│   ├── lib/                 ← API clients + stores + utilities
│   ├── main.tsx             ← Route table
│   └── Dockerfile
├── aks/                      ← Kubernetes / Helm deployment manifests
├── docs/
│   ├── redesign/            ← Vision, architecture, module, and agent deep-dives
│   ├── cicd arch.pdf
│   └── network arch.pdf
├── media/
│   └── matrix-code-quality-demo.mp4
├── azure-pipelines.yml       ← CI/CD pipeline definition
├── START.md                  ← Step-by-step dev environment setup
└── README.md                 ← This file
```

---

## Architecture (one paragraph)

FastAPI per-module router pattern (`backend/matrix_mado/routers/<module>.py`) — each agent is ~15 lines of code around a shared `core.run_structured_agent` runner. Strict-mode JSON schemas enforce vendor parity (OpenAI `response_format` ↔ Anthropic forced tool-use). One `sessions` table in SQLite (default) or Postgres holds everything; approvals, deployments, governance overrides, and scan findings all read from / write to that one table. The Terraform executor runs in a subprocess inside the backend container; state lives in the customer's storage account via the `azurerm` backend.

For the long version, see [docs/redesign/03-architecture.md](docs/redesign/03-architecture.md) and the rest of the deep-dives in [docs/redesign/](docs/redesign/).

---

## Engineering conventions

- **Strict-mode schemas.** Use `list[Pair]`, not `dict[K, V]`, on any Pydantic model exposed to the LLM — OpenAI strict mode rejects open dicts.
- **Same-commit tests.** Unit / contract tests ship with the surface they test, not later.
- **Verification before merge.** Backend `pytest -m "not live"` + frontend `bun x tsc --noEmit` + `bun x vite build`.

---

## Status (snapshot)

_Updated 2026-06-30._

- 8 stages live; multi-cloud Azure + AWS, GCP scaffolded
- LLM provider: Azure OpenAI (gpt-4.1) via Foundry; mock fallback works fully offline
- Auth: scrypt local + Entra OIDC live; SAML/OIDC/GitHub Enterprise screen-only stubs
- Persistence: SQLite by default, Postgres-ready
- Known deferrals (next sprint): backend-persisted policy store with tenant isolation · real-time compliance posture (`az policy state list`) · OPA/Rego export · multi-file zip for doc pack

---

## License

© 2026 Tej Prakash. All rights reserved.
