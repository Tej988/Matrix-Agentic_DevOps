"""ServiceNow → Matrix webhook receiver.

Endpoint:

    POST /api/integrations/servicenow/incident

ServiceNow's Outbound REST step (or a Business Rule) posts the
incident payload here. We:

  1. Validate the HMAC signature in `X-MATRIX-Signature` against
     the body using `settings.servicenow_webhook_secret`. When the
     secret is empty (dev only), we skip validation.
  2. Map the ServiceNow payload to our TicketContext shape.
  3. Run the L1 Ops Agent on it — same code path as
     `/api/l1-agent/run` so the resulting approval lands in the
     unified Inbox with the same shape as any other agent.
  4. Return the new approval_id so ServiceNow can echo it back
     into the incident's work-notes for traceability.

Local-dev testing without a real ServiceNow tenant:

    # No HMAC validation (servicenow_webhook_secret empty)
    curl -X POST http://localhost:8000/api/integrations/servicenow/incident \
      -H "Content-Type: application/json" \
      -d '{
        "number": "INC0098432",
        "short_description": "HTTP 503 on payments-api",
        "description": "Customer-facing API throwing 503s since 14:22 UTC...",
        "severity": "2",
        "assigned_to": "oncall-engineer",
        "cmdb_ci": "vm-prod-app-03"
      }'

With HMAC (when MADO_SERVICENOW_SECRET=changeme):

    BODY='{"number":"INC...","short_description":"..."}'
    SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "changeme" -binary | base64)
    curl -X POST .../incident -H "X-MATRIX-Signature: $SIG" -d "$BODY"
"""
from __future__ import annotations

import base64
import hashlib
import hmac
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session as OrmSession

from ..db import get_db
from ..modules.l1_agent import L1AgentRequest, L1AgentResponse, run_l1_agent
from ..modules.l1_ops.schemas import TicketContext
from ..settings import settings

router = APIRouter(prefix="/api/integrations/servicenow", tags=["integrations:servicenow"])


class ServiceNowIncident(BaseModel):
    """Subset of the ServiceNow incident table that we care about.

    Field names match ServiceNow's column names so an out-of-the-box
    "Outbound REST Message" → POST step with the default payload
    template works without extra mapping. Extra fields are ignored.
    """

    number: str = Field(..., description="ServiceNow incident number, e.g. INC0098432.")
    short_description: str = Field(default="", description="One-line summary of the incident.")
    description: str = Field(default="", description="Full description / customer report.")
    severity: str | None = Field(default=None, description="ServiceNow severity '1'..'4'.")
    priority: str | None = Field(default=None, description="ServiceNow priority '1'..'4' (fallback for severity).")
    assigned_to: str | None = Field(default=None, description="Assignee handle.")
    cmdb_ci: str | None = Field(default=None, description="Configuration item — typically the host / VM name.")
    sys_id: str | None = Field(default=None, description="ServiceNow internal id (used for round-tripping).")

    class Config:
        extra = "ignore"


@router.post("/incident", response_model=L1AgentResponse)
async def post_incident(
    request: Request,
    x_matrix_signature: str | None = Header(default=None, alias="X-MATRIX-Signature"),
    db: OrmSession = Depends(get_db),
) -> L1AgentResponse:
    """Receive a ServiceNow incident, triage it through L1 Ops Agent,
    return the approval id for traceability."""
    raw_body = await request.body()

    # 1. HMAC validation (when configured)
    secret = settings.servicenow_webhook_secret
    if secret:
        if not x_matrix_signature:
            raise HTTPException(status_code=401, detail="Missing X-MATRIX-Signature.")
        expected = _hmac_sha256_b64(raw_body, secret)
        if not hmac.compare_digest(expected, x_matrix_signature):
            raise HTTPException(status_code=401, detail="HMAC signature mismatch.")

    # 2. Parse + map to TicketContext
    try:
        payload = ServiceNowIncident.model_validate_json(raw_body)
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Bad payload: {e}") from e
    ticket = _to_ticket_context(payload)

    # 3. Run L1 Ops Agent inline (same as /api/l1-agent/run)
    try:
        return run_l1_agent(L1AgentRequest(ticket=ticket), db)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:  # pragma: no cover — defensive
        raise HTTPException(
            status_code=502,
            detail=f"L1 Agent run failed: {e}",
        ) from e


# ── Helpers ──────────────────────────────────────────────────────────


def _hmac_sha256_b64(body: bytes, secret: str) -> str:
    digest = hmac.new(secret.encode("utf-8"), body, hashlib.sha256).digest()
    return base64.b64encode(digest).decode("ascii")


# ServiceNow's severity is a numeric string '1'..'4' (1=critical).
# Our TicketContext uses SEV1..SEV4 in the same direction.
_SEV_MAP: dict[str, str] = {
    "1": "SEV1", "2": "SEV2", "3": "SEV3", "4": "SEV4",
}


def _to_ticket_context(p: ServiceNowIncident) -> TicketContext:
    severity_raw = (p.severity or p.priority or "3").strip()
    severity = _SEV_MAP.get(severity_raw, "SEV3")
    title = p.short_description.strip() or f"Incident {p.number}"
    description = p.description.strip() or title
    # The "project" anchor is unknown from an inbound SN incident;
    # we use a sentinel that the inbox + L1 agent both tolerate.
    project_id = "servicenow"
    return TicketContext(
        ticket_id=p.number,
        project_id=project_id,
        title=title,
        description=description,
        severity=severity,
        assignee=(p.assigned_to or "unassigned").strip() or "unassigned",
        arch_node=p.cmdb_ci or None,
        history_summary=None,
    )
