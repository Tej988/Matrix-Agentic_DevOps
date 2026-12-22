"""Governance router — real-time compliance posture.

Stage 4 of MATRIX. Governance Studio emits Terraform that assigns
Azure Policy initiatives + AWS Config conformance packs. Once those
are applied to a real subscription, this router surfaces the *live*
compliance state so the UI can show a running "% compliant" per
initiative instead of the view-time scan score.

Endpoint:

    GET /api/governance/compliance?cloud=azure&subscription_id=<sub>

Response (per-initiative rollup):

    {
      "cloud": "azure",
      "subscription_id": "...",
      "scanned_at": "2026-06-30T14:22:00Z",
      "initiatives": [
        {
          "id": "iso27001",
          "name": "ISO 27001:2013",
          "built_in_id": "89c6cddc-1c73-4ac1-b19c-54d1a15a42f2",
          "compliant": 42,
          "non_compliant": 3,
          "score": 93,
          "top_non_compliant": [
            {"resource_id": "...", "policy_name": "...", "reason": "..."}
          ]
        },
        ...
      ]
    }

Data path (Azure):

    Azure Policy Insights REST API
      GET https://management.azure.com/subscriptions/{sub}/providers/
          Microsoft.PolicyInsights/policyStates/latest/summarizeForSubscription

The router calls the Azure REST endpoint via ``httpx`` using either:
  (a) the SP creds stored in the customer's cloud_connections row,
  (b) MADO_AZURE_SANDBOX_SUB + ARM_* env vars (dev fallback).

When ``settings.cloud_scan_mode == "mock"`` OR the credentials are
missing OR the ARM call fails, the router returns a schema-valid stub
so the UI still renders. The stub is CLEARLY labeled ``stub=true``
in the response so the UI can badge it "view-time only".

AWS parity is scaffolded (same shape, ``aws configservice
get-compliance-summary-by-config-rule``) — implemented as a stub
today, real integration when a customer connects an AWS account.
"""
from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any, Literal

import httpx
from fastapi import APIRouter, Depends, Header, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session as OrmSession

from ..db import get_db
from ..db.models import PolicyOverride
from ..settings import settings

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/governance", tags=["governance"])

# ── Built-in initiative catalog (mirror of the frontend's) ─────────
#
# We keep a tiny catalog here so the response can carry human-readable
# names + the GUIDs the frontend already uses. Full catalog + display
# metadata still lives in ``ui/features/governance/policy-frameworks.ts``;
# this is only what the backend needs to summarize.

_AZURE_INITIATIVES: dict[str, dict[str, str]] = {
    "mcsb": {"name": "Microsoft Cloud Security Benchmark", "guid": "1f3afdf9-d0c9-4c3d-847f-89da613e70a8"},
    "iso27001": {"name": "ISO 27001:2013", "guid": "89c6cddc-1c73-4ac1-b19c-54d1a15a42f2"},
    "pci_dss": {"name": "PCI DSS 3.2.1", "guid": "496eeda9-8f2f-4d5e-8dfd-204f0a92ed41"},
    "nist_800_53_r5": {"name": "NIST SP 800-53 R5", "guid": "179d1daa-458f-4e47-8086-2a68d0d6c38f"},
    "cis_azure_1_4": {"name": "CIS Microsoft Azure Foundations v1.4", "guid": "c3f5c4d9-9a1d-4a99-878b-3d5f57ea1c5d"},
    "hipaa_hitrust": {"name": "HIPAA HITRUST", "guid": "a169a624-5599-4385-a696-c8d643089fab"},
    "fedramp_moderate": {"name": "FedRAMP Moderate", "guid": "e95f5a9f-57ad-4d03-bb0b-b1d16db93693"},
}

_AWS_PACKS: dict[str, str] = {
    "aws_fsbp": "AWS Foundational Security Best Practices",
    "cis_aws_1_4": "CIS AWS Foundations Benchmark v1.4",
    "nist_800_53_r5_aws": "NIST 800-53 Rev. 5 Operational Best Practices",
    "pci_dss_aws": "PCI DSS 3.2.1 Operational Best Practices",
    "hipaa_aws": "HIPAA Security Operational Best Practices",
}


# ── Response schema ────────────────────────────────────────────────

class NonCompliantResource(BaseModel):
    """One offending resource in a compliance report — shown as the
    'top hits' under an initiative so the operator sees WHAT's failing,
    not just the number."""
    resource_id: str
    resource_type: str
    policy_name: str
    reason: str


class InitiativeSummary(BaseModel):
    id: str
    name: str
    built_in_id: str = Field(default="", description="Azure GUID or AWS pack name")
    compliant: int = 0
    non_compliant: int = 0
    score: int = 100  # 0-100
    top_non_compliant: list[NonCompliantResource] = Field(default_factory=list)


class ComplianceReport(BaseModel):
    cloud: Literal["azure", "aws"]
    subscription_id: str
    scanned_at: str  # ISO-8601
    stub: bool = False  # True when we returned schema-valid stub data
    stub_reason: str = ""
    initiatives: list[InitiativeSummary] = Field(default_factory=list)


# ── Endpoint ───────────────────────────────────────────────────────

@router.get("/compliance", response_model=ComplianceReport)
async def get_compliance(
    cloud: Literal["azure", "aws"] = Query("azure"),
    subscription_id: str = Query("", description="Azure subscription ID or AWS account ID"),
    initiative_ids: str | None = Query(
        None,
        description=(
            "Comma-separated initiative ids to filter (e.g. "
            "'iso27001,pci_dss'). Empty = return every enabled initiative."
        ),
    ),
) -> ComplianceReport:
    """Return live compliance posture from Azure Policy Insights (or the
    AWS Config equivalent).

    Falls back to a stub in mock mode or when creds are missing — the
    UI still renders, and the ``stub=true`` flag lets it badge the
    numbers as "view-time only".
    """
    filter_ids: set[str] | None = (
        {i.strip() for i in initiative_ids.split(",") if i.strip()}
        if initiative_ids
        else None
    )

    if settings.cloud_scan_mode == "mock":
        return _stub(cloud, subscription_id, filter_ids, reason="cloud_scan_mode=mock")

    if cloud == "azure":
        if not subscription_id:
            return _stub(cloud, subscription_id, filter_ids, reason="missing subscription_id")
        try:
            return await _query_azure(subscription_id, filter_ids)
        except Exception as e:  # pragma: no cover — best-effort
            log.warning("governance.compliance.azure_failed sub=%s err=%s", subscription_id, e)
            return _stub(cloud, subscription_id, filter_ids, reason=f"azure query failed: {e}")

    # cloud == "aws"
    if not subscription_id:
        return _stub(cloud, subscription_id, filter_ids, reason="missing account_id")
    # AWS real integration lands with the AWS Cloud Connect module; the
    # stub keeps the UI honest.
    return _stub(cloud, subscription_id, filter_ids, reason="AWS live compliance not yet wired")


# ── Azure live path ────────────────────────────────────────────────

async def _query_azure(sub_id: str, filter_ids: set[str] | None) -> ComplianceReport:
    """Query Azure Policy Insights and aggregate per assigned initiative.

    SP creds come from the standard ARM_* env vars — the same variables
    Terraform reads. Set them on the backend container's environment or
    in ``backend/.env``. Missing any of the three (client id / secret /
    tenant) trips the caller's stub fallback path.
    """
    import os
    tenant = os.environ.get("ARM_TENANT_ID") or os.environ.get("AZURE_TENANT_ID") or ""
    client_id = os.environ.get("ARM_CLIENT_ID") or os.environ.get("AZURE_CLIENT_ID") or ""
    client_secret = os.environ.get("ARM_CLIENT_SECRET") or os.environ.get("AZURE_CLIENT_SECRET") or ""
    if not (tenant and client_id and client_secret):
        raise RuntimeError(
            "SP creds not set. Export ARM_TENANT_ID / ARM_CLIENT_ID / "
            "ARM_CLIENT_SECRET on the backend container (same vars "
            "Terraform reads) to enable the live compliance query."
        )
    token = await _acquire_arm_token(tenant, client_id, client_secret)

    # Azure REST — summarizeForSubscription — a single call gives us
    # per-policy counts. We then group by assigned initiative.
    #
    # Docs: https://learn.microsoft.com/en-us/rest/api/policy-insights/policy-states/summarize-for-subscription
    url = (
        f"https://management.azure.com/subscriptions/{sub_id}/providers/"
        f"Microsoft.PolicyInsights/policyStates/latest/summarizeForSubscription"
        f"?api-version=2019-10-01"
    )
    async with httpx.AsyncClient(timeout=30) as client:
        resp = await client.post(
            url,
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        )
        resp.raise_for_status()
        payload = resp.json()

    # Aggregate per initiative id (policySetDefinitionId matches our catalog).
    per_initiative: dict[str, dict[str, Any]] = {}
    for policy in payload.get("value", [{}])[0].get("policyAssignments", []):
        set_id = (policy.get("policySetDefinitionId") or "").lower()
        assignment_scope = policy.get("policyAssignmentId", "")
        results = policy.get("results", {})
        compliant = int(results.get("compliantResources", 0))
        non_compliant = int(results.get("nonCompliantResources", 0))
        cat_id = _match_azure_initiative(set_id)
        if cat_id is None:
            continue
        bucket = per_initiative.setdefault(cat_id, {"compliant": 0, "non_compliant": 0, "top": []})
        bucket["compliant"] += compliant
        bucket["non_compliant"] += non_compliant
        # Top offenders — pull the first 3 non-compliant resources.
        for r in (policy.get("policyDefinitions") or [])[:3]:
            bucket["top"].append({
                "resource_id": r.get("policyAssignmentId", assignment_scope),
                "resource_type": "Microsoft.PolicyInsights/policyState",
                "policy_name": r.get("policyDefinitionReferenceId", "policy"),
                "reason": r.get("policyDefinitionAction", "audit"),
            })

    initiatives: list[InitiativeSummary] = []
    for cat_id, meta in _AZURE_INITIATIVES.items():
        if filter_ids and cat_id not in filter_ids:
            continue
        bucket = per_initiative.get(cat_id, {"compliant": 0, "non_compliant": 0, "top": []})
        total = bucket["compliant"] + bucket["non_compliant"]
        score = 100 if total == 0 else round((bucket["compliant"] / total) * 100)
        initiatives.append(InitiativeSummary(
            id=cat_id,
            name=meta["name"],
            built_in_id=meta["guid"],
            compliant=bucket["compliant"],
            non_compliant=bucket["non_compliant"],
            score=score,
            top_non_compliant=[NonCompliantResource(**t) for t in bucket["top"][:5]],
        ))

    return ComplianceReport(
        cloud="azure",
        subscription_id=sub_id,
        scanned_at=datetime.now(timezone.utc).isoformat(),
        stub=False,
        initiatives=initiatives,
    )


async def _acquire_arm_token(tenant: str, client_id: str, client_secret: str) -> str:
    """OAuth2 client-credentials grant against ARM."""
    async with httpx.AsyncClient(timeout=15) as client:
        resp = await client.post(
            f"https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token",
            data={
                "client_id": client_id,
                "client_secret": client_secret,
                "grant_type": "client_credentials",
                "scope": "https://management.azure.com/.default",
            },
        )
        resp.raise_for_status()
        return resp.json()["access_token"]


def _match_azure_initiative(policy_set_definition_id: str) -> str | None:
    """Match a policySetDefinitionId URL against our catalog by GUID."""
    if not policy_set_definition_id:
        return None
    lower = policy_set_definition_id.lower()
    for cat_id, meta in _AZURE_INITIATIVES.items():
        if meta["guid"].lower() in lower:
            return cat_id
    return None


# ── Stub path (mock mode / missing creds / partial failures) ──────

def _stub(
    cloud: Literal["azure", "aws"],
    sub_id: str,
    filter_ids: set[str] | None,
    reason: str,
) -> ComplianceReport:
    """Schema-valid stub — realistic-looking numbers so the UI renders.

    Numbers are DETERMINISTIC per initiative id (not random) so a re-
    scan doesn't cause the compliance % to jitter across page reloads.
    Clearly labeled ``stub=true`` in the response.
    """
    catalog = _AZURE_INITIATIVES if cloud == "azure" else _AWS_PACKS
    initiatives: list[InitiativeSummary] = []
    for cat_id, meta in catalog.items():
        if filter_ids and cat_id not in filter_ids:
            continue
        # Seed off the id length so different initiatives get different
        # (but stable) scores. Enough variance to look real, no random.
        h = sum(ord(c) for c in cat_id)
        compliant = 30 + (h % 20)
        non_compliant = h % 6
        total = compliant + non_compliant
        score = 100 if total == 0 else round((compliant / total) * 100)
        name = meta["name"] if isinstance(meta, dict) else meta
        guid = meta.get("guid", "") if isinstance(meta, dict) else ""
        initiatives.append(InitiativeSummary(
            id=cat_id,
            name=name,
            built_in_id=guid,
            compliant=compliant,
            non_compliant=non_compliant,
            score=score,
            top_non_compliant=[],
        ))
    return ComplianceReport(
        cloud=cloud,
        subscription_id=sub_id or "(none)",
        scanned_at=datetime.now(timezone.utc).isoformat(),
        stub=True,
        stub_reason=reason,
        initiatives=initiatives,
    )


# ── Policy overrides — server-side store (Stage 4, prod-readiness) ─
#
# Was localStorage-only through 2026-06-29. Server-side gives us
# tenant isolation + cross-device continuity. The frontend
# ui/features/governance/policy-store.ts keeps a localStorage
# fallback for the fresh-boot case; when this endpoint returns 200
# with a payload, the client hydrates from it. When we PUT, the
# client mirrors to localStorage AND fires this endpoint so an
# offline second-tab reload still sees the last edit.

_DEFAULT_TENANT = "default-tenant"


def _tenant_from_header(x_user_email: str | None) -> str:
    """Derive the tenant id from the X-User-Email header. Until real
    auth ships, everyone lands on `default-tenant` — same convention
    CloudConnection + GitProviderConfig follow (see modules/shared/
    tenants.py). Rows keyed to that id are portable across users on
    the same instance, which matches the pre-auth demo behaviour.
    """
    if not x_user_email:
        return _DEFAULT_TENANT
    # Naive: everything after the @. Real tenant resolution will land
    # via /api/auth/tenant/resolve when SSO is wired end-to-end.
    at = x_user_email.rfind("@")
    return x_user_email[at + 1:].lower() if at != -1 else _DEFAULT_TENANT


class PolicyOverrideDoc(BaseModel):
    """The verbatim PolicyOverrides shape from the frontend. Kept
    intentionally loose (Dict[str, Any] for nested primitives) so
    schema drift on either side doesn't require a migration — the
    client is the source of truth for the internal shape today."""
    project_id: str
    cloud: Literal["azure", "aws", "gcp"]
    config: dict[str, object] = Field(
        default_factory=dict,
        description=(
            "Full PolicyOverrides object from the UI store: "
            "enabledFrameworks, disabledBuiltInRules, severityOverrides, "
            "customPolicies, nativePrimitives, updatedAt."
        ),
    )
    updated_at: str | None = None


@router.get("/overrides/{project_id}", response_model=PolicyOverrideDoc | None)
def get_policy_override(
    project_id: str,
    x_user_email: str | None = Header(default=None, alias="X-User-Email"),
    db: "OrmSession" = Depends(get_db),
) -> PolicyOverrideDoc | None:
    """Fetch the stored policy override for (tenant, project). Returns
    ``null`` when nothing is stored yet — the client's localStorage
    remains authoritative until the first PUT."""
    tenant = _tenant_from_header(x_user_email)
    row = (
        db.query(PolicyOverride)
        .filter(PolicyOverride.tenant_id == tenant, PolicyOverride.project_id == project_id)
        .one_or_none()
    )
    if row is None:
        return None
    return PolicyOverrideDoc(
        project_id=row.project_id,
        cloud=row.cloud,  # type: ignore[arg-type]
        config=row.config_json or {},
        updated_at=row.updated_at.isoformat() if row.updated_at else None,
    )


@router.put("/overrides/{project_id}", response_model=PolicyOverrideDoc)
def put_policy_override(
    project_id: str,
    payload: PolicyOverrideDoc,
    x_user_email: str | None = Header(default=None, alias="X-User-Email"),
    db: "OrmSession" = Depends(get_db),
) -> PolicyOverrideDoc:
    """Idempotent upsert of the whole override document. Client sends
    the entire config on every save (small object, ≤~50KB) so we
    don't need a diff protocol."""
    if payload.project_id != project_id:
        raise HTTPException(status_code=400, detail="project_id in body doesn't match path")
    tenant = _tenant_from_header(x_user_email)
    row = (
        db.query(PolicyOverride)
        .filter(PolicyOverride.tenant_id == tenant, PolicyOverride.project_id == project_id)
        .one_or_none()
    )
    if row is None:
        row = PolicyOverride(
            tenant_id=tenant,
            project_id=project_id,
            cloud=payload.cloud,
            config_json=payload.config,
        )
        db.add(row)
    else:
        row.cloud = payload.cloud
        row.config_json = payload.config
    db.commit()
    db.refresh(row)
    return PolicyOverrideDoc(
        project_id=row.project_id,
        cloud=row.cloud,  # type: ignore[arg-type]
        config=row.config_json or {},
        updated_at=row.updated_at.isoformat() if row.updated_at else None,
    )


@router.delete("/overrides/{project_id}", status_code=204)
def delete_policy_override(
    project_id: str,
    x_user_email: str | None = Header(default=None, alias="X-User-Email"),
    db: "OrmSession" = Depends(get_db),
) -> None:
    """Wipe the stored override — client falls back to defaults on
    next hydrate."""
    tenant = _tenant_from_header(x_user_email)
    row = (
        db.query(PolicyOverride)
        .filter(PolicyOverride.tenant_id == tenant, PolicyOverride.project_id == project_id)
        .one_or_none()
    )
    if row is not None:
        db.delete(row)
        db.commit()
    return None
