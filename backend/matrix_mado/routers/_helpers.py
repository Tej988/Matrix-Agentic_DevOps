"""Router-level helpers shared across modules.

Every agent endpoint has the same try/except envelope:
    - `ValueError` from the agent / Pydantic → 400 (caller's fault)
    - anything else (LLM down, JSON corrupt, etc.) → 502 (our fault)

`call_agent()` centralises that so each route stays a one-liner.

Also hosts `resolve_azure_creds()` — the shared cred resolver used
by the cost / governance / ownership routers so they all use the
same ladder (env vars → stored Cloud Connection → None) instead of
each rolling their own.
"""
from __future__ import annotations

import logging
import os
from collections.abc import Callable
from typing import TypeVar

import httpx
from fastapi import HTTPException
from pydantic import BaseModel

from ..llm import LLMUsage

log = logging.getLogger(__name__)
T = TypeVar("T", bound=BaseModel)


# ── Azure credential resolver ──────────────────────────────────────
#
# The cost/governance/ownership endpoints all need
# (tenant_id, client_id, client_secret) to hit ARM. Historically
# they each read from env vars — great for CI + platform-service
# deployments, useless when the customer configured their Azure SP
# via the Matrix Cloud Connect UI (encrypted in the DB, never
# surfaced to env).
#
# This helper unifies the ladder:
#   1. Env vars (ARM_TENANT_ID / ARM_CLIENT_ID / ARM_CLIENT_SECRET)
#      — respects the Terraform convention. Prefers env because it's
#      set explicitly by the operator when they want platform-wide
#      creds to override anything stored in the DB.
#   2. Fall back to a matching Cloud Connection (Azure SP with the
#      requested subscription id) — the natural home when the
#      customer only ever wants creds accessible to Matrix, not
#      leaked into the shell environment of the container.
#   3. Return None — caller falls back to stub responses.

def resolve_azure_creds(subscription_id: str = "") -> tuple[str, str, str] | None:
    """Resolve Azure SP credentials for the given subscription id.

    Returns (tenant_id, client_id, client_secret) or None. On None,
    the caller is expected to return a schema-valid stub response
    (the pattern every cost endpoint already follows)."""
    tenant = os.environ.get("ARM_TENANT_ID") or os.environ.get("AZURE_TENANT_ID") or ""
    client_id = os.environ.get("ARM_CLIENT_ID") or os.environ.get("AZURE_CLIENT_ID") or ""
    client_secret = os.environ.get("ARM_CLIENT_SECRET") or os.environ.get("AZURE_CLIENT_SECRET") or ""
    if tenant and client_id and client_secret:
        return (tenant, client_id, client_secret)

    # Cloud Connect fallback — decrypt matching Azure SP from the DB.
    # Imports scoped inside the function so this helper module boots
    # without the cloud_connect package on cold start (matters for
    # test-time isolation).
    try:
        from ..modules.cloud_connect import storage as cc_storage
        from ..modules.cloud_connect.schemas import AzureSpAuth
    except Exception as e:  # pragma: no cover
        log.info("resolve_azure_creds.cloud_connect_import_failed err=%s", e)
        return None

    # Hardcoded tenant matches the cloud_connect router's _tenant_id()
    # — until the identity bounded context lands, everything shares
    # "default-tenant".
    try:
        connections = cc_storage.list_connections("default-tenant")
    except Exception as e:  # pragma: no cover
        log.info("resolve_azure_creds.list_failed err=%s", e)
        return None

    sub_lower = subscription_id.lower().strip() if subscription_id else ""
    # First pass: exact sub-id match.
    for conn in connections:
        if not isinstance(conn.auth, AzureSpAuth):
            continue
        if sub_lower and conn.auth.subscription_id.lower() != sub_lower:
            continue
        return (conn.auth.tenant_id, conn.auth.client_id, conn.auth.client_secret)

    # Second pass: any working Azure SP (useful when the caller
    # passed an empty subscription_id — the endpoint stubs on empty
    # anyway but this keeps the door open for future callers).
    if not sub_lower:
        for conn in connections:
            if isinstance(conn.auth, AzureSpAuth):
                return (conn.auth.tenant_id, conn.auth.client_id, conn.auth.client_secret)

    return None


def call_agent(
    agent_func: Callable[..., tuple[T, LLMUsage]],
    /,
    *args,
    agent_label: str,
    **kwargs,
) -> tuple[T, LLMUsage]:
    """Run an agent function and convert exceptions into HTTPExceptions.

    `agent_label` shows up in the 502 detail so the UI can tell which
    specialist agent failed (e.g. "iac generation failed: …").
    """
    try:
        return agent_func(*args, **kwargs)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:
        raise HTTPException(
            status_code=502, detail=f"{agent_label} failed: {e}"
        ) from e


# ── ARM pagination ───────────────────────────────────────────────────
#
# Almost every ARM list endpoint (Resource Health, Alerts Management,
# Consumption, Resources, etc.) returns `{value: [...], nextLink: "…"}`
# and clips at ~200 items per page. Before this helper, the cost /
# observability routers only read page 1 — on subs with more than 200
# resources this looked like Matrix "missing" most of the sub.
#
# One helper, four callers. Follows nextLink until exhausted or the
# hard cap (defaults to 20 pages ≈ 4000 items) is hit. `client` is
# passed in so callers reuse their existing httpx session + token.

async def paginate_arm(
    client: httpx.AsyncClient,
    url: str,
    headers: dict[str, str],
    *,
    max_pages: int = 20,
) -> list[dict]:
    """Follow `nextLink` on an ARM list response and concatenate `value` arrays.

    Non-2xx on any page short-circuits — caller sees whatever we
    collected up to that point instead of an exception, matching the
    "graceful degrade" convention the cost routers already use."""
    out: list[dict] = []
    next_url: str | None = url
    for _ in range(max_pages):
        if not next_url:
            break
        resp = await client.get(next_url, headers=headers)
        if not resp.is_success:
            break
        body = resp.json() if resp.content else {}
        out.extend(body.get("value", []) or [])
        next_url = body.get("nextLink") or None
    return out
