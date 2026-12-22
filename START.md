# Start the stack

Two shells. Order doesn't matter, but the backend needs to be up before the UI proxy can reach it.

> **Python 3.12 required.** The codebase uses `from datetime import UTC` which was added in 3.11. WSL's default Python 3.10 fails at import. Project convention: **backend on Windows, UI in WSL**.

## Backend — PowerShell (Windows)

```powershell
cd c:\D\Matrix-universe\matrix-agentic-devops\backend
uv run uvicorn matrix_mado.api:app --reload --host 0.0.0.0 --port 8000
```

`uv` reads `pyproject.toml` + manages the Python 3.12 venv automatically.

`--host 0.0.0.0` is mandatory — the UI runs inside WSL and the Vite proxy hits the Windows host from a different network namespace. Default `127.0.0.1` returns `ECONNREFUSED`.

### Alternative: backend in WSL (if you want everything in one shell)

WSL ships Python 3.10 which is too old. Install 3.12 or use `uv`:

```bash
# Option 1 — system Python 3.12
sudo apt update && sudo apt install -y python3.12 python3.12-venv python3.12-dev
cd /mnt/c/D/Matrix-universe/matrix-agentic-devops/backend
python3.12 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt -r requirements-dev.txt
python -m uvicorn matrix_mado.api:app --reload --host 0.0.0.0 --port 8000

# Option 2 — uv (faster, no apt)
curl -LsSf https://astral.sh/uv/install.sh | sh
cd /mnt/c/D/Matrix-universe/matrix-agentic-devops/backend
uv run uvicorn matrix_mado.api:app --reload --host 0.0.0.0 --port 8000
```

Health check (separate PowerShell):

```powershell
curl http://localhost:8000/api/agents/health
```

## UI — WSL bash

```bash
cd /mnt/c/D/Matrix-universe/matrix-agentic-devops/ui
bun run dev
```

Vite opens on `http://localhost:5173`. The dev-server proxies `/api/*` to `http://localhost:8000` (configured in `vite.config.ts`).

## Real Azure deploy flags (optional)

To run actual `terraform apply` against your subscription instead of the safe simulator, set these in PowerShell **before** starting uvicorn:

```powershell
$env:MADO_EXECUTOR_BACKEND = "terraform-azure"
$env:MADO_AZURE_SANDBOX_SUB = "<your-subscription-id>"
$env:MADO_AZURE_SANDBOX_LOCATION = "eastus"
$env:MADO_AZURE_SANDBOX_RG_PREFIX = "matrix-sandbox"
# Keep resources after apply for inspection (default destroys them):
$env:MADO_EXECUTOR_DESTROY_ON_SUCCESS = "false"
```

`terraform` must be on PATH. The per-connection SP path (paste creds via the in-product modal) overrides the sandbox env vars row-by-row — you don't need `MADO_AZURE_SANDBOX_SUB` if every deploy carries a cloud connection.

## GitOps + LLM flags (optional)

Set these in `backend/.env` (or as env vars before uvicorn) if you don't want to paste GitHub creds via the in-product modal every restart:

```dotenv
GITHUB_TOKEN=ghp_…
GITHUB_OWNER=acme
GITHUB_REPO=cloud-infrastructure

MADO_LLM_PROVIDER=mock    # offline mode — no Foundry calls
```

## Stop

`Ctrl+C` in each shell. Backend cleans up its tempdirs; UI hot-reload server shuts down clean.

## Quick smoke

```powershell
# In PowerShell, after both are up:
curl http://localhost:8000/api/approvals
curl http://localhost:5173/        # 200 + the SPA shell
```
