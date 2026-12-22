"""Infra observability — health, metrics, alerts, insights.

The "look at your infra and file actions" module. Same DRY shape as
`cost_insights.py`:

  • Data-plane GETs (health / alerts / rules / activity) pull directly
    from Azure Monitor + Resource Health + Alerts Management.
  • POST /insights/rank composes the reports the browser has already
    fetched into ranked findings (no Azure re-fetch, avoids the same
    ~5 req/s throttle we hit on Cost Management).
  • POST /insights/apply files a FinOps-style approval — the diff is
    the Terraform for the alert rule the operator agreed to create /
    tune / delete. Security Agent gates before the executor picks it up.

Log Analytics is autodetected: if the sub has at least one workspace,
we surface a `workspace_available` flag on the health response so the
UI can badge it. Deep KQL panels land in Phase 2.

Endpoints:

  GET  /api/observability/health              per-resource resource-health rollup
  GET  /api/observability/alerts              active alerts (last 24 h)
  GET  /api/observability/rules               configured alert rules
  GET  /api/observability/activity            significant recent events
  GET  /api/observability/workspaces          Log Analytics workspaces present in sub
  GET  /api/observability/metrics             one-shot metrics for a resource id
  POST /api/observability/insights/rank       rank pre-fetched reports into findings
  POST /api/observability/insights/apply      file approval with alert-rule diff
"""
from __future__ import annotations

import asyncio
import hashlib
import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session as OrmSession

from ..db import get_db
from ..modules.approvals import ApprovalOut, create_approval
from ..modules.approvals.storage import to_out
from ._helpers import resolve_azure_creds, paginate_arm

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/observability", tags=["observability"])

Cloud = Literal["azure", "aws"]
Severity = Literal["Sev0", "Sev1", "Sev2", "Sev3", "Sev4"]
AvailabilityState = Literal["Available", "Unavailable", "Degraded", "Unknown"]
InsightKind = Literal[
    "missing_alert_coverage",
    "alert_fatigue",
    "stale_alert_rule",
    "degraded_resource",
    # Cross-resource findings — one card names a whole logical service
    # (grouped via `resource.service`) and lists every affected resource.
    "service_correlation",
]
InsightSeverity = Literal["low", "medium", "high"]


# ── Response schemas ─────────────────────────────────────────────────

HealthSource = Literal["resource_health", "provisioning", "power_state", "none"]


class ResourceHealth(BaseModel):
    resource_id: str
    resource_name: str
    resource_type: str
    availability_state: AvailabilityState = "Unknown"
    summary: str = ""
    reason: str = ""
    occurred_at: str = ""
    # ARM `provisioningState` — deploy-time state, NOT runtime health.
    # "Succeeded" means the ARM template applied cleanly; it does NOT
    # guarantee the resource is currently functional. A VM can be
    # "Succeeded" and corrupted / stopped / unreachable.
    provisioning_state: str = ""
    # VM-only: `powerState` from `?$expand=powerState`. Real runtime
    # signal (`running` / `stopped` / `deallocated` / etc.). Empty
    # string for non-VM resource types or when the SP can't read it.
    power_state: str = ""
    # WHERE the availability_state came from — drives the UI chip so
    # the operator can tell "Azure authoritatively said so" from
    # "we inferred it from provisioningState (weak signal)".
    #   * "resource_health" — Azure Resource Health API said so directly (trustworthy)
    #   * "power_state"     — VM powerState=running (real runtime signal, VM-only)
    #   * "provisioning"    — inferred from provisioningState=Succeeded (weak)
    #   * "none"            — no signal at all → state is Unknown
    health_source: HealthSource = "none"
    # Whether Matrix (or Terraform in general) provisioned this
    # resource — used by the insights Apply flow to pick between
    # GitOps-PR and direct-ARM modes.
    managed_by_matrix: bool = False
    # Whether Azure Monitor emits metrics for this resource type at
    # all — sourced from RESOURCE_INTEL. Frontend uses this to hide
    # metrics-grid cards that would always show "No metrics" (e.g.
    # DevOps org accounts, alert-rule resources, public IPs).
    supports_metrics: bool = True
    # Human-readable type name from RESOURCE_INTEL ("Virtual Machine"
    # instead of "Microsoft.Compute/virtualMachines"). Falls back to
    # the raw ARM type when the registry doesn't have an entry.
    display_type: str = ""
    # Service-topology signal — the name of the logical service this
    # resource belongs to. Read from tags (`service` / `matrix_service`
    # / `app`, first non-empty wins). Falls back to the RG name when
    # untagged, since RGs are almost always services in practice.
    # Used by `_gen_service_correlation` to group resources for
    # service-level findings ("Payments Platform is bottlenecked...").
    service: str = ""


class HealthReport(BaseModel):
    cloud: Cloud
    subscription_id: str
    scanned_at: str
    stub: bool = False
    stub_reason: str = ""
    counts: dict[AvailabilityState, int] = Field(default_factory=dict)
    resources: list[ResourceHealth] = Field(default_factory=list)
    workspace_available: bool = False
    workspace_id: str | None = None


class ActiveAlert(BaseModel):
    id: str
    name: str
    severity: Severity = "Sev4"
    state: str = "New"
    target_resource: str = ""
    fired_at: str = ""
    description: str = ""


class AlertsReport(BaseModel):
    cloud: Cloud
    subscription_id: str
    scanned_at: str
    stub: bool = False
    stub_reason: str = ""
    firing: list[ActiveAlert] = Field(default_factory=list)
    counts_by_severity: dict[Severity, int] = Field(default_factory=dict)


class AlertRule(BaseModel):
    id: str
    name: str
    kind: str                       # "metric" | "activity" | "scheduled_query"
    enabled: bool = True
    severity: Severity = "Sev4"
    target_resource_ids: list[str] = Field(default_factory=list)
    condition_summary: str = ""
    fired_last_24h: int = 0         # zero when we don't have alerts data to join


class RulesReport(BaseModel):
    cloud: Cloud
    subscription_id: str
    scanned_at: str
    stub: bool = False
    stub_reason: str = ""
    rules: list[AlertRule] = Field(default_factory=list)


class ActivityEvent(BaseModel):
    timestamp: str
    caller: str = ""
    operation: str = ""
    resource_id: str = ""
    status: str = "Succeeded"       # Succeeded | Failed | Started
    level: str = "Informational"    # Informational | Warning | Error | Critical


class ActivityReport(BaseModel):
    cloud: Cloud
    subscription_id: str
    scanned_at: str
    stub: bool = False
    stub_reason: str = ""
    events: list[ActivityEvent] = Field(default_factory=list)


class WorkspaceInfo(BaseModel):
    id: str
    name: str
    location: str
    sku: str = ""
    retention_days: int = 30


class WorkspacesReport(BaseModel):
    cloud: Cloud
    subscription_id: str
    scanned_at: str
    stub: bool = False
    stub_reason: str = ""
    workspaces: list[WorkspaceInfo] = Field(default_factory=list)


class MetricPoint(BaseModel):
    time: str
    value: float


class MetricSeries(BaseModel):
    metric: str
    unit: str = ""
    aggregation: str = "Average"
    points: list[MetricPoint] = Field(default_factory=list)


class MetricsResponse(BaseModel):
    resource_id: str
    scanned_at: str
    stub: bool = False
    stub_reason: str = ""
    series: list[MetricSeries] = Field(default_factory=list)
    # Metric names we asked Azure Monitor for. Surfaced so the UI can
    # tell the operator "we looked for X, Y, Z" when the response is
    # empty — helps distinguish "wrong metric names for this resource
    # SKU" from "resource is stopped" from "SP lacks Reader".
    attempted_metrics: list[str] = Field(default_factory=list)
    # Best-effort explanation when `series` is empty. One of:
    #   * "empty"      — Azure returned 200 but no datapoints (resource
    #                    likely stopped / no traffic in window / wrong
    #                    metric names for this SKU)
    #   * "forbidden"  — 403 (SP lacks Microsoft.Insights/metrics/read)
    #   * "not_found"  — 404 (resource id doesn't exist or was deleted)
    #   * "azure_error"— any other non-2xx
    #   * ""           — response had data, no reason to surface
    empty_reason: str = ""


InsightSource = Literal["static", "ai"]


class ObservabilityInsight(BaseModel):
    """Ranked finding surfaced on the Observability tab. Same shape as
    `Insight` in cost_insights — kept parallel so the frontend can
    reuse the InsightCard component 1:1."""
    id: str
    kind: InsightKind
    severity: InsightSeverity
    title: str
    why: str
    how: str
    # Optional third narrative line — populated by the AI analyzer,
    # empty for static-registry insights. Frontend renders it as a
    # bold "Impact:" bullet when present.
    impact: str = ""
    resource_ids: list[str] = Field(default_factory=list)
    resource_names: list[str] = Field(default_factory=list)
    evidence: list[str] = Field(default_factory=list)
    proposed_diff: str = ""
    action_type: str = "observability.propose_change"
    # Whether the finding came from the static registry or the LLM
    # analyzer. Drives the "AI-analyzed" badge on cards so operators
    # can tell templated recommendations from generated ones.
    source: InsightSource = "static"
    # Whether the resource(s) this insight targets were provisioned
    # via Matrix / Terraform. Drives the Apply-mode picker on the
    # frontend: `True` → default to GitOps-PR (edit the TF); `False`
    # → default to direct-ARM (Azure CLI commands the executor runs
    # after approval). Empty resource list defaults to `True` since
    # subscription-scoped changes (like budget alerts) are inherently
    # TF-shaped.
    managed_by_matrix: bool = True
    # Optional companion diff for the direct-ARM path — Azure CLI
    # commands the executor runs when the operator picks "Direct ARM"
    # instead of "GitOps PR". Falls back to a note if we don't have a
    # canned command for this action type.
    direct_command: str = ""


class InsightsReport(BaseModel):
    cloud: Cloud
    subscription_id: str
    scanned_at: str
    stub: bool = False
    stub_reason: str = ""
    insights: list[ObservabilityInsight] = Field(default_factory=list)


class RankRequest(BaseModel):
    """Frontend POSTs its already-fetched reports so we compose insights
    without a second round-trip to Azure (Cost Management taught us
    the throttling lesson)."""
    cloud: Cloud = "azure"
    subscription_id: str = ""
    health: dict[str, Any] | None = None
    alerts: dict[str, Any] | None = None
    rules: dict[str, Any] | None = None
    activity: dict[str, Any] | None = None


ApplyMode = Literal["terraform", "direct"]


class ApplyInsightRequest(BaseModel):
    insight: ObservabilityInsight
    subscription_id: str = ""
    architecture_id: str | None = None
    project_id: str | None = None
    # "terraform" → file a GitOps PR with the proposed_diff body.
    # "direct"    → file an approval whose body is the direct_command
    #               (az CLI). Executor runs it after approval instead
    #               of opening a PR. Same Security Agent gate either way.
    mode: ApplyMode = "terraform"


# ── ARM auth (shared with cost_*) ────────────────────────────────────

async def _acquire_arm_token(tenant: str, client_id: str, client_secret: str) -> str:
    async with httpx.AsyncClient(timeout=15) as client:
        resp = await client.post(
            f"https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token",
            data={
                "client_id": client_id, "client_secret": client_secret,
                "grant_type": "client_credentials",
                "scope": "https://management.azure.com/.default",
            },
        )
        resp.raise_for_status()
        return resp.json()["access_token"]


def _f(v: Any) -> float:
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


# ── /health ──────────────────────────────────────────────────────────

@router.get("/health", response_model=HealthReport)
async def get_health(
    subscription_id: str = Query(""),
    cloud: Cloud = Query("azure"),
) -> HealthReport:
    """Per-resource Resource Health rollup. Also probes for a Log
    Analytics workspace on the sub so the UI can surface a badge."""
    if not subscription_id or cloud != "azure":
        return _health_stub(subscription_id, cloud, "missing subscription_id or AWS not yet supported")
    creds = resolve_azure_creds(subscription_id)
    if creds is None:
        return _health_stub(subscription_id, cloud, "no Azure SP creds — set env vars or add a Cloud Connection")
    tenant, cid, csec = creds
    try:
        token = await _acquire_arm_token(tenant, cid, csec)
        return await _query_azure_health(subscription_id, token)
    except Exception as e:  # pragma: no cover
        log.warning("observability.health.failed sub=%s err=%s", subscription_id, e)
        return _health_stub(subscription_id, cloud, f"azure query failed: {e}")


async def _query_azure_health(sub_id: str, token: str) -> HealthReport:
    """Full resource-health rollup with three data sources merged:

    1. Resource Health `availabilityStatuses` — the authoritative
       per-resource state (Available / Degraded / Unavailable).
    2. **ARM resource inventory** — every resource visible to the SP.
       Resources without a health entry surface as `Unknown` instead
       of silently disappearing. Portal's "All resources" uses this
       same API.
    3. Log Analytics workspace probe — cheap co-fetch to badge the
       KQL tier as available.

    All three run in parallel + paginate via `paginate_arm`.
    """
    headers = {"Authorization": f"Bearer {token}"}
    health_url = (
        f"https://management.azure.com/subscriptions/{sub_id}/providers/"
        "Microsoft.ResourceHealth/availabilityStatuses"
        "?api-version=2023-07-01-preview"
    )
    # `$expand=provisioningState,powerState` — both are officially
    # supported. provisioningState is a deploy-time signal (weak);
    # powerState is a real runtime signal for VMs only (`running` /
    # `stopped` / `deallocated`). Together they let us tell "provisioned
    # via ARM" from "actually alive right now" — critical because a
    # VM can be Succeeded but corrupted / stopped / unreachable.
    inventory_url = (
        f"https://management.azure.com/subscriptions/{sub_id}/resources"
        "?api-version=2022-09-01&$expand=provisioningState,powerState"
    )
    ws_url = (
        f"https://management.azure.com/subscriptions/{sub_id}/providers/"
        "Microsoft.OperationalInsights/workspaces?api-version=2022-10-01"
    )
    async with httpx.AsyncClient(timeout=60) as client:
        health_items, inventory_items, ws_items = await asyncio.gather(
            paginate_arm(client, health_url, headers),
            paginate_arm(client, inventory_url, headers),
            paginate_arm(client, ws_url, headers, max_pages=2),
            return_exceptions=True,
        )

    # Health first — build a lookup keyed by lowercased resource id.
    # `health_source="resource_health"` because these came straight
    # from Azure's Resource Health API — the authoritative signal.
    health_by_rid: dict[str, ResourceHealth] = {}
    if isinstance(health_items, list):
        for item in health_items:
            props = item.get("properties", {}) or {}
            state = _clamp_state(str(props.get("availabilityState", "Unknown")))
            status_id = str(item.get("id", ""))
            rid = status_id.split("/providers/Microsoft.ResourceHealth/", 1)[0]
            if not rid:
                continue
            rname = rid.rsplit("/", 1)[-1]
            health_by_rid[rid.lower()] = ResourceHealth(
                resource_id=rid,
                resource_name=rname,
                resource_type=_resource_type_from_id(rid),
                availability_state=state,
                summary=str(props.get("summary", ""))[:200],
                reason=str(props.get("reasonType", ""))[:80],
                occurred_at=str(props.get("occurredTime", "")),
                health_source="resource_health",
            )

    # Inventory pass — three-tier classification per resource:
    #   1. If Resource Health said something → trust it (health_source=resource_health)
    #   2. Else if VM with powerState=running → real runtime signal (health_source=power_state)
    #   3. Else if provisioningState=Succeeded → WEAK signal (health_source=provisioning)
    #      — resource is deployed but we can't confirm it's actually
    #      functional. Summary copy is honest about that limit.
    #   4. Else → Unknown (health_source=none)
    resources: list[ResourceHealth] = []
    if isinstance(inventory_items, list):
        for item in inventory_items:
            rid = str(item.get("id", ""))
            if not rid:
                continue
            prov_state = str(item.get("provisioningState", "") or "")
            power_state = _extract_power_state(item)
            tags = item.get("tags") or {}
            managed = _is_managed_by_matrix(tags)
            service = _service_of(tags, _rg_name_from_id(rid))
            existing = health_by_rid.pop(rid.lower(), None)
            if existing is not None:
                # Enrich the authoritative row with inventory-side data.
                # Do NOT reclassify Available/Degraded/Unavailable — Azure
                # already spoke. Only Unknown can be lifted, and even then
                # with a weaker health_source label.
                state = existing.availability_state
                source: HealthSource = existing.health_source
                summary = existing.summary
                if state == "Unknown":
                    lifted = _lift_from_arm(prov_state, power_state)
                    if lifted is not None:
                        state, source, summary = lifted
                # Enrich with intelligence-registry data — human display
                # name + whether the type emits metrics at all.
                rtype_existing = existing.resource_type
                resources.append(existing.model_copy(update={
                    "availability_state": state,
                    "health_source": source,
                    "summary": summary,
                    "provisioning_state": prov_state,
                    "power_state": power_state,
                    "managed_by_matrix": managed,
                    "supports_metrics": _supports_metrics(rtype_existing),
                    "display_type": _display_type_for(rtype_existing),
                    "service": service,
                }))
                continue
            # No Resource Health entry at all — synthesize a row using
            # the ARM signals we have.
            lifted = _lift_from_arm(prov_state, power_state)
            state, source, summary = lifted or ("Unknown", "none",
                "No signal — Azure Resource Health doesn't emit for this type "
                "and ARM didn't return a provisioning state.")
            rtype = str(item.get("type", _resource_type_from_id(rid)))
            resources.append(ResourceHealth(
                resource_id=rid,
                resource_name=str(item.get("name", rid.rsplit("/", 1)[-1])),
                resource_type=rtype,
                availability_state=state,
                summary=summary,
                reason="",
                occurred_at="",
                provisioning_state=prov_state,
                power_state=power_state,
                health_source=source,
                managed_by_matrix=managed,
                supports_metrics=_supports_metrics(rtype),
                display_type=_display_type_for(rtype),
                service=service,
            ))
    # Anything still in the health lookup didn't show up in inventory
    # (rare — usually sub-scoped or classic-mode resources). Backfill
    # intel fields so downstream doesn't see None display_type.
    for row in health_by_rid.values():
        resources.append(row.model_copy(update={
            "supports_metrics": _supports_metrics(row.resource_type),
            "display_type": _display_type_for(row.resource_type),
            # No tags to read for this row (inventory didn't return it),
            # so fall back to the RG name straight from the id.
            "service": _rg_name_from_id(row.resource_id),
        }))

    counts: dict[AvailabilityState, int] = {"Available": 0, "Unavailable": 0, "Degraded": 0, "Unknown": 0}
    for r in resources:
        counts[r.availability_state] = counts.get(r.availability_state, 0) + 1

    workspace_available = False
    workspace_id: str | None = None
    if isinstance(ws_items, list) and ws_items:
        workspace_available = True
        workspace_id = str(ws_items[0].get("id", "")) or None

    return HealthReport(
        cloud="azure",
        subscription_id=sub_id,
        scanned_at=datetime.now(timezone.utc).isoformat(),
        stub=False,
        counts=counts,
        resources=resources,
        workspace_available=workspace_available,
        workspace_id=workspace_id,
    )


def _clamp_state(raw: str) -> AvailabilityState:
    return raw if raw in ("Available", "Unavailable", "Degraded", "Unknown") else "Unknown"


def _extract_power_state(inventory_item: dict) -> str:
    """Pull the VM `powerState` out of a `?$expand=powerState` inventory
    row. ARM returns it in one of two shapes depending on age:
      • `{"powerState": "PowerState/running"}`   (older schema)
      • `{"properties": {"instanceView": {"statuses": [{"code": "PowerState/running"}]}}}`
    We check both and normalise to the trailing token ("running" /
    "stopped" / "deallocated" / ...). Empty string when not a VM or
    the SP couldn't read it."""
    raw = inventory_item.get("powerState")
    if isinstance(raw, str) and raw:
        return raw.rsplit("/", 1)[-1].lower()
    statuses = ((inventory_item.get("properties") or {})
                .get("instanceView", {}) or {}).get("statuses", []) or []
    for s in statuses:
        code = str(s.get("code", ""))
        if code.startswith("PowerState/"):
            return code.rsplit("/", 1)[-1].lower()
    return ""


# Explicit summary strings — kept as constants so every occurrence of
# "we inferred this weakly" reads identically across the UI.
_SUMMARY_POWER_RUNNING = (
    "Confirmed running — VM powerState reports the resource is on and "
    "responding to ARM. Real runtime signal, not a deploy-time inference."
)
_SUMMARY_PROVISIONED = (
    "Provisioned via ARM (provisioningState=Succeeded) but no live "
    "Resource Health signal. This does NOT guarantee the resource is "
    "actually functional — a Succeeded deployment can still be "
    "corrupted / mis-configured / stopped. Drill in to verify with metrics."
)


def _lift_from_arm(
    prov_state: str, power_state: str,
) -> tuple[AvailabilityState, HealthSource, str] | None:
    """Try to derive an availability state from ARM control-plane
    signals when Resource Health didn't emit. Returns
    (state, source, summary) or None when there's nothing to lift on.

    Order of confidence:
      1. VM `powerState=running` → real runtime signal, mark Available
         with source=power_state.
      2. VM `powerState` in {stopped, deallocated, starting, stopping,
         unknown} → keep Unknown; provisioningState is irrelevant when
         we know the VM isn't actually on.
      3. Any resource with `provisioningState=Succeeded` → Available
         with source=provisioning (WEAK — the honest summary tells the
         operator this doesn't imply runtime health).
    """
    if power_state:
        if power_state == "running":
            return ("Available", "power_state", _SUMMARY_POWER_RUNNING)
        # VM has an explicit non-running powerState — Unknown is the
        # honest state. Don't upgrade via provisioningState here.
        return None
    if prov_state == "Succeeded":
        return ("Available", "provisioning", _SUMMARY_PROVISIONED)
    return None


# Tag keys that indicate a resource was provisioned via Matrix (or
# via any Terraform pipeline — we treat "Terraform-shaped" and
# "Matrix-shaped" as one bucket for the Apply-mode picker). Case-
# insensitive match on the key OR the value.
_MATRIX_TAG_KEYS = ("managed_by", "provisioner", "created_by", "iac")
_MATRIX_TAG_VALUES = ("matrix", "terraform", "tofu", "mado")


def _service_of(tags: dict[str, str] | dict | None, rg_name: str = "") -> str:
    """Return the logical service this resource belongs to.

    Reads (in priority order) `service`, `matrix_service`, `app` tags.
    First non-empty wins. Falls back to the RG name when nothing is
    tagged — RGs are almost always services in practice. Empty string
    only when we have neither tags nor an RG (sub-scoped resources).

    Case-insensitive on the tag KEY only — values keep their case so
    "Payments-Platform" and "payments-platform" surface as two
    different services (they usually are, deliberately)."""
    if tags:
        for k, v in tags.items():
            if not isinstance(k, str) or not isinstance(v, str):
                continue
            if k.lower() in ("service", "matrix_service", "app") and v.strip():
                return v.strip()
    return (rg_name or "").strip()


def _is_managed_by_matrix(tags: dict[str, str] | dict | None) -> bool:
    """`True` when the resource carries a `managed_by=matrix|terraform`
    (or equivalent) tag. Used to pick between GitOps-PR and direct-ARM
    Apply modes on observability insights — a manually-created VM
    can't be fixed via a Terraform diff PR."""
    if not tags:
        return False
    for k, v in tags.items():
        if not isinstance(k, str) or not isinstance(v, str):
            continue
        if k.lower() in _MATRIX_TAG_KEYS and v.lower() in _MATRIX_TAG_VALUES:
            return True
    return False


def _resource_type_from_id(rid: str) -> str:
    """`/subscriptions/../providers/Microsoft.X/typeA/name` → `Microsoft.X/typeA`."""
    parts = rid.split("/providers/", 1)
    if len(parts) < 2:
        return ""
    tail = parts[1]
    segs = tail.split("/")
    if len(segs) >= 2:
        return f"{segs[0]}/{segs[1]}"
    return tail


def _health_stub(sub_id: str, cloud: Cloud, reason: str) -> HealthReport:
    seed = sum(ord(c) for c in (sub_id or "matrix")) or 42
    return HealthReport(
        cloud=cloud,
        subscription_id=sub_id or "(none)",
        scanned_at=datetime.now(timezone.utc).isoformat(),
        stub=True,
        stub_reason=reason,
        counts={
            "Available": 12 + (seed % 8),
            "Unavailable": 0,
            "Degraded": 1 if seed % 3 == 0 else 0,
            "Unknown": 2,
        },
        resources=[
            ResourceHealth(
                resource_id="/subs/stub/rg-demo/providers/Microsoft.Compute/virtualMachines/vm-demo",
                resource_name="vm-demo",
                resource_type="Microsoft.Compute/virtualMachines",
                availability_state="Degraded" if seed % 3 == 0 else "Available",
                summary="Stub — connect a subscription to see real Resource Health.",
                reason="Unplanned",
                occurred_at=datetime.now(timezone.utc).isoformat(),
            ),
        ],
    )


# ── /alerts ──────────────────────────────────────────────────────────

@router.get("/alerts", response_model=AlertsReport)
async def get_alerts(
    subscription_id: str = Query(""),
    cloud: Cloud = Query("azure"),
    hours: int = Query(24, ge=1, le=168),
) -> AlertsReport:
    """Active alerts fired within the last `hours`. Uses Alerts
    Management preview API (widely available). Fires are grouped by
    severity so the UI can render a sev-histogram tile."""
    if not subscription_id or cloud != "azure":
        return _alerts_stub(subscription_id, cloud, "missing subscription_id or AWS not yet supported")
    creds = resolve_azure_creds(subscription_id)
    if creds is None:
        return _alerts_stub(subscription_id, cloud, "no Azure SP creds")
    tenant, cid, csec = creds
    try:
        token = await _acquire_arm_token(tenant, cid, csec)
        return await _query_azure_alerts(subscription_id, token, hours)
    except Exception as e:  # pragma: no cover
        log.warning("observability.alerts.failed sub=%s err=%s", subscription_id, e)
        return _alerts_stub(subscription_id, cloud, f"azure query failed: {e}")


async def _query_azure_alerts(sub_id: str, token: str, hours: int) -> AlertsReport:
    headers = {"Authorization": f"Bearer {token}"}
    url = (
        f"https://management.azure.com/subscriptions/{sub_id}/providers/"
        "Microsoft.AlertsManagement/alerts"
        f"?api-version=2019-05-05-preview&timeRange={_hours_to_range(hours)}"
    )
    async with httpx.AsyncClient(timeout=45) as client:
        items = await paginate_arm(client, url, headers)
    firing: list[ActiveAlert] = []
    counts: dict[Severity, int] = {"Sev0": 0, "Sev1": 0, "Sev2": 0, "Sev3": 0, "Sev4": 0}
    for item in items:
        props = item.get("properties", {}) or {}
        essentials = props.get("essentials", {}) or {}
        sev_raw = str(essentials.get("severity", "Sev4"))
        sev: Severity = sev_raw if sev_raw in counts else "Sev4"
        counts[sev] = counts.get(sev, 0) + 1
        firing.append(ActiveAlert(
            id=str(item.get("id", "")),
            name=str(item.get("name", "(unnamed)")),
            severity=sev,
            state=str(essentials.get("alertState", "New")),
            target_resource=str(essentials.get("targetResource", "")),
            fired_at=str(essentials.get("startDateTime", "")),
            description=str(essentials.get("description", ""))[:200],
        ))
    return AlertsReport(
        cloud="azure",
        subscription_id=sub_id,
        scanned_at=datetime.now(timezone.utc).isoformat(),
        stub=False,
        firing=firing,
        counts_by_severity=counts,
    )


def _hours_to_range(hours: int) -> str:
    """AlertsManagement API only takes a fixed enum for timeRange."""
    if hours <= 1: return "1h"
    if hours <= 24: return "1d"
    if hours <= 24 * 7: return "7d"
    return "30d"


def _alerts_stub(sub_id: str, cloud: Cloud, reason: str) -> AlertsReport:
    seed = sum(ord(c) for c in (sub_id or "matrix")) or 42
    stub_firing: list[ActiveAlert] = []
    counts: dict[Severity, int] = {"Sev0": 0, "Sev1": 0, "Sev2": 0, "Sev3": 0, "Sev4": 0}
    if seed % 4 == 0:
        stub_firing.append(ActiveAlert(
            id="/subs/stub/alerts/1",
            name="CPU > 90% on vm-demo",
            severity="Sev2",
            state="New",
            target_resource="/subs/stub/rg-demo/providers/Microsoft.Compute/virtualMachines/vm-demo",
            fired_at=datetime.now(timezone.utc).isoformat(),
            description="Stub — connect a subscription to see real alerts.",
        ))
        counts["Sev2"] = 1
    return AlertsReport(
        cloud=cloud,
        subscription_id=sub_id or "(none)",
        scanned_at=datetime.now(timezone.utc).isoformat(),
        stub=True,
        stub_reason=reason,
        firing=stub_firing,
        counts_by_severity=counts,
    )


# ── /rules ───────────────────────────────────────────────────────────

@router.get("/rules", response_model=RulesReport)
async def get_rules(
    subscription_id: str = Query(""),
    cloud: Cloud = Query("azure"),
) -> RulesReport:
    """Configured alert rules (metric + activity + scheduled-query).
    We flatten the three kinds into one list — the UI only cares about
    the target resource + fire frequency, not the wire schema."""
    if not subscription_id or cloud != "azure":
        return _rules_stub(subscription_id, cloud, "missing subscription_id or AWS not yet supported")
    creds = resolve_azure_creds(subscription_id)
    if creds is None:
        return _rules_stub(subscription_id, cloud, "no Azure SP creds")
    tenant, cid, csec = creds
    try:
        token = await _acquire_arm_token(tenant, cid, csec)
        return await _query_azure_rules(subscription_id, token)
    except Exception as e:  # pragma: no cover
        log.warning("observability.rules.failed sub=%s err=%s", subscription_id, e)
        return _rules_stub(subscription_id, cloud, f"azure query failed: {e}")


async def _query_azure_rules(sub_id: str, token: str) -> RulesReport:
    headers = {"Authorization": f"Bearer {token}"}
    metric_url = (
        f"https://management.azure.com/subscriptions/{sub_id}/providers/"
        "Microsoft.Insights/metricAlerts?api-version=2018-03-01"
    )
    activity_url = (
        f"https://management.azure.com/subscriptions/{sub_id}/providers/"
        "Microsoft.Insights/activityLogAlerts?api-version=2020-10-01"
    )
    query_url = (
        f"https://management.azure.com/subscriptions/{sub_id}/providers/"
        "Microsoft.Insights/scheduledQueryRules?api-version=2023-03-15-preview"
    )
    async with httpx.AsyncClient(timeout=45) as client:
        items_m, items_a, items_q = await asyncio.gather(
            paginate_arm(client, metric_url, headers),
            paginate_arm(client, activity_url, headers),
            paginate_arm(client, query_url, headers),
            return_exceptions=True,
        )

    rules: list[AlertRule] = []
    if isinstance(items_m, list):
        for item in items_m:
            props = item.get("properties", {}) or {}
            rules.append(AlertRule(
                id=str(item.get("id", "")),
                name=str(item.get("name", "(unnamed)")),
                kind="metric",
                enabled=bool(props.get("enabled", True)),
                severity=_normalise_severity(props.get("severity")),
                target_resource_ids=[str(s) for s in (props.get("scopes") or [])],
                condition_summary=_summarise_metric_condition(props.get("criteria")),
            ))
    if isinstance(items_a, list):
        for item in items_a:
            props = item.get("properties", {}) or {}
            rules.append(AlertRule(
                id=str(item.get("id", "")),
                name=str(item.get("name", "(unnamed)")),
                kind="activity",
                enabled=bool(props.get("enabled", True)),
                severity="Sev3",
                target_resource_ids=[str(s) for s in (props.get("scopes") or [])],
                condition_summary="ActivityLog: " + str((props.get("condition") or {}).get("allOf", ""))[:80],
            ))
    if isinstance(items_q, list):
        for item in items_q:
            props = item.get("properties", {}) or {}
            rules.append(AlertRule(
                id=str(item.get("id", "")),
                name=str(item.get("name", "(unnamed)")),
                kind="scheduled_query",
                enabled=bool(props.get("enabled", True)),
                severity=_normalise_severity(props.get("severity")),
                target_resource_ids=[str(s) for s in (props.get("scopes") or [])],
                condition_summary="KQL scheduled query",
            ))
    return RulesReport(
        cloud="azure",
        subscription_id=sub_id,
        scanned_at=datetime.now(timezone.utc).isoformat(),
        stub=False,
        rules=rules,
    )


def _normalise_severity(sev: Any) -> Severity:
    """Azure uses ints 0..4 for metric-alert severity. Map to Sev0..Sev4."""
    try:
        i = int(sev)
        return f"Sev{max(0, min(4, i))}"  # type: ignore[return-value]
    except (TypeError, ValueError):
        return "Sev4"


def _summarise_metric_condition(criteria: Any) -> str:
    """Human-readable digest of a metric-alert criteria block."""
    if not isinstance(criteria, dict):
        return ""
    all_of = criteria.get("allOf") or []
    if not all_of:
        return ""
    first = all_of[0] or {}
    metric = first.get("metricName", "?")
    op = first.get("operator", "?")
    thr = first.get("threshold", "?")
    return f"{metric} {op} {thr}"


def _rules_stub(sub_id: str, cloud: Cloud, reason: str) -> RulesReport:
    seed = sum(ord(c) for c in (sub_id or "matrix")) or 42
    rules: list[AlertRule] = []
    if seed % 2 == 0:
        rules.append(AlertRule(
            id="/subs/stub/rules/1",
            name="Placeholder-CPU-Alert",
            kind="metric",
            enabled=True,
            severity="Sev3",
            target_resource_ids=["/subs/stub/rg-demo/providers/Microsoft.Compute/virtualMachines/vm-demo"],
            condition_summary="Percentage CPU GreaterThan 80",
            fired_last_24h=(seed % 40),
        ))
    return RulesReport(
        cloud=cloud,
        subscription_id=sub_id or "(none)",
        scanned_at=datetime.now(timezone.utc).isoformat(),
        stub=True,
        stub_reason=reason,
        rules=rules,
    )


# ── /activity ────────────────────────────────────────────────────────

@router.get("/activity", response_model=ActivityReport)
async def get_activity(
    subscription_id: str = Query(""),
    cloud: Cloud = Query("azure"),
    hours: int = Query(24, ge=1, le=168),
) -> ActivityReport:
    """Significant recent events. Filters to Warning + Error + Critical
    levels + failed operations — Informational fills the timeline
    with noise no one reads."""
    if not subscription_id or cloud != "azure":
        return _activity_stub(subscription_id, cloud, "missing subscription_id or AWS not yet supported")
    creds = resolve_azure_creds(subscription_id)
    if creds is None:
        return _activity_stub(subscription_id, cloud, "no Azure SP creds")
    tenant, cid, csec = creds
    try:
        token = await _acquire_arm_token(tenant, cid, csec)
        return await _query_azure_activity(subscription_id, token, hours)
    except Exception as e:  # pragma: no cover
        log.warning("observability.activity.failed sub=%s err=%s", subscription_id, e)
        return _activity_stub(subscription_id, cloud, f"azure query failed: {e}")


async def _query_azure_activity(sub_id: str, token: str, hours: int) -> ActivityReport:
    headers = {"Authorization": f"Bearer {token}"}
    now = datetime.now(timezone.utc)
    since = (now - timedelta(hours=hours)).isoformat()
    # ARM Activity Log via Management Events API. We filter to
    # non-Informational levels + Failed status to keep the response
    # small — Informational is 95% of the raw stream and largely noise.
    filt = f"eventTimestamp ge '{since}' and (level eq 'Warning' or level eq 'Error' or level eq 'Critical')"
    url = (
        f"https://management.azure.com/subscriptions/{sub_id}/providers/"
        "Microsoft.Insights/eventtypes/management/values"
        f"?api-version=2015-04-01&$filter={filt}&$top=100"
    )
    async with httpx.AsyncClient(timeout=45) as client:
        items = await paginate_arm(client, url, headers, max_pages=5)
    events: list[ActivityEvent] = []
    for item in items:
        caller = str(item.get("caller") or "")
        events.append(ActivityEvent(
            timestamp=str(item.get("eventTimestamp", "")),
            caller=caller,
            operation=str((item.get("operationName") or {}).get("localizedValue", "")),
            resource_id=str(item.get("resourceId", "")),
            status=str((item.get("status") or {}).get("value", "")),
            level=str(item.get("level", "Informational")),
        ))
    return ActivityReport(
        cloud="azure",
        subscription_id=sub_id,
        scanned_at=datetime.now(timezone.utc).isoformat(),
        stub=False,
        events=events,
    )


def _activity_stub(sub_id: str, cloud: Cloud, reason: str) -> ActivityReport:
    return ActivityReport(
        cloud=cloud,
        subscription_id=sub_id or "(none)",
        scanned_at=datetime.now(timezone.utc).isoformat(),
        stub=True,
        stub_reason=reason,
        events=[
            ActivityEvent(
                timestamp=datetime.now(timezone.utc).isoformat(),
                caller="stub@example.com",
                operation="Microsoft.Compute/virtualMachines/restart/action",
                resource_id="/subs/stub/rg-demo/providers/Microsoft.Compute/virtualMachines/vm-demo",
                status="Failed",
                level="Error",
            ),
        ],
    )


# ── /workspaces ──────────────────────────────────────────────────────

@router.get("/workspaces", response_model=WorkspacesReport)
async def get_workspaces(
    subscription_id: str = Query(""),
    cloud: Cloud = Query("azure"),
) -> WorkspacesReport:
    """Log Analytics workspaces present in the sub. Frontend uses the
    presence flag to badge KQL-tier features as available."""
    if not subscription_id or cloud != "azure":
        return WorkspacesReport(cloud=cloud, subscription_id=subscription_id or "(none)",
                                scanned_at=datetime.now(timezone.utc).isoformat(),
                                stub=True, stub_reason="missing subscription_id or AWS not yet supported")
    creds = resolve_azure_creds(subscription_id)
    if creds is None:
        return WorkspacesReport(cloud="azure", subscription_id=subscription_id,
                                scanned_at=datetime.now(timezone.utc).isoformat(),
                                stub=True, stub_reason="no Azure SP creds")
    tenant, cid, csec = creds
    try:
        token = await _acquire_arm_token(tenant, cid, csec)
        headers = {"Authorization": f"Bearer {token}"}
        url = (
            f"https://management.azure.com/subscriptions/{subscription_id}/providers/"
            "Microsoft.OperationalInsights/workspaces?api-version=2022-10-01"
        )
        async with httpx.AsyncClient(timeout=30) as client:
            r = await client.get(url, headers=headers)
        workspaces: list[WorkspaceInfo] = []
        if r.is_success:
            for w in r.json().get("value", []):
                props = w.get("properties", {}) or {}
                sku = str(((props.get("sku") or {}).get("name")) or "")
                workspaces.append(WorkspaceInfo(
                    id=str(w.get("id", "")),
                    name=str(w.get("name", "")),
                    location=str(w.get("location", "")),
                    sku=sku,
                    retention_days=int(props.get("retentionInDays", 30) or 30),
                ))
        return WorkspacesReport(cloud="azure", subscription_id=subscription_id,
                                scanned_at=datetime.now(timezone.utc).isoformat(),
                                workspaces=workspaces)
    except Exception as e:  # pragma: no cover
        log.warning("observability.workspaces.failed sub=%s err=%s", subscription_id, e)
        return WorkspacesReport(cloud="azure", subscription_id=subscription_id,
                                scanned_at=datetime.now(timezone.utc).isoformat(),
                                stub=True, stub_reason=f"azure query failed: {e}")


# ── /metrics ─────────────────────────────────────────────────────────

# ── /metrics cache ───────────────────────────────────────────────
#
# Azure Monitor bills per query — the free tier is generous, but the
# UI can trivially issue 20-30 metric fetches per dashboard visit
# (6 cards in MetricsGrid × N refreshes + drawer). Cheap in-process
# TTL cache flattens that: same (resource_id, hours, interval) tuple
# returns the cached response for up to 5 minutes. Matches Azure
# Monitor's own metric granularity so we're never showing "stale
# beyond the source's precision".
_METRICS_CACHE: dict[tuple[str, int, str], tuple[float, MetricsResponse]] = {}
_METRICS_TTL_SECONDS = 300


def _cache_get(key: tuple[str, int, str]) -> MetricsResponse | None:
    hit = _METRICS_CACHE.get(key)
    if not hit:
        return None
    cached_at, resp = hit
    if (datetime.now(timezone.utc).timestamp() - cached_at) > _METRICS_TTL_SECONDS:
        _METRICS_CACHE.pop(key, None)
        return None
    return resp


def _cache_put(key: tuple[str, int, str], resp: MetricsResponse) -> None:
    # Skip caching stub/error responses so a transient failure doesn't
    # get pinned for 5 minutes.
    if resp.stub:
        return
    _METRICS_CACHE[key] = (datetime.now(timezone.utc).timestamp(), resp)


@router.get("/metrics", response_model=MetricsResponse)
async def get_metrics(
    resource_id: str = Query(""),
    subscription_id: str = Query(""),
    interval: str = Query("PT5M"),
    hours: int = Query(1, ge=1, le=24),
    cloud: Cloud = Query("azure"),
) -> MetricsResponse:
    """One-shot metric fetch for a specific resource. Cached in-process
    for 5 minutes per (resource_id, hours, interval) to avoid re-hitting
    Azure Monitor on every panel re-mount + drawer open."""
    if not resource_id or cloud != "azure":
        return MetricsResponse(resource_id=resource_id, scanned_at=datetime.now(timezone.utc).isoformat(),
                               stub=True, stub_reason="missing resource_id or AWS not yet supported")
    cache_key = (resource_id.lower(), hours, interval)
    hit = _cache_get(cache_key)
    if hit is not None:
        return hit
    sub_for_creds = subscription_id or _sub_from_id(resource_id)
    creds = resolve_azure_creds(sub_for_creds) if sub_for_creds else None
    if creds is None:
        return MetricsResponse(resource_id=resource_id, scanned_at=datetime.now(timezone.utc).isoformat(),
                               stub=True, stub_reason="no Azure SP creds")
    tenant, cid, csec = creds
    try:
        token = await _acquire_arm_token(tenant, cid, csec)
        resp = await _query_azure_metrics(resource_id, token, interval, hours)
        _cache_put(cache_key, resp)
        return resp
    except Exception as e:  # pragma: no cover
        log.warning("observability.metrics.failed rid=%s err=%s", resource_id, e)
        return MetricsResponse(resource_id=resource_id, scanned_at=datetime.now(timezone.utc).isoformat(),
                               stub=True, stub_reason=f"azure query failed: {e}")


# ── Resource intelligence registry ───────────────────────────────
#
# ONE table with everything Matrix knows about each Azure resource
# type: how to display it, which metrics to graph, and how to write
# an alert rule for it. Adding a new type = add one entry here.
# Everything downstream (MetricsGrid filter, missing-coverage alert
# templates, drilldown UI copy) reads from this — DRY across the
# whole module.
#
# `supports_metrics: False` marks types that provably don't emit
# Azure Monitor data at all (DevOps orgs, alert rules themselves,
# public IPs, DNS zones, …). Those get filtered out of the metrics
# grid instead of rendering as "No metrics available" cards.

class ResourceIntel(BaseModel):
    """Everything Matrix knows about one Azure resource type.
    Optional fields default to sensible values so most rows only
    need `display_type` + `metrics`."""
    display_type: str                       # Human name for the UI ("Virtual Machine", not "Microsoft.Compute/virtualMachines")
    supports_metrics: bool = True           # False → skip in MetricsGrid entirely
    metrics: list[str] = Field(default_factory=list)
    # Per-type alert templates. Each row lands as one metric-alert
    # rule when the missing-coverage generator fires. Empty list =
    # no alerts recommended for this type (e.g. static resources).
    alert_templates: list["AlertTemplate"] = Field(default_factory=list)


class AlertTemplate(BaseModel):
    name_suffix: str          # `alert-{resource}-{name_suffix}`
    metric: str
    operator: str             # "GreaterThan" | "LessThan"
    threshold: float
    window: str = "PT10M"     # ISO-8601 duration
    severity: int = 2         # Sev0..Sev4
    description: str = ""     # Human-readable "why does this alert exist"


# The registry itself. Grouped by resource family in the source order
# so future readers can spot gaps (e.g. "we have DBs but not
# Cognitive Services yet").
RESOURCE_INTEL: dict[str, ResourceIntel] = {
    # ── Compute ─────────────────────────────────────────────
    "Microsoft.Compute/virtualMachines": ResourceIntel(
        display_type="Virtual Machine",
        metrics=["Percentage CPU", "Available Memory Bytes", "Network In Total"],
        alert_templates=[
            AlertTemplate(name_suffix="cpu-high", metric="Percentage CPU",
                          operator="GreaterThan", threshold=80, window="PT10M", severity=2,
                          description="CPU > 80% for 10 min — under-provisioned or runaway workload."),
            AlertTemplate(name_suffix="mem-low", metric="Available Memory Bytes",
                          operator="LessThan", threshold=104857600, window="PT5M", severity=2,
                          description="Free memory < 100 MB for 5 min — OOM imminent."),
        ],
    ),
    "Microsoft.Compute/virtualMachineScaleSets": ResourceIntel(
        display_type="VM Scale Set",
        metrics=["Percentage CPU", "Available Memory Bytes"],
        alert_templates=[
            AlertTemplate(name_suffix="cpu-high", metric="Percentage CPU",
                          operator="GreaterThan", threshold=80, window="PT10M", severity=2,
                          description="CPU > 80% — scale set may be under-provisioned."),
        ],
    ),
    # ── Kubernetes ──────────────────────────────────────────
    "Microsoft.ContainerService/managedClusters": ResourceIntel(
        display_type="AKS Cluster",
        metrics=["node_cpu_usage_percentage", "node_memory_working_set_percentage", "kube_pod_status_ready"],
        alert_templates=[
            AlertTemplate(name_suffix="node-cpu-high", metric="node_cpu_usage_percentage",
                          operator="GreaterThan", threshold=80, window="PT10M", severity=2,
                          description="Node CPU > 80% — pod scheduling may fail under load."),
            AlertTemplate(name_suffix="node-mem-high", metric="node_memory_working_set_percentage",
                          operator="GreaterThan", threshold=85, window="PT10M", severity=2,
                          description="Node memory > 85% — pod evictions likely."),
        ],
    ),
    "Microsoft.App/containerApps": ResourceIntel(
        display_type="Container App",
        metrics=["CpuPercentage", "MemoryPercentage", "Requests", "Replicas"],
        alert_templates=[
            AlertTemplate(name_suffix="cpu-high", metric="CpuPercentage",
                          operator="GreaterThan", threshold=80, window="PT10M", severity=2,
                          description="CPU > 80% — revision may need more replicas or bigger sku."),
        ],
    ),
    "Microsoft.ContainerRegistry/registries": ResourceIntel(
        display_type="Container Registry",
        metrics=["StorageUsed", "TotalPullCount"],
        # ACR alerts are noisy in practice — leave empty until we
        # have a specific ask.
    ),
    # ── App platform ────────────────────────────────────────
    "Microsoft.Web/sites": ResourceIntel(
        display_type="App Service / Function App",
        metrics=["CpuTime", "MemoryWorkingSet", "Http5xx", "Requests"],
        alert_templates=[
            AlertTemplate(name_suffix="5xx-spike", metric="Http5xx",
                          operator="GreaterThan", threshold=10, window="PT5M", severity=1,
                          description=">10 5xx responses in 5 min — customer-visible outage."),
            AlertTemplate(name_suffix="response-time", metric="AverageResponseTime",
                          operator="GreaterThan", threshold=3, window="PT5M", severity=2,
                          description="Avg response time > 3s — degraded UX, check downstream deps."),
        ],
    ),
    "Microsoft.Web/serverFarms": ResourceIntel(
        display_type="App Service Plan",
        metrics=["CpuPercentage", "MemoryPercentage"],
        alert_templates=[
            AlertTemplate(name_suffix="cpu-high", metric="CpuPercentage",
                          operator="GreaterThan", threshold=80, window="PT10M", severity=2,
                          description="Plan CPU > 80% — sites may throttle."),
        ],
    ),
    # ── Databases ───────────────────────────────────────────
    "Microsoft.Sql/servers/databases": ResourceIntel(
        display_type="SQL Database",
        metrics=["cpu_percent", "dtu_used", "connection_failed"],
        alert_templates=[
            AlertTemplate(name_suffix="cpu-high", metric="cpu_percent",
                          operator="GreaterThan", threshold=80, window="PT10M", severity=2,
                          description="SQL CPU > 80% — query performance degrading."),
            AlertTemplate(name_suffix="conn-fails", metric="connection_failed",
                          operator="GreaterThan", threshold=5, window="PT5M", severity=1,
                          description=">5 failed connections in 5 min — auth or capacity issue."),
        ],
    ),
    "Microsoft.DBforPostgreSQL/flexibleServers": ResourceIntel(
        display_type="Postgres Flex Server",
        metrics=["cpu_percent", "memory_percent", "active_connections", "storage_percent"],
        alert_templates=[
            AlertTemplate(name_suffix="cpu-high", metric="cpu_percent",
                          operator="GreaterThan", threshold=80, window="PT10M", severity=2,
                          description="Postgres CPU > 80% — query load high."),
            AlertTemplate(name_suffix="storage-high", metric="storage_percent",
                          operator="GreaterThan", threshold=85, window="PT15M", severity=1,
                          description="Storage > 85% — imminent write failures."),
        ],
    ),
    "Microsoft.DocumentDB/databaseAccounts": ResourceIntel(
        display_type="Cosmos DB Account",
        metrics=["TotalRequests", "TotalRequestUnits", "ProvisionedThroughput"],
        alert_templates=[
            AlertTemplate(name_suffix="throttled", metric="TotalRequests",
                          operator="GreaterThan", threshold=0, window="PT5M", severity=2,
                          description="429 throttled requests detected — consider scaling RUs."),
        ],
    ),
    "Microsoft.Cache/Redis": ResourceIntel(
        display_type="Redis Cache",
        metrics=["percentProcessorTime", "usedmemorypercentage", "connectedclients"],
        alert_templates=[
            AlertTemplate(name_suffix="mem-high", metric="usedmemorypercentage",
                          operator="GreaterThan", threshold=85, window="PT10M", severity=2,
                          description="Redis memory > 85% — evictions likely."),
        ],
    ),
    # ── Storage / secrets ───────────────────────────────────
    "Microsoft.Storage/storageAccounts": ResourceIntel(
        display_type="Storage Account",
        metrics=["Availability", "SuccessE2ELatency", "Transactions"],
        alert_templates=[
            AlertTemplate(name_suffix="availability", metric="Availability",
                          operator="LessThan", threshold=99, window="PT15M", severity=1,
                          description="Availability < 99% — storage layer degraded."),
        ],
    ),
    "Microsoft.KeyVault/vaults": ResourceIntel(
        display_type="Key Vault",
        metrics=["ServiceApiHit", "ServiceApiLatency", "SaturationShoebox"],
        alert_templates=[
            AlertTemplate(name_suffix="throttled", metric="SaturationShoebox",
                          operator="GreaterThan", threshold=80, window="PT10M", severity=2,
                          description="KV throttling — RPS approaching limit."),
        ],
    ),
    # ── Messaging ───────────────────────────────────────────
    "Microsoft.ServiceBus/namespaces": ResourceIntel(
        display_type="Service Bus Namespace",
        metrics=["ActiveMessages", "DeadletteredMessages", "ThrottledRequests"],
        alert_templates=[
            AlertTemplate(name_suffix="dead-letter", metric="DeadletteredMessages",
                          operator="GreaterThan", threshold=10, window="PT15M", severity=2,
                          description=">10 dead-lettered messages — consumers failing."),
        ],
    ),
    "Microsoft.EventHub/namespaces": ResourceIntel(
        display_type="Event Hub Namespace",
        metrics=["IncomingMessages", "OutgoingMessages", "ThrottledRequests"],
        alert_templates=[
            AlertTemplate(name_suffix="throttled", metric="ThrottledRequests",
                          operator="GreaterThan", threshold=0, window="PT5M", severity=2,
                          description="Throttled ingress — consider more throughput units."),
        ],
    ),
    # ── Networking ──────────────────────────────────────────
    "Microsoft.Network/applicationGateways": ResourceIntel(
        display_type="Application Gateway",
        metrics=["Throughput", "HealthyHostCount", "UnhealthyHostCount"],
        alert_templates=[
            AlertTemplate(name_suffix="unhealthy-hosts", metric="UnhealthyHostCount",
                          operator="GreaterThan", threshold=0, window="PT5M", severity=1,
                          description="Backend host reporting unhealthy — capacity reduced."),
        ],
    ),
    "Microsoft.Network/loadBalancers": ResourceIntel(
        display_type="Load Balancer",
        metrics=["DipAvailability", "SnatConnectionCount"],
    ),
    # ── Data platform ───────────────────────────────────────
    "Microsoft.Databricks/workspaces": ResourceIntel(
        display_type="Databricks Workspace",
        # Databricks doesn't emit standard Azure Monitor metrics for
        # the workspace itself — usage is captured in DBUs via billing.
        # Cluster-level metrics are inside the workspace, not on the ARM
        # resource. Skip metrics grid but keep the row.
        supports_metrics=False,
    ),
    # ── Types that provably don't emit Azure Monitor metrics ─
    # These get skipped from the metrics grid so the operator doesn't
    # see a card that will always say "No metrics available".
    "microsoft.visualstudio/account": ResourceIntel(
        display_type="Azure DevOps Organization",
        supports_metrics=False,
    ),
    "Microsoft.Insights/metricAlerts": ResourceIntel(
        display_type="Metric Alert Rule",
        supports_metrics=False,
    ),
    "Microsoft.Insights/activityLogAlerts": ResourceIntel(
        display_type="Activity Log Alert Rule",
        supports_metrics=False,
    ),
    "Microsoft.Insights/actionGroups": ResourceIntel(
        display_type="Action Group",
        supports_metrics=False,
    ),
    "Microsoft.Network/publicIPAddresses": ResourceIntel(
        display_type="Public IP Address",
        # Public IPs do emit some byte-count metrics but they're rarely
        # useful for alerting; skip until someone asks.
        supports_metrics=False,
    ),
    "Microsoft.Network/networkSecurityGroups": ResourceIntel(
        display_type="Network Security Group",
        supports_metrics=False,
    ),
    "Microsoft.Network/virtualNetworks": ResourceIntel(
        display_type="Virtual Network",
        supports_metrics=False,
    ),
    "Microsoft.Network/networkInterfaces": ResourceIntel(
        display_type="Network Interface",
        supports_metrics=False,
    ),
    "Microsoft.ManagedIdentity/userAssignedIdentities": ResourceIntel(
        display_type="Managed Identity",
        supports_metrics=False,
    ),
    "Microsoft.OperationalInsights/workspaces": ResourceIntel(
        display_type="Log Analytics Workspace",
        # LA workspaces do have metrics (ingestion volume) but they're
        # opt-in per solution — keep simple, skip.
        supports_metrics=False,
    ),
}


def _intel_for(rtype: str) -> ResourceIntel | None:
    """Case-insensitive lookup so `Microsoft.X` and `microsoft.x`
    both find the same entry. Returns None when the type isn't in
    the registry — callers decide how to fall back."""
    if not rtype:
        return None
    hit = RESOURCE_INTEL.get(rtype)
    if hit is not None:
        return hit
    # Fallback: case-insensitive scan.
    lowered = rtype.lower()
    for k, v in RESOURCE_INTEL.items():
        if k.lower() == lowered:
            return v
    return None


def _supports_metrics(rtype: str) -> bool:
    """Whether Matrix knows this resource type emits Azure Monitor
    metrics. Unknown types default to True so we still try — the
    metrics endpoint will return `empty` on failure anyway."""
    intel = _intel_for(rtype)
    return intel.supports_metrics if intel else True


def _display_type_for(rtype: str) -> str:
    """Human-readable name — falls back to the raw ARM type when
    we haven't mapped it yet, so unmapped types are still visible."""
    intel = _intel_for(rtype)
    return intel.display_type if intel else rtype


def _default_metrics_for(resource_id: str) -> list[str]:
    """Metric names to query for a given resource id. Falls back to
    Percentage CPU for unmapped types — better than nothing since
    most compute resources emit it."""
    rtype = _resource_type_from_id(resource_id)
    intel = _intel_for(rtype)
    if intel and intel.metrics:
        return intel.metrics
    return ["Percentage CPU"]


# Backwards-compatibility alias — earlier code paths (and the /metrics
# cache lookup) referenced _METRICS_BY_TYPE directly. Delete once no
# module reads it; safe to keep for one deploy.
_METRICS_BY_TYPE: dict[str, list[str]] = {
    k: v.metrics for k, v in RESOURCE_INTEL.items() if v.metrics
}


async def _query_azure_metrics(rid: str, token: str, interval: str, hours: int) -> MetricsResponse:
    metrics = _default_metrics_for(rid)
    headers = {"Authorization": f"Bearer {token}"}
    now = datetime.now(timezone.utc)
    since = now - timedelta(hours=hours)
    url = (
        f"https://management.azure.com{rid}/providers/microsoft.insights/metrics"
        f"?api-version=2024-02-01"
        f"&metricnames={','.join(metrics)}"
        f"&interval={interval}"
        f"&timespan={since.isoformat()}/{now.isoformat()}"
        f"&aggregation=Average"
    )
    scanned_at = datetime.now(timezone.utc).isoformat()
    async with httpx.AsyncClient(timeout=30) as client:
        r = await client.get(url, headers=headers)
    if not r.is_success:
        # Map the HTTP code to something the UI can act on. 403 =
        # permission gap; 404 = deleted resource; anything else stays
        # generic. Body is truncated so we don't leak a huge blob.
        reason = {403: "forbidden", 404: "not_found"}.get(r.status_code, "azure_error")
        detail = (r.text or "")[:200]
        return MetricsResponse(
            resource_id=rid, scanned_at=scanned_at,
            stub=True, stub_reason=f"Azure returned {r.status_code}: {detail}",
            attempted_metrics=metrics, empty_reason=reason,
        )
    series: list[MetricSeries] = []
    for m in r.json().get("value", []):
        metric_name = str(((m.get("name") or {}).get("value")) or "?")
        unit = str(m.get("unit", ""))
        pts: list[MetricPoint] = []
        for ts in m.get("timeseries", []) or []:
            for point in ts.get("data", []) or []:
                if "average" in point:
                    pts.append(MetricPoint(time=str(point.get("timeStamp", "")), value=_f(point.get("average"))))
        series.append(MetricSeries(metric=metric_name, unit=unit, points=pts))
    # Azure returned 200 but every series is empty → resource is
    # likely deallocated / no traffic in window / wrong metric names
    # for this SKU. UI shows the attempted names so the operator can
    # spot the mismatch.
    all_empty = all(len(s.points) == 0 for s in series) if series else True
    empty_reason = "empty" if all_empty else ""
    return MetricsResponse(
        resource_id=rid,
        scanned_at=scanned_at,
        series=series,
        attempted_metrics=metrics,
        empty_reason=empty_reason,
    )


def _sub_from_id(rid: str) -> str:
    """`/subscriptions/{id}/...` → id."""
    parts = rid.split("/")
    for i, p in enumerate(parts):
        if p.lower() == "subscriptions" and i + 1 < len(parts):
            return parts[i + 1]
    return ""


# ── /insights/rank + /apply ──────────────────────────────────────────

def _get(obj: Any, name: str, default: Any = None) -> Any:
    """Same duck-typed accessor cost_insights uses — works on Pydantic
    models AND raw dicts (POST /rank payloads are dicts)."""
    if obj is None:
        return default
    if isinstance(obj, dict):
        return obj.get(name, default)
    return getattr(obj, name, default)


# ── LLM analyzer — hybrid path per ADR-008 Phase 2 ────────────────
#
# Fires ONLY when the static generators can't help:
#   * Resource type not in RESOURCE_INTEL (unmapped ARM types)
#   * Resource in Degraded / Unavailable state (needs richer explanation)
#   * Explicit drilldown-drawer click (on-demand — see /insights/analyze)
#
# Result caching keyed by (resource_id, availability_state, resource_type)
# with the same 5-minute TTL as /metrics. Stops us from paying Foundry
# for the same insight on every dashboard render.

_ANALYZER_CACHE: dict[tuple[str, str, str], tuple[float, list[ObservabilityInsight]]] = {}
_ANALYZER_TTL_SECONDS = 300
_ANALYZER_MAX_AUTO = 5  # Cap per-scan LLM calls so a huge sub can't blow the Foundry budget.


def _analyzer_cache_key(resource: Any) -> tuple[str, str, str]:
    return (
        str(_get(resource, "resource_id", "")).lower(),
        str(_get(resource, "availability_state", "Unknown")),
        str(_get(resource, "resource_type", "")),
    )


def _pick_analyzer_candidates(health: Any) -> list[dict]:
    """Choose which resources warrant an LLM call this scan.
    Priority: Degraded / Unavailable first, then unmapped types.
    Skips resources in an inactive powerState (deallocated dev VMs
    aren't interesting to the analyzer — matches the prompt's rule)."""
    resources = _get(health, "resources", []) or []
    candidates: list[dict] = []
    for r in resources:
        state = _get(r, "availability_state", "Unknown")
        power_state = _get(r, "power_state", "") or ""
        # Skip resources that are validly stopped — the prompt rules
        # tell the model not to generate noise for those.
        if power_state and power_state != "running":
            continue
        rtype = _get(r, "resource_type", "")
        intel = _intel_for(rtype)
        # Degraded / Unavailable always eligible.
        if state in ("Degraded", "Unavailable"):
            candidates.append(r)
            continue
        # Unmapped types eligible too — static generators can't help
        # here, so the LLM is the only path to a finding.
        if intel is None:
            candidates.append(r)
    # Degraded first (already covered by sort key), then cap so a
    # nightmare sub doesn't detonate the Foundry bill.
    sev_score = {"Unavailable": 0, "Degraded": 1, "Unknown": 2, "Available": 3}
    candidates.sort(key=lambda r: sev_score.get(_get(r, "availability_state", "Unknown"), 4))
    return candidates[:_ANALYZER_MAX_AUTO]


def _analyze_one_resource(
    resource: Any, alerts: Any, rules: Any, activity: Any,
) -> list[ObservabilityInsight]:
    """Call the LLM analyzer for a single resource + adapt the findings
    into `ObservabilityInsight` rows the same shape the static
    generators emit. Empty list on any failure — Foundry down /
    validation retry exhausted / etc. — so we never crash the panel."""
    cache_key = _analyzer_cache_key(resource)
    hit = _ANALYZER_CACHE.get(cache_key)
    now_ts = datetime.now(timezone.utc).timestamp()
    if hit and (now_ts - hit[0]) <= _ANALYZER_TTL_SECONDS:
        return hit[1]

    try:
        # Lazy import — keeps the module import graph small when the
        # analyzer is never called (e.g. cost_insights loads observability).
        from ..modules.agents.agents.observability_analyzer import (
            analyze_resource, AnalyzerResponse,
        )
    except ImportError as e:  # pragma: no cover
        log.warning("observability.analyzer.import_failed err=%s", e)
        return []

    rid = str(_get(resource, "resource_id", "")).lower()
    context = _build_analyzer_context(resource, alerts, rules, activity)
    try:
        response, _usage = analyze_resource(context)
    except Exception as e:  # pragma: no cover
        log.warning("observability.analyzer.call_failed rid=%s err=%s", rid, e)
        return []

    out = _adapt_analyzer_response(resource, response)
    _ANALYZER_CACHE[cache_key] = (now_ts, out)
    return out


def _build_analyzer_context(
    resource: Any, alerts: Any, rules: Any, activity: Any,
) -> str:
    """Build the user-message JSON blob the LLM sees. Includes the
    resource row + any alerts/rules/activity that specifically target
    this resource — cross-referenced client-side so the model doesn't
    have to search a big payload."""
    import json
    rid_lower = str(_get(resource, "resource_id", "")).lower()
    my_alerts = [
        a for a in (_get(alerts, "firing", []) or [])
        if str(_get(a, "target_resource", "")).lower() == rid_lower
    ]
    my_rules = [
        r for r in (_get(rules, "rules", []) or [])
        if any(str(t).lower() == rid_lower
               for t in (_get(r, "target_resource_ids", []) or []))
    ]
    my_activity = [
        e for e in (_get(activity, "events", []) or [])
        if str(_get(e, "resource_id", "")).lower() == rid_lower
    ]

    def _shape(o: Any) -> dict:
        if isinstance(o, dict):
            return o
        return getattr(o, "model_dump", lambda: {})()

    return json.dumps({
        "resource": _shape(resource),
        "firing_alerts": [_shape(a) for a in my_alerts],
        "alert_rules": [_shape(r) for r in my_rules],
        "recent_activity": [_shape(e) for e in my_activity[:10]],
    })


def _adapt_analyzer_response(
    resource: Any, response: Any,
) -> list[ObservabilityInsight]:
    """Convert `AnalyzerResponse.findings` to `ObservabilityInsight`
    rows. Each finding gets a stable id derived from resource + issue
    so re-analyses of the same finding dedupe cleanly."""
    out: list[ObservabilityInsight] = []
    rid = str(_get(resource, "resource_id", ""))
    rname = str(_get(resource, "resource_name", "")) or rid.rsplit("/", 1)[-1]
    display = str(_get(resource, "display_type", "")) or str(_get(resource, "resource_type", ""))
    managed = bool(_get(resource, "managed_by_matrix", False))
    for f in (getattr(response, "findings", None) or []):
        issue = str(getattr(f, "issue", "") or "")
        if not issue:
            continue
        out.append(ObservabilityInsight(
            id=_iid("ai_analyzer", rid, issue),
            kind=getattr(f, "kind", "degraded_resource"),
            severity=getattr(f, "severity", "medium"),
            title=issue,
            why=str(getattr(f, "reason", "") or ""),
            how=str(getattr(f, "recommendation", "") or ""),
            impact=str(getattr(f, "impact", "") or ""),
            resource_ids=[rid],
            resource_names=[rname],
            evidence=[
                f"Resource type: {display}",
                f"AI-authored finding — analyzer had {(managed and 'managed_by_matrix=true') or 'no managed_by tag'} context.",
            ],
            # No Terraform diff auto-generated for AI findings — the
            # recommendation is prose. Operator can either follow the
            # steps manually or ask Matrix's IaC agent for a diff.
            proposed_diff="",
            direct_command="",
            action_type=f"observability.ai_analyzer.{getattr(f, 'kind', 'other')}",
            managed_by_matrix=managed,
            source="ai",
        ))
    return out


def _gen_ai_analyzer(
    health: Any, alerts: Any, rules: Any, activity: Any,
) -> list[ObservabilityInsight]:
    """5th generator — fires the LLM analyzer for a capped set of
    candidate resources per scan. Cache keeps repeated ranks cheap.
    Silent-degrade: any candidate that fails returns an empty list
    without touching the other 4 generators' output."""
    out: list[ObservabilityInsight] = []
    for resource in _pick_analyzer_candidates(health):
        out.extend(_analyze_one_resource(resource, alerts, rules, activity))
    return out


@router.post("/insights/rank", response_model=InsightsReport)
def rank_insights(req: RankRequest) -> InsightsReport:
    """Compose the frontend-provided reports into ranked insights.
    All generators are try/except-wrapped so one broken payload can't
    kill the whole panel."""
    insights: list[ObservabilityInsight] = []
    for gen_name, gen_fn in (
        ("missing_alert_coverage", lambda: _gen_missing_coverage(req.health, req.rules)),
        ("degraded_resource",       lambda: _gen_degraded_resources(req.health)),
        ("alert_fatigue",           lambda: _gen_alert_fatigue(req.alerts, req.rules)),
        ("stale_alert_rule",        lambda: _gen_stale_rules(req.rules, req.health)),
        # Hybrid path — LLM runs only for unmapped types + degraded
        # resources. Capped + cached so Foundry cost stays predictable.
        ("ai_analyzer",             lambda: _gen_ai_analyzer(req.health, req.alerts, req.rules, req.activity)),
        # Cross-resource correlation — service-level findings that
        # name a whole logical service ("Payments Platform is
        # bottlenecked") instead of N per-resource cards.
        ("service_correlation",     lambda: _gen_service_correlation(req.health, req.rules)),
    ):
        try:
            insights.extend(gen_fn())
        except Exception as e:
            log.warning("observability.insights.%s_failed err=%s", gen_name, e, exc_info=True)

    sev_order = {"high": 0, "medium": 1, "low": 2}
    insights.sort(key=lambda i: (sev_order.get(i.severity, 3), i.title))
    insights = insights[:12]
    all_missing = all(x is None for x in (req.health, req.rules, req.alerts, req.activity))
    return InsightsReport(
        cloud=req.cloud,
        subscription_id=req.subscription_id,
        scanned_at=datetime.now(timezone.utc).isoformat(),
        stub=all_missing,
        stub_reason="all upstream reports missing" if all_missing else "",
        insights=insights,
    )


# ── On-demand analyzer endpoint ──────────────────────────────────

class AnalyzeRequest(BaseModel):
    """Same shape as RankRequest but scoped to one resource. Drawer's
    'Explain with AI' button POSTs this."""
    resource_id: str
    cloud: Cloud = "azure"
    subscription_id: str = ""
    health: dict[str, Any] | None = None
    alerts: dict[str, Any] | None = None
    rules: dict[str, Any] | None = None
    activity: dict[str, Any] | None = None


class AnalyzeResponseWrapper(BaseModel):
    resource_id: str
    scanned_at: str
    insights: list[ObservabilityInsight] = Field(default_factory=list)
    stub_reason: str = ""


@router.post("/insights/analyze", response_model=AnalyzeResponseWrapper)
def analyze_on_demand(req: AnalyzeRequest) -> AnalyzeResponseWrapper:
    """Operator-triggered analysis for one resource. Bypasses the
    auto-candidate cap (this is an explicit ask, cost is intended).
    Still cached so repeated clicks in a 5-minute window are free."""
    scanned_at = datetime.now(timezone.utc).isoformat()
    resources = (req.health or {}).get("resources", []) or []
    target = next((r for r in resources
                   if str(r.get("resource_id", "")).lower() == req.resource_id.lower()),
                  None)
    if target is None:
        return AnalyzeResponseWrapper(
            resource_id=req.resource_id, scanned_at=scanned_at,
            stub_reason="resource_id not found in the provided health payload",
        )
    findings = _analyze_one_resource(target, req.alerts, req.rules, req.activity)
    return AnalyzeResponseWrapper(
        resource_id=req.resource_id,
        scanned_at=scanned_at,
        insights=findings,
        stub_reason=("Analyzer returned no findings — silence is a valid response "
                     "per the prompt rules.") if not findings else "",
    )


@router.post("/insights/apply", response_model=ApprovalOut)
def apply_insight(
    req: ApplyInsightRequest,
    db: OrmSession = Depends(get_db),
) -> ApprovalOut:
    """File an observability-driven change into the Approval Inbox.
    Diff is Terraform for the alert-rule change (create / retune /
    delete). Security Agent gate runs inside `create_approval` — a
    403 means policy denied."""
    ins = req.insight
    # Pick the body based on mode. "terraform" ships the TF diff (git
    # flow); "direct" ships the az-CLI commands. Both go through the
    # same Approval Inbox + Security Agent gate — only the executor
    # side differs.
    if req.mode == "direct":
        body = ins.direct_command
        action_type = (ins.action_type or "observability.propose_change") + ".direct"
    else:
        body = ins.proposed_diff
        action_type = ins.action_type or "observability.propose_change"
    if not body:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Insight has no body for mode={req.mode}. "
                f"Terraform-mode needs proposed_diff; direct-mode needs direct_command."
            ),
        )
    target = ins.resource_ids[0] if ins.resource_ids else req.subscription_id or "sub:unknown"
    sev_map = {"high": "high", "medium": "medium", "low": "low"}
    try:
        row = create_approval(
            db,
            agent="observability",
            agent_run_id=f"observability_insight:{ins.id}:{req.mode}",
            action_type=action_type,
            target=target,
            severity=sev_map.get(ins.severity, "medium"),  # type: ignore[arg-type]
            proposed_fix=ins.how,
            diff=body,
            rca=ins.why,
            architecture_id=req.architecture_id,
            project_id=req.project_id,
            raw_args={
                "insight_id": ins.id,
                "insight_kind": ins.kind,
                "mode": req.mode,
                "resource_ids": ins.resource_ids,
                "evidence": ins.evidence,
            },
        )
    except PermissionError as e:
        raise HTTPException(status_code=403, detail=str(e))
    return to_out(row)


# ── Signal generators ────────────────────────────────────────────────

def _iid(*parts: str) -> str:
    h = hashlib.sha1("|".join(parts).encode()).hexdigest()
    return h[:12]


def _gen_missing_coverage(health: Any, rules: Any) -> list[ObservabilityInsight]:
    """Resources with `RESOURCE_INTEL.alert_templates` defined but no
    matching rule in the sub. Uses the type-specific templates —
    AKS gets AKS alerts, App Service gets HTTP-5xx + response-time
    alerts, Postgres gets storage + CPU alerts, etc. Types with no
    templates (Container Registry, LB, static assets) are skipped
    — 'no coverage' isn't actionable when we don't have a template
    to offer."""
    out: list[ObservabilityInsight] = []
    resources = _get(health, "resources", []) or []
    rule_targets: set[str] = set()
    for r in _get(rules, "rules", []) or []:
        for t in _get(r, "target_resource_ids", []) or []:
            rule_targets.add(str(t).lower())

    for r in resources:
        rtype = _get(r, "resource_type", "")
        intel = _intel_for(rtype)
        # Skip when we don't have alert templates for this type —
        # avoids the "generic CPU alert" fallback that made the
        # missing-coverage insight noisy on unmapped types.
        if not intel or not intel.alert_templates:
            continue
        rid = _get(r, "resource_id", "")
        if not rid or rid.lower() in rule_targets:
            continue
        # Skip if any rule's scope is the containing RG or sub —
        # prefix-match covers the common "RG-scoped rule" case.
        rg_prefix = _rg_prefix_of(rid)
        if rg_prefix and any(rg_prefix in t for t in rule_targets):
            continue
        rname = _get(r, "resource_name", "?")
        display = intel.display_type
        # Scenario copy — mention what this specific type WOULD tell
        # you if it were alerted on. Avoids the old generic
        # "CPU / memory blindly running" line that was wrong for
        # every non-VM type.
        primary_check = intel.alert_templates[0].description
        out.append(ObservabilityInsight(
            id=_iid("missing_alert_coverage", rid),
            kind="missing_alert_coverage",
            severity="medium",
            title=f"{display} '{rname}' has no alert coverage",
            why=(
                f"No metric alert rule targets this {display.lower()} or its parent RG "
                f"in the last scan. Without an alert, you find out via customer "
                f"complaint instead of a page. First recommended check: {primary_check}"
            ),
            how=(
                f"Add {len(intel.alert_templates)} metric alert(s) tuned for "
                f"{display}. Each one hits the action group configured in Governance. "
                f"See the diff for the exact thresholds."
            ),
            resource_ids=[rid],
            resource_names=[rname],
            evidence=[
                f"Resource type: {display} ({rtype})",
                f"Resource id: {rid}",
                "0 metric-alert rules found targeting this scope.",
                f"Recommended alerts: {', '.join(t.name_suffix for t in intel.alert_templates)}",
            ],
            proposed_diff=_diff_add_metric_alert(rid, rname, intel.alert_templates),
            action_type="observability.alert.create",
            managed_by_matrix=bool(_get(r, "managed_by_matrix", False)),
            direct_command=_az_add_metric_alert(rid, rname, intel.alert_templates),
        ))
        if len(out) >= 6:
            break
    return out


def _gen_degraded_resources(health: Any) -> list[ObservabilityInsight]:
    """Resource Health reports Degraded / Unavailable → surface as
    high-severity findings so the operator sees them at a glance."""
    out: list[ObservabilityInsight] = []
    for r in _get(health, "resources", []) or []:
        state = _get(r, "availability_state", "Unknown")
        if state not in ("Degraded", "Unavailable"):
            continue
        rid = _get(r, "resource_id", "")
        rname = _get(r, "resource_name", "?")
        rtype = _get(r, "resource_type", "")
        summary = _get(r, "summary", "")
        reason = _get(r, "reason", "")
        occurred = _get(r, "occurred_at", "")
        sev: InsightSeverity = "high" if state == "Unavailable" else "medium"
        out.append(ObservabilityInsight(
            id=_iid("degraded_resource", rid),
            kind="degraded_resource",
            severity=sev,
            title=f"{rname} is {state.lower()} — Azure Resource Health flagged it",
            why=f"Reason: {reason}. {summary}",
            how=(
                "1) Check the linked Resource Health blade for the Azure-recommended "
                "remediation.  2) File a PR (via Apply below) to add a temporary "
                "cordoned tag + Sev1 alert on this resource so we don't lose track. "
                "3) If it's Unavailable, page on-call."
            ),
            resource_ids=[rid],
            resource_names=[rname],
            evidence=[
                f"Availability state: {state}",
                f"Reason: {reason}",
                f"Occurred at: {occurred}",
                f"Resource type: {rtype}",
            ],
            proposed_diff=_diff_tag_degraded(rid, rname, reason),
            action_type="observability.tag.degraded",
            managed_by_matrix=bool(_get(r, "managed_by_matrix", False)),
            direct_command=_az_tag_degraded(rid, reason),
        ))
        if len(out) >= 6:
            break
    return out


def _gen_alert_fatigue(alerts: Any, rules: Any) -> list[ObservabilityInsight]:
    """Rules that fired >20 times in the last window. Uses the
    firing-count join if the frontend passed it in; otherwise falls
    back to counting active alerts per target resource."""
    out: list[ObservabilityInsight] = []
    firing_by_target: dict[str, int] = {}
    for a in _get(alerts, "firing", []) or []:
        tgt = str(_get(a, "target_resource", "")).lower()
        if tgt:
            firing_by_target[tgt] = firing_by_target.get(tgt, 0) + 1

    for r in _get(rules, "rules", []) or []:
        # Prefer the pre-joined count when present.
        fired = _get(r, "fired_last_24h", 0) or 0
        if fired == 0:
            # Approximate via active-alerts join if available.
            for t in _get(r, "target_resource_ids", []) or []:
                fired += firing_by_target.get(str(t).lower(), 0)
        if fired < 20:
            continue
        rid = _get(r, "id", "")
        rname = _get(r, "name", "?")
        targets = _get(r, "target_resource_ids", []) or []
        out.append(ObservabilityInsight(
            id=_iid("alert_fatigue", rid),
            kind="alert_fatigue",
            severity="low",
            title=f"Rule '{rname}' fired {fired}× in the last 24h — probable alert fatigue",
            why=(
                f"Condition: {_get(r, 'condition_summary', '?')}. "
                "Rules that fire >20 times/day either have a threshold too tight "
                "or attach to a workload with a naturally noisy signal. Either way, "
                "on-call learns to ignore it, which defeats the whole point."
            ),
            how=(
                "Two options in the diff below — pick one. (A) Raise the threshold "
                "(default suggestion: bump upper bound by 20%). (B) Add a 30-minute "
                "aggregation window so momentary spikes stop paging."
            ),
            resource_ids=[str(t) for t in targets],
            resource_names=[rname],
            evidence=[
                f"Rule id: {rid}",
                f"Fired: {fired} times (last 24h)",
                f"Condition: {_get(r, 'condition_summary', '?')}",
            ],
            proposed_diff=_diff_retune_alert(rname, _get(r, "condition_summary", "?")),
            action_type="observability.alert.retune",
        ))
        if len(out) >= 4:
            break
    return out


def _gen_stale_rules(rules: Any, health: Any) -> list[ObservabilityInsight]:
    """Alert rules whose target resources don't appear in Resource
    Health. Two causes: (a) resource was deleted, (b) resource is out
    of the Reader scope. We can't tell (b) apart without more info so
    surface both as candidates for review."""
    known_ids = {str(_get(r, "resource_id", "")).lower() for r in _get(health, "resources", []) or []}
    known_ids.discard("")
    out: list[ObservabilityInsight] = []
    for r in _get(rules, "rules", []) or []:
        targets = [str(t) for t in _get(r, "target_resource_ids", []) or []]
        # Skip sub-scoped or RG-scoped rules — those legitimately target
        # a container, not a leaf resource.
        leaf_targets = [t for t in targets if "/providers/" in t and t.lower() not in known_ids]
        # Only flag when EVERY target is stale (partially-stale rules
        # are usually a scope with a mix of active + retired resources
        # and false-positive here).
        if not leaf_targets or len(leaf_targets) != len([t for t in targets if "/providers/" in t]):
            continue
        rid = _get(r, "id", "")
        rname = _get(r, "name", "?")
        out.append(ObservabilityInsight(
            id=_iid("stale_alert_rule", rid),
            kind="stale_alert_rule",
            severity="low",
            title=f"Rule '{rname}' targets resources that no longer exist",
            why=(
                f"All {len(leaf_targets)} target(s) missing from Resource Health. Rule "
                "still enabled — either the resource was decommissioned and someone "
                "forgot the rule, or your SP's Reader scope has shifted. Either way, "
                "the rule is dead weight in the console."
            ),
            how="Apply below files a PR that deletes the rule. Restore from git if you need it back.",
            resource_ids=leaf_targets,
            resource_names=[rname],
            evidence=[f"Rule id: {rid}"] + [f"Missing target: {t}" for t in leaf_targets[:5]],
            proposed_diff=_diff_delete_alert_rule(rname),
            action_type="observability.alert.delete",
        ))
        if len(out) >= 4:
            break
    return out


# ── Service-correlation generator (ADR-008 Phase 3) ──────────────
#
# Rule-based cross-resource findings. Groups resources by their
# `service` topology signal (tag or RG-name fallback) and looks for
# three canned patterns using data the ranker already has — no new
# API calls:
#
#   1. "Service-wide degradation"   — 2+ resources in one service in
#      Degraded/Unavailable → one high-severity finding, not N cards
#   2. "Zero coverage on a service" — service has 3+ alertable resources
#      but 0 alert rules target ANY of them → paging blindspot
#   3. "Service alert-fatigue"       — service has 2+ noisy rules
#      (fired ≥20× in 24h) → the whole service is a pager loop

def _gen_service_correlation(
    health: Any, rules: Any,
) -> list[ObservabilityInsight]:
    """Cross-resource findings grouped by service. Emits at most one
    card per service per pattern — keeps signal density high."""
    resources = _get(health, "resources", []) or []
    # Group by service (skip resources with no service — nothing to
    # correlate across when we can't identify the grouping).
    by_service: dict[str, list[Any]] = {}
    for r in resources:
        svc = str(_get(r, "service", "") or "").strip()
        if not svc:
            continue
        by_service.setdefault(svc, []).append(r)

    # Build lookups from rules + alerts, keyed by lowercased target.
    rule_targets: set[str] = set()
    noisy_by_target: dict[str, int] = {}
    for rr in _get(rules, "rules", []) or []:
        fired = int(_get(rr, "fired_last_24h", 0) or 0)
        for t in _get(rr, "target_resource_ids", []) or []:
            t_l = str(t).lower()
            rule_targets.add(t_l)
            if fired >= 20:
                noisy_by_target[t_l] = noisy_by_target.get(t_l, 0) + fired

    out: list[ObservabilityInsight] = []
    for svc, members in by_service.items():
        # Cap per service — one card per pattern max.
        # Pattern 1: multi-resource degradation.
        broken = [m for m in members
                  if _get(m, "availability_state", "Unknown") in ("Degraded", "Unavailable")]
        if len(broken) >= 2:
            names = [str(_get(m, "resource_name", "?")) for m in broken]
            rids = [str(_get(m, "resource_id", "")) for m in broken]
            out.append(ObservabilityInsight(
                id=_iid("svc_degrade", svc),
                kind="service_correlation",
                severity="high",
                title=f"'{svc}' has {len(broken)} resources degraded — service-level incident",
                why=(
                    f"Multiple resources in the same service are in a non-Available state: "
                    f"{', '.join(names[:5])}{' + more' if len(names) > 5 else ''}. "
                    f"When 2+ resources under one service tag degrade together, the failure "
                    f"is almost always shared — a bad deploy, a downstream dep, or a network "
                    f"partition — not N independent problems."
                ),
                how=(
                    "Look for the common denominator first — deploy history, shared VNet, "
                    "shared identity, shared DB. Don't triage each resource in isolation."
                ),
                impact=(
                    f"Customer-visible outage risk for whatever the '{svc}' service serves. "
                    f"Each degraded resource compounds — a slow DB with a degraded cache "
                    f"reads as a hard outage from the frontend."
                ),
                resource_ids=rids,
                resource_names=names,
                evidence=[
                    f"Service: {svc}",
                    f"Degraded/Unavailable in this service: {len(broken)}",
                    f"Other resources in this service: {len(members) - len(broken)}",
                ],
                proposed_diff="",
                direct_command="",
                action_type="observability.service.investigate",
                source="static",
            ))

        # Pattern 2: zero alert coverage across a whole service.
        alertable = [m for m in members
                     if _intel_for(str(_get(m, "resource_type", "") or ""))
                     and _intel_for(str(_get(m, "resource_type", "") or "")).alert_templates]
        if len(alertable) >= 3:
            covered = 0
            for m in alertable:
                rid_l = str(_get(m, "resource_id", "")).lower()
                if rid_l in rule_targets:
                    covered += 1
                    continue
                rg_prefix = _rg_prefix_of(rid_l)
                if rg_prefix and any(rg_prefix in t for t in rule_targets):
                    covered += 1
            if covered == 0:
                names = [str(_get(m, "resource_name", "?")) for m in alertable[:5]]
                rids = [str(_get(m, "resource_id", "")) for m in alertable]
                out.append(ObservabilityInsight(
                    id=_iid("svc_zero_coverage", svc),
                    kind="service_correlation",
                    severity="medium",
                    title=f"'{svc}' has zero alert coverage — {len(alertable)} alertable resources, 0 rules",
                    why=(
                        f"The service groups {len(alertable)} resources that would emit meaningful "
                        f"alerts if configured (compute / DB / cache tiers) but not one has a rule "
                        f"attached. The whole service is a pager blindspot."
                    ),
                    how=(
                        f"Bulk-apply the type-specific alert templates for each of {', '.join(names)}"
                        f"{' + more' if len(alertable) > 5 else ''}. Each is one Apply click — or "
                        f"file the whole set as one PR via the missing-coverage insights above."
                    ),
                    impact=(
                        "Service-level SLO becomes impossible to measure and impossible to defend. "
                        "First page on this service will come from a customer, not from Azure."
                    ),
                    resource_ids=rids,
                    resource_names=names,
                    evidence=[
                        f"Service: {svc}",
                        f"Alertable resources: {len(alertable)}",
                        "Rules targeting any of them: 0",
                    ],
                    proposed_diff="",
                    direct_command="",
                    action_type="observability.service.add_coverage",
                    source="static",
                ))

        # Pattern 3: service-wide alert fatigue.
        noisy_hits = sum(
            1 for m in members
            if noisy_by_target.get(str(_get(m, "resource_id", "")).lower(), 0) > 0
        )
        if noisy_hits >= 2:
            names = [
                str(_get(m, "resource_name", "?")) for m in members
                if noisy_by_target.get(str(_get(m, "resource_id", "")).lower(), 0) > 0
            ]
            out.append(ObservabilityInsight(
                id=_iid("svc_fatigue", svc),
                kind="service_correlation",
                severity="low",
                title=f"'{svc}' is a pager loop — {noisy_hits} resources with noisy rules",
                why=(
                    f"Multiple resources under this service have rules firing 20+ times/day: "
                    f"{', '.join(names[:5])}{' + more' if len(names) > 5 else ''}. When alert "
                    f"fatigue is service-wide, per-rule threshold nudges won't fix it — the "
                    f"whole alerting shape for the service needs review."
                ),
                how=(
                    "Retune at the service level: raise thresholds in tandem, widen aggregation "
                    "windows across the tier, or replace per-resource alerts with a single "
                    "service-level SLO alert (KQL scheduled query on the workspace)."
                ),
                impact=(
                    "On-call learns to ignore pages from this service. Real incidents get "
                    "missed because the noise floor is the whole service."
                ),
                resource_ids=[str(_get(m, "resource_id", "")) for m in members
                              if noisy_by_target.get(str(_get(m, "resource_id", "")).lower(), 0) > 0],
                resource_names=names,
                evidence=[
                    f"Service: {svc}",
                    f"Resources with noisy rules: {noisy_hits}",
                ],
                proposed_diff="",
                direct_command="",
                action_type="observability.service.retune",
                source="static",
            ))
    return out


def _rg_prefix_of(rid: str) -> str:
    """Return the "/subscriptions/../resourceGroups/name" prefix — used
    to match RG-scoped alert rules to their leaf resources."""
    parts = rid.split("/")
    for i, p in enumerate(parts):
        if p.lower() == "resourcegroups" and i + 1 < len(parts):
            return "/".join(parts[: i + 2]).lower()
    return ""


def _rg_name_from_id(rid: str) -> str:
    """Return just the RG name segment (`rg-poonam`) — used as the
    service-topology fallback when a resource carries no `service` tag."""
    parts = rid.split("/")
    for i, p in enumerate(parts):
        if p.lower() == "resourcegroups" and i + 1 < len(parts):
            return parts[i + 1]
    return ""


# ── Diff templates ───────────────────────────────────────────────────

def _diff_add_metric_alert(rid: str, rname: str, templates: list["AlertTemplate"]) -> str:
    """Render N `azurerm_monitor_metric_alert` blocks — one per template
    the registry defined for this resource type. Metric namespace is
    the ARM resource type (matches Terraform's expected input).
    Falls back to a placeholder body if the caller passed an empty
    list, but callers should never do that."""
    if not templates:
        return f"# No alert templates registered for {rname} ({rid}).\n"
    rtype = _resource_type_from_id(rid)
    tf_safe = rname.replace("-", "_")
    blocks = "\n".join(
        f'''+resource "azurerm_monitor_metric_alert" "{tf_safe}_{t.name_suffix.replace('-', '_')}" {{
+  name                = "alert-{rname}-{t.name_suffix}"
+  resource_group_name = var.monitoring_rg
+  scopes              = ["{rid}"]
+  description         = "{t.description}"
+  severity            = {t.severity}
+  window_size         = "{t.window}"
+  frequency           = "PT1M"
+
+  criteria {{
+    metric_namespace = "{rtype}"
+    metric_name      = "{t.metric}"
+    aggregation      = "Average"
+    operator         = "{t.operator}"
+    threshold        = {t.threshold}
+  }}
+
+  action {{
+    action_group_id = var.oncall_action_group_id
+  }}
+}}'''
        for t in templates
    )
    return (
        f"diff --git a/terraform/monitoring/{rname}.tf b/terraform/monitoring/{rname}.tf\n"
        f"--- a/terraform/monitoring/{rname}.tf\n"
        f"+++ b/terraform/monitoring/{rname}.tf\n"
        f"@@\n{blocks}\n"
        f"# {len(templates)} alert(s) tuned for {rtype}. Adjust the action_group\n"
        f"# variable if your on-call group id differs.\n"
    )


def _diff_retune_alert(rule_name: str, condition: str) -> str:
    return f"""diff --git a/terraform/monitoring/{rule_name}.tf b/terraform/monitoring/{rule_name}.tf
--- a/terraform/monitoring/{rule_name}.tf
+++ b/terraform/monitoring/{rule_name}.tf
@@ resource "azurerm_monitor_metric_alert" "{rule_name}" {{
-  window_size = "PT5M"
+  window_size = "PT30M"        # widen aggregation to dampen momentary spikes
   criteria {{
-    threshold = <old>            # {condition}
+    threshold = <old * 1.20>     # bump upper bound 20% to reduce fatigue
   }}
 }}
# Two options — pick ONE:
#   A) window_size stretch (dampens noise, keeps threshold)
#   B) threshold bump (raises the bar)
# Landing both is aggressive; land B first, revisit A next week if
# fatigue continues.
"""


def _diff_delete_alert_rule(rule_name: str) -> str:
    return f"""diff --git a/terraform/monitoring/{rule_name}.tf b/terraform/monitoring/{rule_name}.tf
--- a/terraform/monitoring/{rule_name}.tf
+++ /dev/null
@@
-resource "azurerm_monitor_metric_alert" "{rule_name}" {{ ... }}
# Rule targets resources no longer visible via Resource Health.
# `terraform destroy -target=...` is the cleanest un-apply path.
# If the rule was defined outside Terraform, delete via portal + the
# `az monitor metrics alert delete` companion command.
"""


def _diff_tag_degraded(rid: str, rname: str, reason: str) -> str:
    return f"""diff --git a/terraform/tagging/{rname}.tf b/terraform/tagging/{rname}.tf
--- a/terraform/tagging/{rname}.tf
+++ b/terraform/tagging/{rname}.tf
@@
 tags = {{
+  matrix_status  = "degraded"
+  matrix_reason  = "{reason or 'unknown'}"
+  matrix_flagged = "{datetime.now(timezone.utc).date().isoformat()}"
 }}
# Resource id: {rid}
# Tag stays until human confirms remediation + removes it in a follow-up PR.
# This is a marker, not a fix — pair with the Azure-recommended action.
"""


# ── Direct-ARM commands (for unmanaged / manually-created resources) ─
#
# These are the `az` CLI equivalents of the Terraform diffs above.
# When the operator picks "Direct ARM" on the Apply picker, this
# body lands on the approval instead of the TF diff. Executor runs
# the commands after the human clicks Approve — still gated, still
# audited, just not via git. Used only when a resource lacks a
# `managed_by=matrix` tag (i.e. was created outside Terraform).

def _az_add_metric_alert(rid: str, rname: str, templates: list["AlertTemplate"]) -> str:
    """One `az monitor metrics alert create` per template, keyed off
    the registry so AKS / App Service / Postgres get their own
    alert conditions instead of the old VM-only CPU+memory pair."""
    if not templates:
        return f"# No alert templates registered for {rname} ({rid}).\n"
    # `--condition` accepts a whitespace-separated string. The az CLI
    # canonical form is: "<aggregation> <metric> <operator> <threshold>".
    OPERATOR_TO_CLI = {"GreaterThan": ">", "LessThan": "<",
                       "GreaterThanOrEqual": ">=", "LessThanOrEqual": "<="}
    lines: list[str] = [
        "# Direct ARM · alert templates for " + rname,
        "# Run after approval — no git PR, changes land straight in Azure.",
    ]
    for t in templates:
        op = OPERATOR_TO_CLI.get(t.operator, t.operator)
        # ISO durations like PT10M → CLI wants "10m".
        window_cli = t.window.removeprefix("PT").lower()
        lines += [
            "az monitor metrics alert create \\",
            f"  --name 'alert-{rname}-{t.name_suffix}' \\",
            f"  --resource-group $(echo '{rid}' | awk -F'/' '{{print $5}}') \\",
            f"  --scopes '{rid}' \\",
            f"  --condition 'avg {t.metric} {op} {t.threshold}' \\",
            f"  --window-size {window_cli} --evaluation-frequency 1m \\",
            f"  --severity {t.severity} --description '{t.description}'",
        ]
    return "\n".join(lines) + "\n"


def _az_tag_degraded(rid: str, reason: str) -> str:
    return (
        f"# Direct ARM · mark resource as degraded with a matrix_status tag\n"
        f"az tag update --resource-id '{rid}' --operation merge --tags \\\n"
        f"  matrix_status=degraded \\\n"
        f"  matrix_reason='{reason or 'unknown'}' \\\n"
        f"  matrix_flagged={datetime.now(timezone.utc).date().isoformat()}\n"
    )
