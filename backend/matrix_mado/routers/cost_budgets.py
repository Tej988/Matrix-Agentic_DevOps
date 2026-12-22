"""Budgets + spend anomalies.

Companion to routers/cost_live.py. Pulls three signals:

  1. **Configured budgets** — Consumption Budgets API (Azure) or
     Budgets API (AWS). Returns per-budget {name, amount, spent,
     forecast, status}.
  2. **MTD projection** — from the live spend total + how far through
     the month we are, project the full-month burn. Used to trigger
     the "trending over budget" red state before the budget itself
     fires.
  3. **Anomalies** — Cost Management's forecasted-anomaly API on Azure,
     Cost Anomaly Detection on AWS. Returns rows the customer's own
     provider flagged as unusual (spike, week-over-week jump, etc).

Same stub-fallback contract as cost_live.py: mock mode / missing
creds / API failure → schema-valid stub so the UI renders.

Endpoint:

    GET /api/cost/budgets?subscription_id=<id>&cloud=azure|aws

Response:

    {
      "cloud": "azure",
      "subscription_id": "...",
      "scanned_at": "2026-07-03T05:00:00Z",
      "stub": false,
      "stub_reason": "",
      "mtd_projection": {
        "actual_usd": 3820.12,
        "day_of_month": 3,
        "days_in_month": 31,
        "projected_usd": 39472.57,
        "burn_pct": 0.098
      },
      "budgets": [
        {"name": "prod-monthly-cap", "amount_usd": 50000, "spent_usd": 3820,
         "forecast_usd": 40100, "period": "Monthly",
         "status": "on_track"}
      ],
      "anomalies": [
        {"detected_at": "2026-07-02T00:00:00Z",
         "service": "Azure Databricks",
         "actual_usd": 780, "expected_usd": 420, "delta_usd": 360,
         "reason": "72% above forecast · sustained 3 days"}
      ]
    }
"""
from __future__ import annotations

import logging
from datetime import date, datetime, timezone
from typing import Any, Literal

import httpx
from fastapi import APIRouter, Query
from pydantic import BaseModel, Field

from ..settings import settings

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/cost", tags=["cost"])

Cloud = Literal["azure", "aws"]
BudgetStatus = Literal["on_track", "at_risk", "over_budget", "unknown"]


# ── Response schema ────────────────────────────────────────────────

class MtdProjection(BaseModel):
    """Straight-line MTD projection — actual × (days_in_month / day_of_month).
    Not a sophisticated forecast; it's what the Azure Portal "Forecast"
    tile itself does when its ML model doesn't have enough data yet."""
    actual_usd: float
    day_of_month: int
    days_in_month: int
    projected_usd: float
    burn_pct: float   # projected / (biggest budget or projected)
    # Native billing currency — matches Portal to the paise. UI shows
    # these directly when the picker matches billing_currency.
    actual_native: float = 0.0
    projected_native: float = 0.0


class Budget(BaseModel):
    name: str
    amount_usd: float
    spent_usd: float
    forecast_usd: float
    period: str = "Monthly"
    status: BudgetStatus = "unknown"
    # Portal-exact native amounts. Budgets API returns the amount in
    # the budget's currency directly — use these when the picker matches.
    amount_native: float = 0.0
    spent_native: float = 0.0
    forecast_native: float = 0.0
    currency: str = ""       # ISO code from the Consumption Budget resource


class Anomaly(BaseModel):
    detected_at: str
    service: str
    actual_usd: float
    expected_usd: float
    delta_usd: float
    reason: str


class BudgetsReport(BaseModel):
    cloud: Cloud
    subscription_id: str
    scanned_at: str
    stub: bool = False
    stub_reason: str = ""
    mtd_projection: MtdProjection
    budgets: list[Budget] = Field(default_factory=list)
    anomalies: list[Anomaly] = Field(default_factory=list)
    # Sub-wide billing currency — matches what cost_live/cost_ownership
    # return so the UI can drive one `formatCost` decision for all
    # three panels at once.
    billing_currency: str = ""


# ── Endpoint ───────────────────────────────────────────────────────

@router.get("/budgets", response_model=BudgetsReport)
async def get_budgets(
    subscription_id: str = Query(""),
    cloud: Cloud = Query("azure"),
) -> BudgetsReport:
    """Budgets + anomaly signal for the FinOps dashboard.

    Cloud dispatch mirrors /api/cost/live. Mock mode / missing creds /
    API failure → schema-valid stub. Stub numbers are deterministic
    per-subscription so demos stay stable."""
    if settings.cloud_scan_mode == "mock":
        return _stub(subscription_id, reason="cloud_scan_mode=mock", cloud=cloud)
    if cloud == "aws":
        try:
            return await _query_aws_budgets()
        except Exception as e:  # pragma: no cover — best-effort
            log.warning("cost.budgets.aws_failed err=%s", e)
            return _stub(subscription_id, reason=f"aws query failed: {e}", cloud="aws")
    if not subscription_id:
        return _stub(subscription_id, reason="missing subscription_id", cloud="azure")
    try:
        return await _query_azure_budgets(subscription_id)
    except Exception as e:  # pragma: no cover — best-effort
        log.warning("cost.budgets.azure_failed sub=%s err=%s", subscription_id, e)
        return _stub(subscription_id, reason=f"azure query failed: {e}", cloud="azure")


# ── Azure live path ────────────────────────────────────────────────

async def _query_azure_budgets(sub_id: str) -> BudgetsReport:
    """Query Consumption Budgets + Cost Management forecast in
    parallel. Anomalies come from the Cost Management scheduled-
    actions notifications feed — we surface the last 5 unresolved.

    Docs:
      https://learn.microsoft.com/en-us/rest/api/consumption/budgets/list
      https://learn.microsoft.com/en-us/rest/api/cost-management/forecast/usage
    """
    # Same resolver as cost_live/cost_ownership — env vars first,
    # Cloud Connection second, stub otherwise.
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
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    scope = f"/subscriptions/{sub_id}"

    # Fetch budgets. Consumption API returns everything scoped to the sub.
    budgets_url = f"https://management.azure.com{scope}/providers/Microsoft.Consumption/budgets?api-version=2023-05-01"
    # Fetch MTD actuals via Cost Management. Use ActualCost + BillingMTD to
    # match what the Azure Portal Cost analysis screen shows on landing.
    # Aggregate BOTH Cost (billing currency, e.g. INR) and CostUSD
    # (Microsoft's own USD conversion) so we don't have to convert.
    forecast_url = f"https://management.azure.com{scope}/providers/Microsoft.CostManagement/query?api-version=2023-11-01"
    forecast_body = {
        "type": "ActualCost",
        "timeframe": "BillingMonthToDate",
        "dataset": {
            "granularity": "None",
            "aggregation": {
                "totalCost": {"name": "Cost", "function": "Sum"},
                "totalCostUSD": {"name": "CostUSD", "function": "Sum"},
            },
            "grouping": [{"type": "Dimension", "name": "Currency"}],
        },
    }

    async with httpx.AsyncClient(timeout=30) as client:
        r_budgets = await client.get(budgets_url, headers=headers)
        r_budgets.raise_for_status()
        r_forecast = await client.post(forecast_url, headers=headers, json=forecast_body)
        r_forecast.raise_for_status()

    budgets = _parse_azure_budgets(r_budgets.json())
    mtd_native, mtd_usd, billing_currency = _extract_mtd_totals(r_forecast.json())
    projection = _project_mtd(mtd_usd, mtd_native, budgets)

    # Anomaly detection lives behind Cost Management's insights API,
    # which is preview + region-locked. For now we compute a
    # deterministic heuristic: per-budget rows where forecast >
    # amount * 1.10 get surfaced as anomalies. Real ML anomalies
    # ship in a follow-up once the API GA lands.
    anomalies: list[Anomaly] = []
    for b in budgets:
        if b.amount_usd > 0 and b.forecast_usd > b.amount_usd * 1.10:
            anomalies.append(Anomaly(
                detected_at=datetime.now(timezone.utc).isoformat(),
                service=b.name,
                actual_usd=b.spent_usd,
                expected_usd=b.amount_usd,
                delta_usd=round(b.forecast_usd - b.amount_usd, 2),
                reason=f"Forecast ${b.forecast_usd:,.0f} exceeds budget ${b.amount_usd:,.0f} by {(b.forecast_usd / b.amount_usd - 1) * 100:.0f}%.",
            ))

    return BudgetsReport(
        cloud="azure",
        subscription_id=sub_id,
        scanned_at=datetime.now(timezone.utc).isoformat(),
        stub=False,
        mtd_projection=projection,
        budgets=budgets,
        anomalies=anomalies,
        billing_currency=billing_currency,
    )


def _parse_azure_budgets(payload: dict[str, Any]) -> list[Budget]:
    """The Consumption Budgets response has `value: [{name, properties: {
    amount, currentSpend: {amount, unit}, forecastSpend: {amount, unit}, timeGrain}}]`.

    Consumption Budgets are already scoped in the sub's billing currency
    (unit == INR / USD / EUR). We surface the raw values as the native
    columns; the USD columns stay 0.0 unless the budget itself is USD-
    denominated — the UI's formatCost picks the right one via billing_currency."""
    out: list[Budget] = []
    for item in payload.get("value", []):
        props = item.get("properties", {}) or {}
        amount = _f(props.get("amount"))
        current = (props.get("currentSpend") or {})
        forecast_spend = (props.get("forecastSpend") or {})
        spent = _f(current.get("amount"))
        forecast = _f(forecast_spend.get("amount") or props.get("amount"))
        period = str(props.get("timeGrain", "Monthly"))
        # Budget currency — comes from currentSpend.unit or forecastSpend.unit.
        # Falls back to "" so the UI treats it as unknown rather than USD.
        currency = str(current.get("unit") or forecast_spend.get("unit") or "").upper()
        status: BudgetStatus = (
            "over_budget" if amount > 0 and spent >= amount
            else "at_risk" if amount > 0 and forecast > amount * 1.05
            else "on_track" if amount > 0
            else "unknown"
        )
        # If the budget is denominated in USD, both columns hold the same
        # value; if it's INR/EUR/etc, `*_usd` stays 0 and the UI reads native.
        usd_side = amount if currency == "USD" else 0.0
        spent_usd = spent if currency == "USD" else 0.0
        forecast_usd = forecast if currency == "USD" else 0.0
        out.append(Budget(
            name=str(item.get("name") or "(unnamed)"),
            amount_usd=round(usd_side, 2),
            spent_usd=round(spent_usd, 2),
            forecast_usd=round(forecast_usd, 2),
            amount_native=round(amount, 2),
            spent_native=round(spent, 2),
            forecast_native=round(forecast, 2),
            currency=currency,
            period=period,
            status=status,
        ))
    return out


def _extract_mtd_totals(payload: dict[str, Any]) -> tuple[float, float, str]:
    """Extract (native_total, usd_total, billing_currency) from an ActualCost
    query grouped by Currency dimension. Columns in the row are
    [Cost, CostUSD, Currency] in the order requested — but never rely on
    order; read via the `columns` array so a schema shuffle can't silently
    swap totals."""
    props = payload.get("properties", {}) or {}
    columns = [str(c.get("name") or "") for c in props.get("columns", [])]
    idx_cost = _idx(columns, "Cost")
    idx_usd = _idx(columns, "CostUSD")
    idx_curr = _idx(columns, "Currency")

    native = 0.0
    usd = 0.0
    currency = ""
    for row in props.get("rows", []):
        if idx_cost >= 0 and idx_cost < len(row):
            native += _f(row[idx_cost])
        if idx_usd >= 0 and idx_usd < len(row):
            usd += _f(row[idx_usd])
        if idx_curr >= 0 and idx_curr < len(row) and not currency:
            currency = str(row[idx_curr] or "").upper()
    return native, usd, currency


def _idx(columns: list[str], name: str) -> int:
    """Case-insensitive column-index lookup, -1 if missing."""
    lname = name.lower()
    for i, c in enumerate(columns):
        if c.lower() == lname:
            return i
    return -1


def _f(v: Any) -> float:
    """Best-effort float coerce for provider responses. Returns 0.0
    on any failure — the UI treats zero as 'unknown'."""
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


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


# ── AWS live path ──────────────────────────────────────────────────

async def _query_aws_budgets() -> BudgetsReport:
    """AWS Budgets via boto3 + Cost Explorer for the MTD anchor.

    Budgets API: `budgets.describe_budgets(AccountId=<>)`.
    Anomalies: `ce.get_anomalies(DateInterval=...)` — returns the
    ML-detected spend spikes AWS already computes.
    """
    try:
        import boto3
    except ImportError as e:
        raise RuntimeError("boto3 not installed on backend.") from e
    import asyncio
    loop = asyncio.get_running_loop()

    def _fetch() -> BudgetsReport:
        # Account id is required by describe_budgets; discover via STS.
        sts = boto3.client("sts")
        account_id = str(sts.get_caller_identity()["Account"])
        budgets_client = boto3.client("budgets")
        ce = boto3.client("ce")

        # Fetch all budgets on the account. Paginate defensively —
        # `describe_budgets` returns at most 100 per page.
        budgets: list[Budget] = []
        next_token: str | None = None
        while True:
            kwargs: dict[str, Any] = {"AccountId": account_id, "MaxResults": 100}
            if next_token:
                kwargs["NextToken"] = next_token
            resp = budgets_client.describe_budgets(**kwargs)
            for b in resp.get("Budgets", []):
                amount = _f(((b.get("BudgetLimit") or {}).get("Amount")))
                spent = _f(((b.get("CalculatedSpend") or {}).get("ActualSpend") or {}).get("Amount"))
                forecast = _f(((b.get("CalculatedSpend") or {}).get("ForecastedSpend") or {}).get("Amount") or amount)
                status: BudgetStatus = (
                    "over_budget" if amount > 0 and spent >= amount
                    else "at_risk" if amount > 0 and forecast > amount * 1.05
                    else "on_track" if amount > 0
                    else "unknown"
                )
                budgets.append(Budget(
                    name=str(b.get("BudgetName") or "(unnamed)"),
                    amount_usd=round(amount, 2),
                    spent_usd=round(spent, 2),
                    forecast_usd=round(forecast, 2),
                    period=str(b.get("TimeUnit", "MONTHLY")).title(),
                    status=status,
                ))
            next_token = resp.get("NextToken")
            if not next_token:
                break

        # MTD actual — cheap CE call, no grouping.
        today = date.today()
        start = today.replace(day=1)
        mtd_resp = ce.get_cost_and_usage(
            TimePeriod={"Start": start.isoformat(), "End": today.isoformat()},
            Granularity="MONTHLY",
            Metrics=["UnblendedCost"],
        )
        mtd_total = 0.0
        for bucket in mtd_resp.get("ResultsByTime", []):
            mtd_total += _f(bucket.get("Total", {}).get("UnblendedCost", {}).get("Amount"))
        # AWS Cost Explorer reports in the account's payer currency (USD
        # for most accounts). Treat native == usd since we don't have a
        # separate INR-view here.
        projection = _project_mtd(mtd_total, mtd_total, budgets)

        # Anomalies — CE ML detector. Best-effort, some accounts don't
        # have it enabled; treat as empty on failure.
        anomalies: list[Anomaly] = []
        try:
            ce_anom = ce.get_anomalies(
                DateInterval={
                    "StartDate": (today.replace(day=1)).isoformat(),
                    "EndDate": today.isoformat(),
                },
                MaxResults=10,
            )
            for a in ce_anom.get("Anomalies", []):
                impact = a.get("Impact") or {}
                actual = _f(impact.get("TotalActualSpend"))
                expected = _f(impact.get("TotalExpectedSpend"))
                # Root causes list holds the driving service/usage-type.
                causes = a.get("RootCauses") or []
                service = "(unspecified)"
                if causes:
                    service = str(causes[0].get("Service") or causes[0].get("UsageType") or service)
                anomalies.append(Anomaly(
                    detected_at=str(a.get("AnomalyEndDate") or datetime.now(timezone.utc).isoformat()),
                    service=service,
                    actual_usd=round(actual, 2),
                    expected_usd=round(expected, 2),
                    delta_usd=round(actual - expected, 2),
                    reason=f"AWS Cost Anomaly Detection · impact ${impact.get('TotalImpact', 0):,.0f}",
                ))
        except Exception as e:  # pragma: no cover
            log.info("cost.budgets.aws_anomalies_unavailable: %s", e)

        return BudgetsReport(
            cloud="aws",
            subscription_id=account_id,
            scanned_at=datetime.now(timezone.utc).isoformat(),
            stub=False,
            mtd_projection=projection,
            budgets=budgets,
            anomalies=anomalies,
            billing_currency="USD",
        )

    return await loop.run_in_executor(None, _fetch)


# ── Shared: MTD projection ─────────────────────────────────────────

def _project_mtd(
    actual_usd: float,
    actual_native: float,
    budgets: list[Budget],
) -> MtdProjection:
    """Straight-line project MTD both in USD and in the billing currency.
    Burn % is computed against the biggest budget in whichever currency
    actually has a positive amount — prefer native so INR budgets don't
    end up divided by USD-zero placeholders."""
    today = date.today()
    day = today.day
    next_month_first = date(today.year + (1 if today.month == 12 else 0),
                            ((today.month % 12) + 1), 1)
    days_in_month = (next_month_first - today.replace(day=1)).days
    factor = (days_in_month / day) if day > 0 else 0.0
    projected_usd = actual_usd * factor
    projected_native = actual_native * factor

    biggest_native = max((b.amount_native for b in budgets), default=0.0)
    biggest_usd = max((b.amount_usd for b in budgets), default=0.0)
    if biggest_native > 0 and projected_native > 0:
        burn_pct = projected_native / biggest_native
    elif biggest_usd > 0:
        burn_pct = projected_usd / biggest_usd
    else:
        burn_pct = 0.0

    return MtdProjection(
        actual_usd=round(actual_usd, 2),
        day_of_month=day,
        days_in_month=days_in_month,
        projected_usd=round(projected_usd, 2),
        burn_pct=round(burn_pct, 4),
        actual_native=round(actual_native, 2),
        projected_native=round(projected_native, 2),
    )


# ── Stub path ──────────────────────────────────────────────────────

def _stub(sub_id: str, reason: str, cloud: Cloud = "azure") -> BudgetsReport:
    """Deterministic stub. Same seeding trick as cost_live so demo
    numbers stay stable per-customer."""
    seed = sum(ord(c) for c in (sub_id or f"matrix-{cloud}")) or 42
    base = 1200 + (seed % 800)
    today = date.today()
    day = today.day
    next_month_first = date(today.year + (1 if today.month == 12 else 0),
                            ((today.month % 12) + 1), 1)
    days_in_month = (next_month_first - today.replace(day=1)).days
    actual = round(base * (day / days_in_month), 2)
    projected = round(base + 200, 2)

    budgets = [
        Budget(name="prod-monthly-cap", amount_usd=round(base + 500, 2),
               spent_usd=actual, forecast_usd=projected, period="Monthly", status="on_track"),
        Budget(name="non-prod-monthly-cap", amount_usd=round(base * 0.4, 2),
               spent_usd=round(base * 0.35, 2), forecast_usd=round(base * 0.45, 2),
               period="Monthly", status="at_risk"),
        Budget(name="data-lake-annual", amount_usd=round(base * 12 * 0.3, 2),
               spent_usd=round(base * 0.3 * (today.month), 2),
               forecast_usd=round(base * 12 * 0.28, 2),
               period="Annually", status="on_track"),
    ]
    anomalies: list[Anomaly] = []
    if seed % 3 == 0:
        # Show one anomaly ~1/3 of the time so demo stays interesting
        # without every session looking identical.
        anomalies.append(Anomaly(
            detected_at=datetime.now(timezone.utc).isoformat(),
            service="Azure Databricks" if cloud == "azure" else "Amazon EC2",
            actual_usd=round(base * 0.30, 2),
            expected_usd=round(base * 0.18, 2),
            delta_usd=round(base * 0.12, 2),
            reason="Sustained spike — 3-day rolling average 66% above forecast.",
        ))
    return BudgetsReport(
        cloud=cloud,
        subscription_id=sub_id or "(none)",
        scanned_at=datetime.now(timezone.utc).isoformat(),
        stub=True,
        stub_reason=reason,
        mtd_projection=MtdProjection(
            actual_usd=actual, day_of_month=day, days_in_month=days_in_month,
            projected_usd=projected,
            burn_pct=round(projected / budgets[0].amount_usd, 4) if budgets[0].amount_usd else 0.0,
            actual_native=actual, projected_native=projected,
        ),
        budgets=budgets,
        anomalies=anomalies,
        billing_currency="USD",
    )
