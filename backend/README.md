# Matrix Agentic DevOps · backend

Python 3.11+ backend for the platform. Today (Day 1): the **intent agent** — pre-sales' first specialist, takes a free-text customer brief and returns a validated `StructuredSpec`.

## Setup

### 1. Install Python deps

We recommend [`uv`](https://docs.astral.sh/uv/) (fast). Pip works too.

```bash
cd backend

# Option A — uv (recommended)
curl -LsSf https://astral.sh/uv/install.sh | sh        # one-time install
uv sync --dev

# Option B — pip
python -m venv .venv
source .venv/bin/activate          # on Windows: .venv\Scripts\activate
pip install -e ".[dev]"            # requires pip>=25 + hatchling build
```

### 2. Make sure Foundry creds are loaded

The settings module reads from `.env.foundry` at the repo root (the file `_workspace/scripts/provision-foundry.sh` generates) and `backend/.env`.

If `.env.foundry` doesn't exist (or the Foundry resource was deleted), re-provision from the repo root:

```bash
./_workspace/scripts/provision-foundry.sh
./_workspace/scripts/test-foundry.sh   # sanity check
```

## Run the live test (this is Day 1's deliverable)

This calls your real Foundry endpoint. Costs ~ $0.01 per run.

```bash
cd backend
uv run pytest -v -s -m live   # -s shows print() output
```

Expected output:

```
tests/test_intent.py::test_extracts_basic_fields ...
  client_name : ACME Logistics
  industry    : Logistics & Transportation
  primary_regions   : ['UK South', 'Central India']
  compliance_regimes: ['GDPR']
  workload_kinds    : ['data-platform', 'lakehouse']
  scale_tier        : large
  must_haves        : ['Migration of 50TB SAP BW to Databricks Lakehouse',
                       'Daily ADF ingestion from on-prem SAP S/4HANA',
                       'Private connectivity to on-prem SAP', ...]
  tokens     : in=1242  out=387
  cost_usd   : $0.0070
PASSED
```

If you get this output, **Day 1 is done**. Your code is talking to Foundry, the intent agent is extracting structured specs reliably, and you have a working contract for the next agents to consume.

## Run the HTTP API (talks to the UI)

```bash
cd backend
uv run uvicorn matrix_mado.api:app --reload --port 8000
```

Verify it's up:

```bash
curl http://localhost:8000/api/health
# {"status":"ok"}
```

The UI's Vite dev server proxies `/api/*` to `:8000`, so once both are running:

- Backend: `cd backend && uv run uvicorn matrix_mado.api:app --reload --port 8000`
- UI:      `cd ui && bun run dev`

Open the UI, paste a brief in **/modules/pre-sales/new**, click **Extract spec**.
The Confirm page will show the real extracted fields.

### Smoke-test all 3 deployments at once

```bash
cd backend
uv run python scripts/check_deployments.py
```

## Run the agent from a Python REPL

```python
from matrix_mado.modules.pre_sales.agents.intent import extract_intent

spec, usage = extract_intent("""
    Greenfield AKS-based microservices for a retail customer in Australia.
    3 environments, 30 services, must integrate with their existing SAP.
    Compliance: PCI-DSS L1. Budget: AUD 1.2M/year cloud spend.
""")
print(spec.model_dump_json(indent=2))
print(f"\nCost: ${usage.cost_usd:.4f}")
```

## Project layout

```
backend/
├── pyproject.toml                          # deps + tooling config
├── .env.example                            # what env vars we read
├── matrix_mado/
│   ├── api.py                              # FastAPI app — only mounts routers
│   ├── settings.py                         # pydantic-settings config
│   ├── core/                               # cross-module helpers (DRY foundation)
│   │   ├── agent_runner.py                 # the single LLM-call seam every agent uses
│   │   └── schemas.py                      # UsageInfo (HTTP wire model)
│   ├── routers/                            # one file per product module
│   │   ├── pre_sales.py                    # /api/pre-sales/* endpoints
│   │   └── _helpers.py                     # shared try/except envelope
│   ├── llm/
│   │   ├── client.py                       # provider-agnostic LLM client
│   │   └── cost.py                         # token + USD cost tracking
│   └── modules/
│       └── pre_sales/
│           ├── schemas.py                  # StructuredSpec, Proposal, NetworkArchitecture,
│           │                               # BranchingStrategy, PolicyBundle, IaCBundle, CICDBundle
│           ├── prompts/                    # one .md per agent
│           │   ├── intent.md
│           │   ├── proposal.md
│           │   ├── network.md
│           │   ├── branching.md
│           │   ├── policy.md
│           │   ├── iac.md
│           │   └── cicd.md
│           ├── agents/                     # one .py per agent — ~15 lines each
│           │   ├── intent.py
│           │   ├── proposal.py
│           │   ├── network.py              # also: validate_network, to_drawio_xml
│           │   ├── branching.py
│           │   ├── policy.py
│           │   ├── iac.py
│           │   └── cicd.py
│           ├── retrieval.py                # RAG retriever interface (null / fs / search)
│           ├── layout.py                   # deterministic drawio layout solver
│           └── stencils.py + *_stencils.yaml  # cloud-icon catalog for drawio
└── tests/
    ├── test_intent.py                      # live tests, all marked @pytest.mark.live
    ├── test_proposal.py
    ├── test_network.py
    ├── test_branching.py
    ├── test_policy.py
    ├── test_iac.py
    └── test_cicd.py
```

**DRY discipline.** Every agent is a 15-line wrapper that fills in the
per-agent pieces (prompt, model alias, schema) and delegates the
LLM-call → JSON-parse → Pydantic-validate path to `core.run_structured_agent`.
Adding a new agent is: drop a prompt `.md`, add a schema, write the
wrapper, register one endpoint, write the live test. No shared logic is copy-pasted.

## Agents implemented

| Agent | Status | Endpoint | Live test | Model alias |
|---|---|---|---|---|
| `intent` | ✅ | `POST /api/pre-sales/intent` | `tests/test_intent.py` | `mado-llm-heavy` |
| `proposal` | ✅ (RAG-ready) | `POST /api/pre-sales/proposal` | `tests/test_proposal.py` | `mado-llm-heavy` |
| `network` | ✅ + validator + drawio | `POST /api/pre-sales/network`, `/network/drawio`, `/network/save` | `tests/test_network.py` | `mado-llm-heavy` |
| `iac` | ✅ | `POST /api/pre-sales/iac` | `tests/test_iac.py` | `mado-llm-heavy` |
| `cicd` | ✅ | `POST /api/pre-sales/cicd` | `tests/test_cicd.py` | `mado-llm-heavy` |
| `branching` | ✅ | `POST /api/pre-sales/branching` | `tests/test_branching.py` | `mado-llm-light` |
| `policy` | ✅ | `POST /api/pre-sales/policy` | `tests/test_policy.py` | `mado-llm-heavy` |

All seven pre-sales specialist agents are live behind the gateway. Per-agent
model aliases (`MADO_AGENT_*_MODEL` in `.env`) can be retargeted without
touching agent code — flipping `mado-llm-heavy` to a lighter deployment
on the IaC agent (for example) takes one env-var edit.

## What's next

The seven pre-sales specialist agents are done. The next two units of work, in order:

- **Persistence** — Postgres + Alembic + a `sessions` table. State currently
  lives in browser sessionStorage; moving it server-side unblocks audit
  replay, multi-user editing, and a `GET /api/pre-sales/sessions/<id>` resume flow.
- **RAG over past Northwind proposals** — pgvector index + corpus ingestion.
  The `proposal` agent already accepts `context_chunks`; we just need the
  retriever wired to a real index. Settings already support
  `MADO_PROPOSAL_RETRIEVER=filesystem|azure_search`.

After persistence + RAG, the remaining MVP items are the deterministic
artifact renderers (DOCX, Terraform tree, pipeline YAML), the bundler
(zip + Blob signed URL), and the second product module (PR Validation
or Code Quality wrap).

See [`../_workspace/docs/13-backend-pre-sales.md`](../_workspace/docs/13-backend-pre-sales.md) for the full plan.

## Provider swap (when Claude quota lands)

In `.env.foundry` flip:

```bash
MADO_LLM_PROVIDER=anthropic_via_foundry      # was: azure_openai
```

In `_workspace/infra/foundry.bicep` change `format: 'OpenAI'` to `format: 'Anthropic'` for `mado-llm-heavy` and `mado-llm-light`, then `az deployment group create -g rg-mado -f _workspace/infra/foundry.bicep`.

Restart anything using the backend. Agents target `mado-llm-heavy` regardless of which vendor's model is behind that name. **Zero agent code changes.**
