"""FastAPI application entry-point.

Run:
    cd backend && uv run uvicorn matrix_mado.api:app --reload --port 8000

The UI's Vite dev server proxies /api/* to :8000 (see ui/vite.config.ts).

`api.py` does three things and three things only:
1. Construct the FastAPI app.
2. Mount each module's router under `/api/<module>`.
3. Expose `/api/health` for the UI proxy + container probes.

Plus one lifespan hook: idempotently seed the L1 Operations runbook
library on startup so the console isn't empty on first boot. The seed
catches its own exceptions — a missing migration must not 500 the
whole API.

Anything else (request/response shapes, agent calls, business logic)
lives in the per-module router so a broken endpoint in one module
can't take down the rest of the platform.
"""
from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from .routers import (
    agents,
    approvals,
    audit,
    auth,
    cloud_connect,
    code_quality,
    cost_budgets,
    cost_currency,
    cost_insights,
    cost_live,
    cost_ownership,
    cost_rca,
    observability,
    deployments,
    governance,
    gitops,
    iac_assistant,
    infra_agent,
    integrations_servicenow,
    knowledge,
    l1_agent,
    modernization,
    orchestration,
    orgs,
    platform,
    platform_engineer,
    projects,
    runners,
    schema_overrides,
    schema_registry,
    security_agent,
    sre,
)

log = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Startup + shutdown hook.

    On boot: idempotently upsert the 12 seeded L1 runbooks so a fresh
    install has a working catalog. We swallow exceptions here — if the
    DB isn't migrated yet, the L1 console will show an empty catalog
    rather than the API failing to start.
    """
    try:
        from .db import SessionLocal
        from .modules.l1_ops import boot_seed_runbooks
        from .modules.shared.tenants import boot_seed_tenants

        with SessionLocal() as db:
            seeded = boot_seed_runbooks(db)
            log.info("l1_ops.runbooks.seeded count=%d", seeded)
            tseeded = boot_seed_tenants(db)
            log.info("tenants.seeded count=%d", tseeded)
    except Exception as e:  # pragma: no cover — best-effort
        log.warning("boot.seed_failed err=%s", e)
    yield
    # No shutdown work yet.


app = FastAPI(
    title="Matrix Agentic DevOps — Backend",
    version="0.1.0",
    lifespan=lifespan,
)

app.include_router(auth.router)
app.include_router(audit.router)
app.include_router(agents.router)
app.include_router(approvals.router)
app.include_router(deployments.router)
app.include_router(infra_agent.router)
app.include_router(l1_agent.router)
app.include_router(security_agent.router)
app.include_router(integrations_servicenow.router)
app.include_router(code_quality.router)
app.include_router(governance.router)
app.include_router(cost_live.router)
app.include_router(cost_budgets.router)
app.include_router(cost_ownership.router)
app.include_router(cost_rca.router)
app.include_router(cost_currency.router)
app.include_router(cost_insights.router)
app.include_router(observability.router)
app.include_router(orchestration.router)
app.include_router(orgs.router)
app.include_router(projects.router)
app.include_router(runners.router)
app.include_router(schema_overrides.router)
app.include_router(gitops.router)
app.include_router(platform.router)
app.include_router(iac_assistant.router)
app.include_router(modernization.router)
app.include_router(sre.router)
app.include_router(knowledge.router)
app.include_router(cloud_connect.router)
app.include_router(platform_engineer.router)
app.include_router(schema_registry.router)


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}
