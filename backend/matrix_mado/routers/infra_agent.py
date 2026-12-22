"""Infra Agent HTTP surface.

Endpoint:

    POST /api/infra-agent/run

Body: `InfraAgentRequest` (a `spec` OR an `architecture`, optional
`agent_run_id`, optional `skip_sandbox`).

Response: `InfraAgentResponse` (`approval_id` for navigation, the
generated `iac_bundle`, the `sandbox` result, and a one-line summary).

The agent itself runs the four-stage workflow (Detect → Assess →
Remediate → Verify) and emits an approval into the unified inbox at
`/api/approvals`.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session as OrmSession

from ..db import get_db
from ..modules.infra_agent import InfraAgentRequest, InfraAgentResponse, run_infra_agent
from ..modules.infra_agent.agent import run_push_to_git
from ..modules.infra_agent.schemas import PushToGitRequest, PushToGitResponse

router = APIRouter(prefix="/api/infra-agent", tags=["infra-agent"])


@router.post("/run", response_model=InfraAgentResponse)
def post_run(
    req: InfraAgentRequest,
    db: OrmSession = Depends(get_db),
) -> InfraAgentResponse:
    """Kick off an Infra Agent run.

    Returns 400 for bad input (e.g. both `spec` and `architecture`
    missing); 502 if a downstream LLM agent fails. The router does NOT
    block on the human approval — that surfaces in the Approval Inbox
    UI and the apply step waits for the queue to flip.
    """
    try:
        return run_infra_agent(req, db)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:  # pragma: no cover — defensive
        raise HTTPException(
            status_code=502,
            detail=f"Infra Agent run failed: {e}",
        ) from e


@router.post("/push-to-git", response_model=PushToGitResponse)
def post_push_to_git(
    req: PushToGitRequest,
    db: OrmSession = Depends(get_db),
) -> PushToGitResponse:
    """Queue a PR_DEPLOY approval (push the rendered IaCBundle to Git).

    Same up-front pipeline as ``/run`` (Detect → Assess → Remediate),
    but instead of running the sandbox + queueing a terraform apply,
    we stage a ``push to git`` approval row. The GitOpsExecutor only
    runs after the operator Approves in the Inbox; no Git mutation
    happens server-side until then.

    Returns 400 for bad input (both spec + architecture missing, or
    a Git provider that isn't configured).
    """
    try:
        return run_push_to_git(req, db)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:  # pragma: no cover — defensive
        raise HTTPException(
            status_code=502,
            detail=f"Push-to-git run failed: {e}",
        ) from e
