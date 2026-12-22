"""Live Azure Cost Management integration.

Stage 7 (Cost Optimization) shipped with a static pricing table that
lets Matrix estimate future spend from an architecture. This endpoint
adds the *other* half — what the customer is actually paying RIGHT
NOW — by querying the Azure Cost Management Query API.

Endpoint:

    GET /api/cost/live?subscription_id=<sub>&resource_group=<rg>&window=MTD

Response:

    {
      "cloud": "azure",
      "subscription_id": "...",
      "resource_group": "...",
      "window": "MTD",
      "scanned_at": "2026-06-30T14:22:00Z",
      "stub": false,
      "stub_reason": "",
      "total_usd": 3820.12,
      "currency": "USD",
      "by_service": [
        {"service": "Databricks",       "monthly_usd": 1240.00, "share": 0.32},
        {"service": "Azure SQL",        "monthly_usd":  820.00, "share": 0.21},
        ...
      ],
      "top_resources": [
        {"resource_id": "/subscriptions/.../aks-prod", "monthly_usd": 480.00, "service": "Kubernetes Service"}
      ]
    }

Same auth + stub-fallback pattern as the compliance router:
  • Reads ARM_TENANT_ID / ARM_CLIENT_ID / ARM_CLIENT_SECRET from env
    (the same variables Terraform reads).
  • Falls back to a schema-valid, deterministic stub in mock mode OR
    when creds are missing OR when the Azure REST call fails, so the
    UI still renders. `stub=true` + `stub_reason` in the response
    surfaces the fallback state in the badge.

Docs for the Azure API used here:
  https://learn.microsoft.com/en-us/rest/api/cost-management/query/usage

Window options:
  • MTD  — Month-To-Date (default; matches the customer's current bill)
  • YTD  — Year-To-Date
  • Last30Days — trailing 30 days
"""
from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any, Literal

import httpx
from fastapi import APIRouter, Query
from pydantic import BaseModel, Field

from ..settings import settings

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/cost", tags=["cost"])

Window = Literal["MTD", "YTD", "Last30Days"]


# ── Response schema ────────────────────────────────────────────────

class ServiceCost(BaseModel):
    """One row per Azure service (Databricks / SQL / Storage / etc.)
    grouped from the Cost Management response."""
    service: str
    monthly_usd: float
    share: float  # 0..1 fraction of total
    # Per-row native billing-currency amount. Same value the Azure
    # Portal shows for this service. UI displays this directly when
    # the picker matches billing_currency, avoiding the FX-double-
    # count bug that produced 83× inflation on per-service rows.
    monthly_native: float = 0.0


class ResourceCost(BaseModel):
    """One row per resource id — surfaced as 'top expensive
    resources'. Truncated to the top 8 by default so the UI can
    render a leaderboard without a virtual scroll."""
    resource_id: str
    resource_name: str
    service: str
    monthly_usd: float
    # Native billing-currency amount for portal-exact display —
    # same purpose as ServiceCost.monthly_native.
    monthly_native: float = 0.0


class LiveSpendReport(BaseModel):
    cloud: Literal["azure", "aws"]
    subscription_id: str
    resource_group: str
    window: Window
    scanned_at: str
    stub: bool = False
    stub_reason: str = ""
    # `total_usd` is the USD-normalized total — safe to convert with
    # the FX rate the currency picker fetches. Cost Management's
    # `PreTaxCostUSD` metric supplies this directly, so no double-
    # conversion (a v1 bug: we sent billing-currency numbers labelled
    # as USD and the UI multiplied by 83, yielding 100x inflation).
    total_usd: float = 0.0
    currency: str = "USD"
    # Native billing currency the provider actually charges in
    # (INR for Indian subs, EUR for eurozone, etc.). Surfaced so
    # the UI can label the number honestly ("billed in INR · showing
    # USD equivalent") and skip conversion when the picker matches.
    billing_currency: str = "USD"
    # Same total in the billing currency — matches the number the
    # customer sees in the Azure Portal exactly. Used when the
    # picker == billing_currency to avoid FX-rate drift.
    total_native: float = 0.0
    by_service: list[ServiceCost] = Field(default_factory=list)
    top_resources: list[ResourceCost] = Field(default_factory=list)


# ── Endpoint ───────────────────────────────────────────────────────

Cloud = Literal["azure", "aws"]


@router.get("/live", response_model=LiveSpendReport)
async def get_live_spend(
    subscription_id: str = Query("", description="Azure subscription id (azure only) or AWS account id (aws only)."),
    resource_group: str = Query("", description="Optional RG scope (azure only) — ignored for AWS."),
    window: Window = Query("MTD"),
    cloud: Cloud = Query("azure", description="'azure' → Cost Management Query API; 'aws' → Cost Explorer get_cost_and_usage."),
    start_date: str = Query("", description="Custom range start (YYYY-MM-DD). When set with end_date, overrides `window`."),
    end_date: str = Query("", description="Custom range end (YYYY-MM-DD, inclusive). When set with start_date, overrides `window`."),
) -> LiveSpendReport:
    """Real-time cost read.

    Dispatch by ``cloud``:
      • ``azure`` → Cost Management Query API (client-credentials
        against ARM). ``subscription_id`` is the scope target.
      • ``aws``   → Cost Explorer via boto3.

    Time period:
      • Default: ``window=MTD`` (current month to date).
      • Custom: pass ``start_date`` + ``end_date`` as YYYY-MM-DD to
        query a specific range (e.g. last full month). When both
        are set, the ``window`` param is ignored.

    Missing creds / mock mode / API failure → schema-valid stub."""
    if settings.cloud_scan_mode == "mock":
        return _stub(subscription_id, resource_group, window, reason="cloud_scan_mode=mock", cloud=cloud)

    # Resolve custom range if provided (both dates required).
    custom_range: tuple[str, str] | None = None
    if start_date and end_date:
        custom_range = (start_date, end_date)

    if cloud == "aws":
        try:
            return await _query_aws_cost(window, custom_range)
        except Exception as e:  # pragma: no cover
            log.warning("cost.live.aws_failed err=%s", e)
            return _stub(subscription_id, resource_group, window, reason=f"aws query failed: {e}", cloud="aws")

    # Azure branch (default)
    if not subscription_id:
        return _stub(subscription_id, resource_group, window, reason="missing subscription_id", cloud="azure")

    try:
        return await _query_azure_cost(subscription_id, resource_group, window, custom_range)
    except Exception as e:  # pragma: no cover
        log.warning("cost.live.azure_failed sub=%s err=%s", subscription_id, e)
        return _stub(subscription_id, resource_group, window, reason=f"azure query failed: {e}", cloud="azure")


# ── Azure live path ────────────────────────────────────────────────

async def _query_azure_cost(
    sub_id: str, rg: str, window: Window,
    custom_range: tuple[str, str] | None = None,
) -> LiveSpendReport:
    """Query Cost Management's usage endpoint. Two grouping passes so
    we can populate BOTH by_service and top_resources without pulling
    the full detail dump (which can be huge on a real subscription)."""
    # Resolve creds via the shared ladder — env vars first, then the
    # Cloud Connection the customer configured through the Cloud
    # Connect UI. Without this fallback, the endpoint returned stub
    # data even when the customer had valid creds stored, producing
    # a wildly-wrong "₹2 lakh vs real ₹2k" mismatch after the
    # currency picker converted the stub dollars.
    from ._helpers import resolve_azure_creds
    creds = resolve_azure_creds(sub_id)
    if creds is None:
        raise RuntimeError(
            "No Azure SP credentials found. Either set "
            "ARM_TENANT_ID / ARM_CLIENT_ID / ARM_CLIENT_SECRET on the backend, "
            "or add a Cloud Connection for this subscription."
        )
    tenant, client_id, client_secret = creds
    token = await _acquire_arm_token(tenant, client_id, client_secret)

    scope = f"/subscriptions/{sub_id}"
    if rg:
        scope = f"{scope}/resourceGroups/{rg}"
    url = f"https://management.azure.com{scope}/providers/Microsoft.CostManagement/query?api-version=2023-11-01"

    # Query 1 — group by ServiceName.
    body_by_service = _query_body(
        window, group=[{"type": "Dimension", "name": "ServiceName"}],
        custom_range=custom_range,
    )
    # Query 2 — group by ResourceId (limited to 8 rows by our client-side sort).
    body_by_resource = _query_body(
        window, group=[{"type": "Dimension", "name": "ResourceId"}],
        custom_range=custom_range,
    )

    async with httpx.AsyncClient(timeout=30) as client:
        headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
        r1 = await client.post(url, headers=headers, json=body_by_service)
        r1.raise_for_status()
        r2 = await client.post(url, headers=headers, json=body_by_resource)
        r2.raise_for_status()

    by_service, native_total, billing_currency = _rows_to_service_costs(r1.json())
    top_resources = _rows_to_resource_costs(r2.json())
    total_usd = round(sum(s.monthly_usd for s in by_service), 2)
    for s in by_service:
        s.share = round(s.monthly_usd / total_usd, 4) if total_usd > 0 else 0.0

    return LiveSpendReport(
        cloud="azure",
        subscription_id=sub_id,
        resource_group=rg or "",
        window=window,
        scanned_at=datetime.now(timezone.utc).isoformat(),
        stub=False,
        total_usd=total_usd,
        currency="USD",
        billing_currency=billing_currency,
        total_native=native_total,
        by_service=by_service,
        top_resources=top_resources,
    )


def _query_body(
    window: Window, group: list[dict[str, str]],
    custom_range: tuple[str, str] | None = None,
) -> dict[str, Any]:
    """Build the Cost Management REST body.

    Uses ``type: "ActualCost"`` — the same query type the Azure Portal's
    Cost Analysis view fires by default. Includes reservation upfronts,
    marketplace charges, and refunds, so the total matches the number
    the customer sees in the Portal exactly.

    ``type: "Usage"`` (the old default) returned usage-only cost and
    excluded reservations, causing systematic under-reporting versus
    the Portal — that's why the Live Spend total didn't reconcile.

    Aggregates:
      • ``Cost``    — native billing currency (matches Portal).
      • ``CostUSD`` — USD-normalized (safe to convert via ECB FX).

    ``ActualCost`` uses the ``Cost`` metric name (not ``PreTaxCost``,
    which only exists on the ``Usage`` type).

    Two mutually-exclusive time modes:
      • ``timeframe`` — Azure's named windows. Includes:
          - ``MTD`` calendar month-to-date (Jul 1 → today)
          - ``BillingMonthToDate`` current invoice cycle (matches
            the Portal's default "This billing month" view)
          - ``TheLastBillingMonth`` prior full invoice cycle
          - ``YTD``, ``Last30Days``, ``Last7Days``, etc.
      • ``timePeriod`` — custom {from, to} range in ISO 8601.
    """
    body: dict[str, Any] = {
        "type": "ActualCost",
        "dataset": {
            "granularity": "None",
            "aggregation": {
                # Native billing currency — Portal-exact.
                "totalCost": {"name": "Cost", "function": "Sum"},
                # USD-normalized — safe to convert to any target via ECB.
                "totalCostUSD": {"name": "CostUSD", "function": "Sum"},
            },
            "grouping": group,
        },
    }
    if custom_range:
        start, end = custom_range
        body["timeframe"] = "Custom"
        body["timePeriod"] = {
            "from": f"{start}T00:00:00Z",
            "to": f"{end}T23:59:59Z",
        }
    else:
        body["timeframe"] = window
    return body


def _cm_columns(payload: dict[str, Any]) -> tuple[dict[str, Any], dict[str, int]]:
    """Extract `properties` + a case-insensitive column-name → index
    map.

    For ``type: "ActualCost"`` queries the columns are ``Cost``,
    ``CostUSD``, ``Currency``, plus any grouped dimensions
    (ServiceName / ResourceId). For older ``type: "Usage"`` queries
    the columns were ``PreTaxCost`` / ``PreTaxCostUSD`` — we support
    both so callers can switch types without breaking parsers."""
    props = payload.get("properties", {}) or {}
    col_names = [str(c.get("name", "")) for c in props.get("columns", [])]
    idx = {name.lower(): i for i, name in enumerate(col_names)}
    return props, idx


def _parse_currency(props: dict[str, Any], idx: dict[str, int]) -> str:
    """Read the Currency column from the first data row. Cost
    Management always returns the same currency for every row of a
    single-sub query, so sampling row 0 is safe."""
    if "currency" not in idx:
        return "USD"
    rows = props.get("rows", [])
    if not rows:
        return "USD"
    try:
        val = str(rows[0][idx["currency"]] or "").strip().upper()
        return val or "USD"
    except (IndexError, TypeError):
        return "USD"


def _rows_to_service_costs(payload: dict[str, Any]) -> tuple[list[ServiceCost], float, str]:
    """Parse a group-by-ServiceName response.

    Returns a triple:
      • ``rows``     — per-service USD-normalized costs (drives the
                        pie / bar chart).
      • ``native_total`` — total in the customer's billing currency
                        (matches the Azure Portal number exactly).
      • ``billing_currency`` — the customer's billing currency code.
    """
    props, idx = _cm_columns(payload)
    if not idx:
        return ([], 0.0, "USD")
    # ActualCost columns: Cost / CostUSD / Currency + dimensions.
    # Fall back to PreTaxCost / PreTaxCostUSD for legacy Usage-type
    # responses so switching type doesn't break callers.
    cost_native_idx = idx.get("cost", idx.get("pretaxcost", 0))
    cost_usd_idx = idx.get("costusd", idx.get("pretaxcostusd", cost_native_idx))
    service_idx = idx.get("servicename", 1)

    billing_currency = _parse_currency(props, idx)
    # Whether Cost Management actually returned a distinct USD column.
    # Some subscription types don't expose CostUSD (or PreTaxCostUSD).
    # In those cases the USD idx resolves to the same column as native,
    # meaning we don't have real USD.
    have_usd_column = (
        (idx.get("costusd") is not None and idx.get("costusd") != cost_native_idx)
        or (idx.get("pretaxcostusd") is not None and idx.get("pretaxcostusd") != cost_native_idx)
    )
    native_total = 0.0
    out: list[ServiceCost] = []
    for row in props.get("rows", []):
        try:
            cost_usd = float(row[cost_usd_idx]) if have_usd_column else 0.0
        except (TypeError, ValueError, IndexError):
            cost_usd = 0.0
        try:
            cost_native = float(row[cost_native_idx])
        except (TypeError, ValueError, IndexError):
            cost_native = 0.0
        native_total += cost_native
        service = str(row[service_idx]) if len(row) > service_idx else "(unknown)"
        # Store both. The UI prefers `monthly_native` when the picker
        # matches the sub's billing_currency — exact portal match —
        # and falls back to `monthly_usd` + FX conversion otherwise.
        out.append(ServiceCost(
            service=service,
            monthly_usd=round(cost_usd, 2),
            monthly_native=round(cost_native, 2),
            share=0.0,
        ))
    # Sort + filter by native (always present), not USD (may be zero
    # on subs without PreTaxCostUSD). Sorting by USD hid all the
    # per-service rows when the USD column returned all zeros.
    out = [s for s in out if s.monthly_native > 0]
    out.sort(key=lambda s: s.monthly_native, reverse=True)
    return (out, round(native_total, 2), billing_currency)


def _rows_to_resource_costs(payload: dict[str, Any]) -> list[ResourceCost]:
    """Same idea as `_rows_to_service_costs` but per-resource. Stores
    both USD and native amounts; UI picks which to display."""
    props, idx = _cm_columns(payload)
    if not idx:
        return []
    cost_native_idx = idx.get("cost", idx.get("pretaxcost", 0))
    cost_usd_idx = idx.get("costusd", idx.get("pretaxcostusd", cost_native_idx))
    have_usd_column = (
        (idx.get("costusd") is not None and idx.get("costusd") != cost_native_idx)
        or (idx.get("pretaxcostusd") is not None and idx.get("pretaxcostusd") != cost_native_idx)
    )
    rid_idx = idx.get("resourceid", 1)
    out: list[ResourceCost] = []
    for row in props.get("rows", []):
        try:
            cost_usd = float(row[cost_usd_idx]) if have_usd_column else 0.0
        except (TypeError, ValueError, IndexError):
            cost_usd = 0.0
        try:
            cost_native = float(row[cost_native_idx])
        except (TypeError, ValueError, IndexError):
            cost_native = 0.0
        rid = str(row[rid_idx]) if len(row) > rid_idx else ""
        segments = rid.split("/")
        name = segments[-1] if segments else rid or "(unknown)"
        service = "unknown"
        for i, seg in enumerate(segments):
            if seg.lower() == "providers" and i + 2 < len(segments):
                service = segments[i + 2]
                break
        out.append(ResourceCost(
            resource_id=rid, resource_name=name, service=service,
            monthly_usd=round(cost_usd, 2),
            monthly_native=round(cost_native, 2),
        ))
    # Sort by native — same reason as ServiceCost: USD column may be
    # all zeros on some Azure subs.
    out = [r for r in out if r.monthly_native > 0]
    out.sort(key=lambda r: r.monthly_native, reverse=True)
    return out[:8]


async def _acquire_arm_token(tenant: str, client_id: str, client_secret: str) -> str:
    """OAuth2 client-credentials grant against ARM. Same helper the
    governance router uses — duplicated here so cost is independent
    of the governance code path."""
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


# ── Stub path ──────────────────────────────────────────────────────

def _stub(
    sub_id: str, rg: str, window: Window, reason: str, cloud: Cloud = "azure",
) -> LiveSpendReport:
    """Deterministic stub — realistic-looking spend so the UI renders
    in mock mode / offline / missing-creds. Cloud-aware: Azure services
    for ``cloud=azure``, AWS services for ``cloud=aws``. Numbers are
    keyed on the sub_id hash so different customers don't see the same
    fake bill."""
    seed = sum(ord(c) for c in (sub_id or f"matrix-demo-{cloud}")) or 42
    base = 1200 + (seed % 800)  # ~$1200-$2000/mo baseline

    if cloud == "aws":
        # Typical AWS enterprise breakdown — EC2/RDS/S3/EKS/CloudWatch
        # weighted like a mid-size platform bill.
        weights = [
            ("Amazon EC2", 0.28),
            ("Amazon RDS", 0.16),
            ("Amazon EKS", 0.12),
            ("Amazon S3", 0.10),
            ("Amazon CloudFront", 0.07),
            ("AWS Lambda", 0.06),
            ("Amazon DynamoDB", 0.05),
            ("Amazon CloudWatch", 0.05),
            ("AWS Key Management Service", 0.02),
            ("Elastic Load Balancing", 0.05),
            ("AWS Data Transfer", 0.04),
        ]
        by_service = [
            ServiceCost(service=name, monthly_usd=round(base * w, 2), share=w)
            for name, w in weights
        ]
        total = round(sum(s.monthly_usd for s in by_service), 2)
        acct = sub_id or "123456789012"
        top = [
            ResourceCost(
                resource_id=f"arn:aws:ec2:us-east-1:{acct}:instance/i-{'0'*10}42a",
                resource_name="prod-web-fleet", service="AmazonEC2",
                monthly_usd=round(base * 0.22, 2),
            ),
            ResourceCost(
                resource_id=f"arn:aws:rds:us-east-1:{acct}:cluster:prod-orders",
                resource_name="prod-orders", service="AmazonRDS",
                monthly_usd=round(base * 0.14, 2),
            ),
            ResourceCost(
                resource_id=f"arn:aws:eks:us-east-1:{acct}:cluster/prod-cluster",
                resource_name="prod-cluster", service="AmazonEKS",
                monthly_usd=round(base * 0.11, 2),
            ),
            ResourceCost(
                resource_id=f"arn:aws:s3:::acme-prod-data-lake",
                resource_name="acme-prod-data-lake", service="AmazonS3",
                monthly_usd=round(base * 0.09, 2),
            ),
            ResourceCost(
                resource_id=f"arn:aws:elasticloadbalancing:us-east-1:{acct}:loadbalancer/app/prod-alb/{'0'*16}",
                resource_name="prod-alb", service="ElasticLoadBalancing",
                monthly_usd=round(base * 0.04, 2),
            ),
        ]
        return LiveSpendReport(
            cloud="aws",
            subscription_id=sub_id or "(none)",
            resource_group="",  # AWS has no direct RG equivalent
            window=window,
            scanned_at=datetime.now(timezone.utc).isoformat(),
            stub=True,
            stub_reason=reason,
            total_usd=total,
            currency="USD",
            # Stub is deterministic USD — no separate billing currency.
            billing_currency="USD",
            total_native=total,
            by_service=by_service,
            top_resources=top,
        )

    # Azure branch
    weights = [
        ("Azure Databricks", 0.30),
        ("Azure Kubernetes Service", 0.18),
        ("Azure SQL Database", 0.12),
        ("Storage", 0.08),
        ("Azure Data Lake Storage Gen2", 0.07),
        ("Virtual Machines", 0.07),
        ("Log Analytics", 0.05),
        ("Azure Firewall", 0.05),
        ("Key Vault", 0.02),
        ("Application Gateway", 0.04),
        ("Bandwidth", 0.02),
    ]
    by_service = [
        ServiceCost(service=name, monthly_usd=round(base * w, 2), share=w)
        for name, w in weights
    ]
    total = round(sum(s.monthly_usd for s in by_service), 2)
    top = [
        ResourceCost(
            resource_id=f"/subscriptions/{sub_id or 'demo'}/resourceGroups/{rg or 'demo-rg'}/providers/Microsoft.Databricks/workspaces/dbx-prod",
            resource_name="dbx-prod", service="Microsoft.Databricks", monthly_usd=round(base * 0.28, 2),
        ),
        ResourceCost(
            resource_id=f"/subscriptions/{sub_id or 'demo'}/resourceGroups/{rg or 'demo-rg'}/providers/Microsoft.ContainerService/managedClusters/aks-prod",
            resource_name="aks-prod", service="Microsoft.ContainerService", monthly_usd=round(base * 0.17, 2),
        ),
        ResourceCost(
            resource_id=f"/subscriptions/{sub_id or 'demo'}/resourceGroups/{rg or 'demo-rg'}/providers/Microsoft.Sql/servers/sql-prod",
            resource_name="sql-prod", service="Microsoft.Sql", monthly_usd=round(base * 0.11, 2),
        ),
        ResourceCost(
            resource_id=f"/subscriptions/{sub_id or 'demo'}/resourceGroups/{rg or 'demo-rg'}/providers/Microsoft.Storage/storageAccounts/adlsprod",
            resource_name="adlsprod", service="Microsoft.Storage", monthly_usd=round(base * 0.07, 2),
        ),
        ResourceCost(
            resource_id=f"/subscriptions/{sub_id or 'demo'}/resourceGroups/{rg or 'demo-rg'}/providers/Microsoft.Network/azureFirewalls/fw-hub",
            resource_name="fw-hub", service="Microsoft.Network", monthly_usd=round(base * 0.05, 2),
        ),
    ]
    return LiveSpendReport(
        cloud="azure",
        subscription_id=sub_id or "(none)",
        resource_group=rg or "",
        window=window,
        scanned_at=datetime.now(timezone.utc).isoformat(),
        stub=True,
        stub_reason=reason,
        total_usd=total,
        currency="USD",
        billing_currency="USD",
        total_native=total,
        by_service=by_service,
        top_resources=top,
    )


# ── AWS live path ──────────────────────────────────────────────────

# Cost Explorer maps Window → timeframe start/end pair. Kept small +
# in one place so we don't leak boto3 date arithmetic into the request
# handler. `Last30Days` = trailing 30 days including today.
def _aws_time_period(window: Window) -> dict[str, str]:
    from datetime import date, timedelta
    today = date.today()
    if window == "MTD":
        start = today.replace(day=1)
    elif window == "YTD":
        start = today.replace(month=1, day=1)
    else:  # Last30Days
        start = today - timedelta(days=30)
    # Cost Explorer's End is EXCLUSIVE — pass today, so we include
    # yesterday's finalised usage (today is still open, CE returns
    # partial numbers for it anyway).
    return {"Start": start.isoformat(), "End": today.isoformat()}


async def _query_aws_cost(
    window: Window,
    custom_range: tuple[str, str] | None = None,
) -> LiveSpendReport:
    """Query AWS Cost Explorer via boto3.

    Time period: named window (MTD / YTD / Last30Days) OR a custom
    (start, end) tuple as YYYY-MM-DD. Custom overrides window."""
    try:
        import boto3  # imported lazily so backend boots without boto3 installed
    except ImportError as e:
        raise RuntimeError(
            "boto3 not installed on the backend container. Add `boto3` "
            "to backend/requirements.txt to enable AWS Cost Explorer."
        ) from e

    # boto3 is sync — run the calls on the default thread executor so
    # we don't block the event loop.
    import asyncio
    loop = asyncio.get_running_loop()

    def _fetch() -> LiveSpendReport:
        client = boto3.client("ce")  # picks up standard AWS creds chain
        # Cost Explorer TimePeriod is {Start, End}; End is exclusive.
        # Add one day to the custom end so a "June 2026" query
        # includes 2026-06-30 inclusively.
        if custom_range:
            from datetime import date, timedelta
            try:
                end_incl = date.fromisoformat(custom_range[1])
                time_period = {
                    "Start": custom_range[0],
                    "End": (end_incl + timedelta(days=1)).isoformat(),
                }
            except ValueError:
                time_period = _aws_time_period(window)
        else:
            time_period = _aws_time_period(window)

        r1 = client.get_cost_and_usage(
            TimePeriod=time_period,
            Granularity="MONTHLY" if window != "Last30Days" else "DAILY",
            Metrics=["UnblendedCost"],
            GroupBy=[{"Type": "DIMENSION", "Key": "SERVICE"}],
        )
        r2 = client.get_cost_and_usage(
            TimePeriod=time_period,
            Granularity="MONTHLY" if window != "Last30Days" else "DAILY",
            Metrics=["UnblendedCost"],
            GroupBy=[{"Type": "DIMENSION", "Key": "USAGE_TYPE_GROUP"}],
        )

        by_service = _aws_rows_to_service_costs(r1)
        top_resources = _aws_rows_to_top_resources(r2)
        total = round(sum(s.monthly_usd for s in by_service), 2)
        for s in by_service:
            s.share = round(s.monthly_usd / total, 4) if total > 0 else 0.0

        # Best-effort caller account id — Cost Explorer doesn't return
        # it, so we call sts.get_caller_identity. Failures are non-fatal
        # (the account id is a nicety, not a correctness requirement).
        try:
            sts = boto3.client("sts")
            account_id = sts.get_caller_identity().get("Account", "")
        except Exception:
            account_id = ""

        return LiveSpendReport(
            cloud="aws",
            subscription_id=account_id,
            resource_group="",
            window=window,
            scanned_at=datetime.now(timezone.utc).isoformat(),
            stub=False,
            total_usd=total,
            currency="USD",
            # AWS Cost Explorer's UnblendedCost is already in USD by
            # default (Cost Explorer supports currency conversion via
            # a separate config; enterprise account with an INR
            # currency setting would need us to query it). For MVP
            # both fields = USD.
            billing_currency="USD",
            total_native=total,
            by_service=by_service,
            top_resources=top_resources,
        )

    return await loop.run_in_executor(None, _fetch)


def _aws_rows_to_service_costs(resp: dict[str, Any]) -> list[ServiceCost]:
    """Flatten Cost Explorer's ResultsByTime → per-service totals.
    CE returns one entry per time bucket; we sum across buckets since
    the endpoint is scoped to a single window."""
    totals: dict[str, float] = {}
    for bucket in resp.get("ResultsByTime", []):
        for g in bucket.get("Groups", []):
            keys = g.get("Keys", [])
            svc = keys[0] if keys else "(unknown)"
            amt = 0.0
            try:
                amt = float(g.get("Metrics", {}).get("UnblendedCost", {}).get("Amount", "0"))
            except (TypeError, ValueError):
                amt = 0.0
            totals[svc] = totals.get(svc, 0.0) + amt
    out = [
        ServiceCost(service=svc, monthly_usd=round(v, 2), share=0.0)
        for svc, v in totals.items() if v > 0
    ]
    out.sort(key=lambda s: s.monthly_usd, reverse=True)
    return out


def _aws_rows_to_top_resources(resp: dict[str, Any]) -> list[ResourceCost]:
    """Cost Explorer doesn't expose ARN-level breakdown here (that's
    the CUR export flow — S3, async, big). USAGE_TYPE_GROUP is the
    closest proxy at the sync query API and works fine for the
    'top expensive things' leaderboard the UI shows."""
    totals: dict[str, float] = {}
    for bucket in resp.get("ResultsByTime", []):
        for g in bucket.get("Groups", []):
            keys = g.get("Keys", [])
            group = keys[0] if keys else "(unknown)"
            amt = 0.0
            try:
                amt = float(g.get("Metrics", {}).get("UnblendedCost", {}).get("Amount", "0"))
            except (TypeError, ValueError):
                amt = 0.0
            totals[group] = totals.get(group, 0.0) + amt
    rows = sorted(totals.items(), key=lambda kv: kv[1], reverse=True)[:8]
    return [
        ResourceCost(
            resource_id=group, resource_name=group,
            service=group.split(":", 1)[0] if ":" in group else group,
            monthly_usd=round(v, 2),
        )
        for group, v in rows if v > 0
    ]
