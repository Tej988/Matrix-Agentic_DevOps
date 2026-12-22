"""L1 Ops Agent HTTP surface.

Endpoint:

    POST /api/l1-agent/run

If body omits `ticket`, the runner synthesises a demo ticket so the
inbox loop is reachable without a real ServiceNow webhook. Slice 2
replaces the synth path with a webhook receiver.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session as OrmSession

from ..db import get_db
from ..modules.l1_agent import L1AgentRequest, L1AgentResponse, run_l1_agent

router = APIRouter(prefix="/api/l1-agent", tags=["l1-agent"])


@router.post("/run", response_model=L1AgentResponse)
def post_run(
    req: L1AgentRequest,
    db: OrmSession = Depends(get_db),
) -> L1AgentResponse:
    try:
        return run_l1_agent(req, db)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:  # pragma: no cover — defensive
        raise HTTPException(
            status_code=502, detail=f"L1 Agent run failed: {e}",
        ) from e
