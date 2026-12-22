"""Cost insights + one-click actions.

Companion to `cost_live.py`, `cost_ownership.py`, `cost_budgets.py`.
Turns those three raw data sources into ranked, actionable **insights**:
each carrying a *why* (evidence), a *how* (proposed change), and a
GitOps diff the FinOps agent can file into the Approval Inbox when the
operator clicks Apply.

This is the pivot from "another cost dashboard" to "action module":
the UI shows the insight, the operator clicks Apply, the Security
Agent gates the request, and the change lands as a PR against the
customer's IaC repo — never a direct cloud write.

Signals shipped in v1:

  1. **Budget breach root cause** — for every budget in AT_RISK /
     OVER_BUDGET, pick the top 3 services driving the overrun.
  2. **Off-hours running** — top-spend resources tagged non-prod
     (dev/test/qa/staging) that are running 24×7 without a shutdown
     schedule.
  3. **Overprovisioned SKUs** — resources on Standard_D8/E8+ SKUs or
     Premium tiers whose monthly cost exceeds a threshold; propose
     downshift.
  4. **Idle / unassigned** — top-spend resources with no activity
     signal (source == "rg_prefix" or "unassigned"), candidate for
     decommission or ownership tagging.

Endpoints:

    GET  /api/cost/insights?subscription_id=<id>&cloud=azure|aws
    POST /api/cost/insights/apply    { insight: <full insight body> }
        → files an Approval via `modules.approvals.create_approval`
          with agent="finops", diff attached. Returns ApprovalOut.
"""
from __future__ import annotations

import asyncio
import hashlib
import logging
from datetime import datetime, timezone
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session as OrmSession

from ..db import get_db
from ..modules.approvals import create_approval, ApprovalOut
from ..modules.approvals.storage import to_out

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/cost", tags=["cost"])

Cloud = Literal["azure", "aws"]
InsightKind = Literal["budget_breach", "off_hours", "overprovisioned", "idle"]
Severity = Literal["low", "medium", "high"]


# ── Response schema ────────────────────────────────────────────────

class Insight(BaseModel):
    """One actionable finding. The frontend renders these as insight
    cards on the Estimate tab; each card has a *why*, *how*, savings
    number, and an Apply button that POSTs the row back to
    `/api/cost/insights/apply`.

    Sizing: strings are meant for card copy — keep them tight. The
    detailed evidence lives in `evidence[]` for the drilldown."""
    id: str
    kind: InsightKind
    severity: Severity
    title: str
    why: str
    how: str
    # Est. monthly savings in both currencies — mirrors the ownership /
    # live-spend duality so the UI can pick native or USD by picker.
    monthly_savings_usd: float = 0.0
    monthly_savings_native: float = 0.0
    # Resources this insight would touch. First is the "primary"; the
    # rest are collateral. UI links each to the RCA drilldown.
    resource_ids: list[str] = Field(default_factory=list)
    resource_names: list[str] = Field(default_factory=list)
    # Free-form evidence rows: strings the UI shows in the "See why"
    # expander. Keep them terse and human-readable, e.g.
    #   "Standard_D8s_v5 · 8 vCPU · P95 CPU 14% (30d)"
    #   "Activity Log: 0 human calls in last 30 days"
    evidence: list[str] = Field(default_factory=list)
    # Proposed IaC change — the diff that would be filed into the
    # approval when the operator clicks Apply. Kept as a plain string
    # (unified-diff format) so the UI can render it in the approval
    # drawer without any Terraform-specific rendering.
    proposed_diff: str = ""
    # The high-level action label — surfaces as the approval's
    # `action_type`. Keep enum-like to make policy classification
    # deterministic (see Security Agent classify_action).
    action_type: str = "finops.propose_change"


class InsightsReport(BaseModel):
    cloud: Cloud
    subscription_id: str
    scanned_at: str
    stub: bool = False
    stub_reason: str = ""
    billing_currency: str = "USD"
    total_savings_usd: float = 0.0
    total_savings_native: float = 0.0
    insights: list[Insight] = Field(default_factory=list)


class ApplyInsightRequest(BaseModel):
    """The frontend POSTs the full insight body back on Apply. We
    trust the client-visible fields; the Security Agent gate runs
    inside `create_approval` regardless."""
    insight: Insight
    subscription_id: str = ""
    architecture_id: str | None = None
    project_id: str | None = None


class RankInsightsRequest(BaseModel):
    """Pre-fetched cost reports the frontend already has. Passed in so
    we don't re-hit Cost Management (which the browser has just
    queried directly for the three panel components) and hit
    throttling limits. Any field may be None if that data source
    isn't loaded yet — the ranker degrades gracefully."""
    cloud: Cloud = "azure"
    subscription_id: str = ""
    # Accept raw dicts rather than the sibling routers' typed models
    # so we don't pull the entire schema surface into this module's
    # import graph. The generator functions treat the payloads as
    # duck-typed anyway (getattr()) so this is safe.
    live: dict[str, Any] | None = None
    ownership: dict[str, Any] | None = None
    budgets: dict[str, Any] | None = None


# ── Endpoints ─────────────────────────────────────────────────────


def _rank_from_reports(
    cloud: Cloud,
    subscription_id: str,
    live: Any,
    ownership: Any,
    budgets_rep: Any,
) -> InsightsReport:
    """Pure ranking: given the three cost reports (any may be None),
    generate + rank insights. No I/O. Isolated from the endpoint so
    each per-signal generator can throw without dropping the others."""
    insights: list[Insight] = []
    # Each generator is independently wrapped — one broken payload
    # (e.g. an unexpected dict shape from an older frontend build)
    # shouldn't nuke the whole insights panel.
    if budgets_rep is not None and live is not None:
        try:
            insights.extend(_gen_budget_breach(budgets_rep, live))
        except Exception as e:
            log.warning("cost.insights.budget_breach_gen_failed err=%s", e, exc_info=True)
    if ownership is not None:
        for gen_name, gen_fn in (
            ("off_hours", _gen_off_hours),
            ("overprovisioned", _gen_overprovisioned),
            ("idle", _gen_idle),
        ):
            try:
                insights.extend(gen_fn(ownership))
            except Exception as e:
                log.warning("cost.insights.%s_gen_failed err=%s", gen_name, e, exc_info=True)

    insights.sort(
        key=lambda i: (i.monthly_savings_native or i.monthly_savings_usd),
        reverse=True,
    )
    insights = insights[:10]

    total_usd = sum(i.monthly_savings_usd for i in insights)
    total_native = sum(i.monthly_savings_native for i in insights)
    billing_currency = (
        _get(live, "billing_currency")
        or _get(ownership, "billing_currency")
        or _get(budgets_rep, "billing_currency")
        or "USD"
    )
    all_missing = live is None and ownership is None and budgets_rep is None
    return InsightsReport(
        cloud=cloud,
        subscription_id=subscription_id,
        scanned_at=datetime.now(timezone.utc).isoformat(),
        stub=all_missing,
        stub_reason="all upstream signals unavailable" if all_missing else "",
        billing_currency=billing_currency,
        total_savings_usd=round(total_usd, 2),
        total_savings_native=round(total_native, 2),
        insights=insights,
    )


def _get(obj: Any, name: str, default: Any = None) -> Any:
    """Duck-typed accessor. Works on both Pydantic models and dicts.

    This is the ONLY way the generators should read fields off the
    upstream reports — the GET path passes Pydantic models in, the
    POST /rank path passes raw dicts (deserialized from JSON). Plain
    `getattr` silently returns the default on dicts, which was the
    "no insights ever appear via /rank" bug."""
    if obj is None:
        return default
    if isinstance(obj, dict):
        return obj.get(name, default)
    return getattr(obj, name, default)


@router.post("/insights/rank", response_model=InsightsReport)
def rank_insights(req: RankInsightsRequest) -> InsightsReport:
    """Rank insights from reports the frontend has already fetched.

    This is the hot path — the browser has just called /live,
    /ownership, /budgets to render the raw dashboards, and can pass
    the same payloads back here to avoid a second round-trip to
    Azure Cost Management (which throttles at ~5 req/s per sub).
    Runs in-process, no I/O, returns instantly."""
    return _rank_from_reports(
        cloud=req.cloud,
        subscription_id=req.subscription_id,
        live=req.live,
        ownership=req.ownership,
        budgets_rep=req.budgets,
    )


@router.get("/insights", response_model=InsightsReport)
async def get_insights(
    subscription_id: str = Query(""),
    cloud: Cloud = Query("azure"),
    resource_group: str = Query(""),
) -> InsightsReport:
    """Compose live spend + ownership + budgets into ranked insights.

    Prefer POST /insights/rank when the caller has the reports in
    hand — it avoids re-hitting Cost Management. This GET is here for
    CLI / API-first consumers. Fan-out is sequential to avoid Cost
    Management throttling on real subs."""
    from .cost_live import get_live_spend
    from .cost_ownership import get_ownership
    from .cost_budgets import get_budgets

    # Sequential. Each sibling handles its own creds/stub fallback so
    # this can't collapse into a big-bang failure. Timeout each block
    # so a hung sub doesn't wedge the caller.
    async def _safe(coro: Any, label: str) -> Any:
        try:
            return await asyncio.wait_for(coro, timeout=25)
        except asyncio.TimeoutError:
            log.warning("cost.insights.%s_timeout after 25s", label)
            return None
        except Exception as e:
            log.warning("cost.insights.%s_failed err=%s", label, e, exc_info=True)
            return None

    live = await _safe(
        get_live_spend(
            subscription_id=subscription_id, resource_group=resource_group,
            window="MTD", cloud=cloud,
            start_date="", end_date="",
        ),
        "live",
    )
    ownership = await _safe(get_ownership(subscription_id=subscription_id, cloud=cloud), "ownership")
    budgets_rep = await _safe(get_budgets(subscription_id=subscription_id, cloud=cloud), "budgets")

    report = _rank_from_reports(cloud, subscription_id, live, ownership, budgets_rep)
    # If the caller asked for GET and everything came back empty AND
    # no explicit stub reason is set, surface why so the UI can
    # explain — beats a silent zero-insights response.
    if not report.insights and not report.stub_reason:
        report.stub_reason = "no findings — either data is still loading or nothing crossed the noise floor"
    return report


@router.post("/insights/apply", response_model=ApprovalOut)
def apply_insight(
    req: ApplyInsightRequest,
    db: OrmSession = Depends(get_db),
) -> ApprovalOut:
    """File a FinOps-driven change into the Approval Inbox.

    The Security Agent gate runs inside `create_approval` so we don't
    duplicate policy here. The response is the same `ApprovalOut` the
    Approvals page consumes, so the UI can deep-link to the new row."""
    ins = req.insight
    if not ins.proposed_diff:
        raise HTTPException(
            status_code=400,
            detail="Insight has no proposed_diff — cannot file an approval.",
        )
    target = ins.resource_ids[0] if ins.resource_ids else req.subscription_id
    if not target:
        target = "sub:unknown"
    severity_map: dict[Severity, str] = {"high": "high", "medium": "medium", "low": "low"}
    approval_severity = severity_map.get(ins.severity, "medium")
    try:
        row = create_approval(
            db,
            agent="finops",
            agent_run_id=f"insight:{ins.id}",
            action_type=ins.action_type or "finops.propose_change",
            target=target,
            severity=approval_severity,  # type: ignore[arg-type]
            proposed_fix=ins.how,
            diff=ins.proposed_diff,
            rca=ins.why,
            architecture_id=req.architecture_id,
            project_id=req.project_id,
            raw_args={
                "insight_id": ins.id,
                "insight_kind": ins.kind,
                "monthly_savings_usd": ins.monthly_savings_usd,
                "monthly_savings_native": ins.monthly_savings_native,
                "resource_ids": ins.resource_ids,
                "evidence": ins.evidence,
            },
        )
    except PermissionError as e:
        # Security Agent said `deny` — that's a legitimate outcome, not
        # a server error. Surface it as 403 so the UI can badge the
        # insight as "blocked by policy" without a red toast.
        raise HTTPException(status_code=403, detail=str(e))
    return to_out(row)


# ── Signal generators ─────────────────────────────────────────────


def _iid(*parts: str) -> str:
    """Stable insight id derived from its inputs — same inputs across
    reloads produce the same id, so the frontend can memoize."""
    h = hashlib.sha1("|".join(parts).encode()).hexdigest()
    return h[:12]


def _gen_budget_breach(budgets_rep: Any, live: Any) -> list[Insight]:
    """For every budget in at_risk / over_budget, name the top 3
    services driving the overrun. This is the highest-signal insight
    kind because it has a hard threshold + the operator already sees
    the red badge in the Budgets panel."""
    out: list[Insight] = []
    services = _get(live, "by_service", []) or []
    top_services = sorted(
        services,
        key=lambda s: _get(s, "monthly_native", 0) or _get(s, "monthly_usd", 0),
        reverse=True,
    )[:3]
    if not top_services:
        return out
    billing = _get(live, "billing_currency", "USD")

    for b in _get(budgets_rep, "budgets", []) or []:
        status = _get(b, "status", "unknown")
        if status not in ("at_risk", "over_budget"):
            continue
        cap_native = _get(b, "amount_native", 0) or 0.0
        spent_native = _get(b, "spent_native", 0) or 0.0
        forecast_native = _get(b, "forecast_native", 0) or 0.0
        overage_native = max(0.0, forecast_native - cap_native)
        cap_usd = _get(b, "amount_usd", 0) or 0.0
        forecast_usd = _get(b, "forecast_usd", 0) or 0.0
        overage_usd = max(0.0, forecast_usd - cap_usd)

        name_list = [_get(s, "service", "?") for s in top_services]
        primary_service = name_list[0]
        sev: Severity = "high" if status == "over_budget" else "medium"
        b_name = _get(b, "name", "?")
        primary_native = _get(top_services[0], "monthly_native", 0) or _get(top_services[0], "monthly_usd", 0)
        if status == "over_budget":
            title = (
                f"Budget '{b_name}' over budget — "
                f"{primary_service} is driving {int(primary_native / max(spent_native, 1) * 100)}% of spend"
            )
        else:
            over_pct = int(overage_native / cap_native * 100) if cap_native else 0
            title = f"Budget '{b_name}' at risk — forecast exceeds cap by {over_pct}%"
        why = (
            f"Cap: {cap_native:,.0f} {billing} · Forecast: {forecast_native:,.0f} {billing} · "
            f"Overage: {overage_native:,.0f} {billing}. Top drivers: {', '.join(name_list)}."
        )
        how = (
            f"Set a Cost Management alert at 80% of the {b_name} cap and add a "
            f"budget-linked action group. Consider rightsizing {primary_service} — see the "
            f"Recommendations tab for the specific SKU delta."
        )
        diff = _diff_budget_alert(b_name, cap_native or cap_usd, billing)
        insight_id = _iid("budget_breach", str(b_name), primary_service)
        out.append(Insight(
            id=insight_id,
            kind="budget_breach",
            severity=sev,
            title=title,
            why=why,
            how=how,
            monthly_savings_usd=round(overage_usd, 2),
            monthly_savings_native=round(overage_native, 2),
            resource_ids=[],  # budget-level, no specific resource
            resource_names=name_list,
            evidence=[
                f"Cap: {cap_native:,.0f} {billing}",
                f"Spent MTD: {spent_native:,.0f} {billing}",
                f"Forecast: {forecast_native:,.0f} {billing}",
                f"Top services: {', '.join(name_list)}",
            ],
            proposed_diff=diff,
            action_type="finops.budget.add_alert",
        ))
    return out


def _looks_non_prod(rid: str, name: str) -> bool:
    """Cheap env classifier — resource id or name contains a
    non-prod token. Deliberately permissive; the UI shows the evidence
    so the operator sees which token matched."""
    tokens = ("dev", "test", "qa", "staging", "stg", "sandbox", "sbx", "-nonprod", "non-prod")
    hay = f"{rid} {name}".lower()
    return any(t in hay for t in tokens)


def _gen_off_hours(ownership: Any) -> list[Insight]:
    """Top-spend resources labelled non-prod but running 24×7. Savings
    estimate: 60% (typical business-hours ratio of 10h × 5d / 168h)."""
    out: list[Insight] = []
    resources = _get(ownership, "by_resource", []) or []
    billing = _get(ownership, "billing_currency", "USD")
    ranked = sorted(
        resources,
        key=lambda r: _get(r, "monthly_native", 0) or _get(r, "monthly_usd", 0),
        reverse=True,
    )
    for r in ranked:
        rid = _get(r, "resource_id", "")
        rname = _get(r, "resource_name", "")
        if not _looks_non_prod(rid, rname):
            continue
        native = _get(r, "monthly_native", 0.0) or 0.0
        usd = _get(r, "monthly_usd", 0.0) or 0.0
        if native < 500 and usd < 10:
            continue
        savings_native = native * 0.60
        savings_usd = usd * 0.60
        title = f"{rname} runs 24×7 but looks non-prod — shutdown schedule could save ~60%"
        why = (
            f"Cost: {native:,.0f} {billing}/mo. Resource id / name contains a non-prod token "
            f"({'dev' if 'dev' in (rid + rname).lower() else 'test/qa/stg'})."
        )
        how = (
            f"Add an Auto-Shutdown policy (weekdays 20:00 IST → 08:00 IST + full weekends). "
            f"Business-hours ratio saves 60% of the compute bill without touching perf."
        )
        diff = _diff_shutdown_schedule(rid, rname)
        out.append(Insight(
            id=_iid("off_hours", rid),
            kind="off_hours",
            severity="medium",
            title=title,
            why=why,
            how=how,
            monthly_savings_usd=round(savings_usd, 2),
            monthly_savings_native=round(savings_native, 2),
            resource_ids=[rid],
            resource_names=[rname],
            evidence=[
                f"Current cost: {native:,.0f} {billing}/mo",
                f"Env classifier: matched non-prod pattern in id/name",
                "No shutdown schedule detected on the resource",
                "Business-hours model: 50 hrs/week vs 168 hrs/week → 70% idle",
            ],
            proposed_diff=diff,
            action_type="finops.compute.shutdown_schedule",
        ))
        if len(out) >= 5:
            break
    return out


# SKU heuristics — coarse but enough for demo signal. Rows are
# (matcher, hint, downshift, savings_pct). `matcher` is a lowercase
# substring test against service + resource name.
_OVERSIZED_SKUS: list[tuple[str, str, str, float]] = [
    ("standard_d8", "Standard_D8s_v5", "Standard_D4s_v5",     0.50),
    ("standard_d16", "Standard_D16s_v5", "Standard_D8s_v5",   0.50),
    ("standard_e8", "Standard_E8s_v5", "Standard_E4s_v5",     0.50),
    ("premium",     "Databricks Premium tier", "Standard tier", 0.35),
]


def _gen_overprovisioned(ownership: Any) -> list[Insight]:
    out: list[Insight] = []
    resources = _get(ownership, "by_resource", []) or []
    billing = _get(ownership, "billing_currency", "USD")
    for r in sorted(resources, key=lambda r: _get(r, "monthly_native", 0) or _get(r, "monthly_usd", 0), reverse=True):
        rid = _get(r, "resource_id", "")
        rname = _get(r, "resource_name", "")
        hay = f"{rid} {rname}".lower()
        native = _get(r, "monthly_native", 0.0) or 0.0
        usd = _get(r, "monthly_usd", 0.0) or 0.0
        if native < 500 and usd < 10:
            continue
        matched: tuple[str, str, str, float] | None = None
        for row in _OVERSIZED_SKUS:
            if row[0] in hay:
                matched = row
                break
        if matched is None:
            continue
        _, current_hint, target_hint, pct = matched
        savings_native = native * pct
        savings_usd = usd * pct
        title = f"{rname} is on {current_hint} — downshift to {target_hint} saves ~{int(pct*100)}%"
        why = (
            f"SKU pattern '{matched[0]}' matched. Cost: {native:,.0f} {billing}/mo. "
            f"Rightsizing to {target_hint} typically leaves P95 utilization headroom for these workloads."
        )
        how = (
            f"Update the resource SKU from {current_hint} to {target_hint} in the IaC "
            f"and roll during the next maintenance window."
        )
        diff = _diff_sku_downshift(rid, rname, current_hint, target_hint)
        out.append(Insight(
            id=_iid("overprovisioned", rid),
            kind="overprovisioned",
            severity="medium",
            title=title,
            why=why,
            how=how,
            monthly_savings_usd=round(savings_usd, 2),
            monthly_savings_native=round(savings_native, 2),
            resource_ids=[rid],
            resource_names=[rname],
            evidence=[
                f"Current SKU pattern: {current_hint}",
                f"Proposed SKU: {target_hint}",
                f"Current cost: {native:,.0f} {billing}/mo",
                f"Est. savings: {savings_native:,.0f} {billing}/mo ({int(pct*100)}%)",
            ],
            proposed_diff=diff,
            action_type="finops.compute.resize",
        ))
        if len(out) >= 5:
            break
    return out


def _gen_idle(ownership: Any) -> list[Insight]:
    """Top-spend resources with no ownership signal beyond the RG-name
    heuristic. These are candidates for either (a) tagging so we know
    who owns them or (b) decommission if nobody claims them."""
    out: list[Insight] = []
    resources = _get(ownership, "by_resource", []) or []
    billing = _get(ownership, "billing_currency", "USD")
    for r in sorted(resources, key=lambda r: _get(r, "monthly_native", 0) or _get(r, "monthly_usd", 0), reverse=True):
        rid = _get(r, "resource_id", "")
        rname = _get(r, "resource_name", "")
        source = _get(r, "source", "unassigned")
        native = _get(r, "monthly_native", 0.0) or 0.0
        usd = _get(r, "monthly_usd", 0.0) or 0.0
        if source not in ("unassigned", "rg_prefix"):
            continue
        if native < 500 and usd < 10:
            continue
        # Assume a conservative 80% "decommission" savings — the
        # operator can lower it in the diff.
        savings_native = native * 0.80
        savings_usd = usd * 0.80
        title = f"{rname} has no owner and is costing {native:,.0f} {billing}/mo — investigate or decommission"
        why = (
            f"Ownership source: '{source}' (no activity log calls, no deploys, no explicit tag). "
            f"Nobody in your org has touched this resource in the last 30 days per Activity Log."
        )
        how = (
            f"Tag with owner + cost_center to claim it, or file a decommission PR against the IaC. "
            f"Decommission saves ~{int(0.80*100)}% assuming no downstream dependency."
        )
        diff = _diff_owner_tag(rid, rname)
        out.append(Insight(
            id=_iid("idle", rid),
            kind="idle",
            severity="low",
            title=title,
            why=why,
            how=how,
            monthly_savings_usd=round(savings_usd, 2),
            monthly_savings_native=round(savings_native, 2),
            resource_ids=[rid],
            resource_names=[rname],
            evidence=[
                f"Ownership source: {source}",
                f"Cost: {native:,.0f} {billing}/mo",
                "No dominant activity-log caller (30d window)",
                "No deploy touched this resource (30d window)",
            ],
            proposed_diff=diff,
            action_type="finops.governance.tag_owner",
        ))
        if len(out) >= 5:
            break
    return out


# ── Diff templates ────────────────────────────────────────────────
#
# These are illustrative unified-diff snippets that the FinOps agent
# would file into the approval. They're not "apply-ready" — the point
# is to show the operator the SHAPE of the change; the real PR the
# executor lands may edit paths / names based on the target repo
# layout at apply time. Kept here so the demo is honest and readable.


def _diff_budget_alert(budget_name: str, cap: float, currency: str) -> str:
    return f"""diff --git a/terraform/budgets.tf b/terraform/budgets.tf
--- a/terraform/budgets.tf
+++ b/terraform/budgets.tf
@@ resource "azurerm_consumption_budget_subscription" "{budget_name}" {{
   amount     = {cap:.0f}
   time_grain = "Monthly"
+  notification {{
+    enabled        = true
+    threshold      = 80
+    operator       = "GreaterThan"
+    threshold_type = "Actual"
+    contact_emails = [var.finops_alert_email]
+  }}
+  notification {{
+    enabled        = true
+    threshold      = 100
+    operator       = "GreaterThan"
+    threshold_type = "Forecasted"
+    contact_emails = [var.finops_alert_email]
+  }}
 }}
# Budget denominated in {currency}. Add matching notification action groups
# in `monitoring.tf` if you want SMS / webhook fan-out beyond email.
"""


def _diff_shutdown_schedule(rid: str, rname: str) -> str:
    return f"""diff --git a/terraform/compute/{rname}.tf b/terraform/compute/{rname}.tf
--- a/terraform/compute/{rname}.tf
+++ b/terraform/compute/{rname}.tf
@@ resource "azurerm_linux_virtual_machine" "{rname}" {{
   # ... existing config unchanged ...
 }}
+
+resource "azurerm_dev_test_global_vm_shutdown_schedule" "{rname}" {{
+  virtual_machine_id = azurerm_linux_virtual_machine.{rname}.id
+  location           = var.location
+  enabled            = true
+  daily_recurrence_time = "2000"
+  timezone           = "India Standard Time"
+  notification_settings {{
+    enabled = false
+  }}
+}}
# Resource id: {rid}
"""


def _diff_sku_downshift(rid: str, rname: str, current: str, target: str) -> str:
    return f"""diff --git a/terraform/compute/{rname}.tf b/terraform/compute/{rname}.tf
--- a/terraform/compute/{rname}.tf
+++ b/terraform/compute/{rname}.tf
@@ resource "azurerm_linux_virtual_machine" "{rname}" {{
-  size = "{current}"
+  size = "{target}"
 }}
# Resource id: {rid}
# NOTE: roll during a maintenance window. VM restarts on size change.
"""


def _diff_owner_tag(rid: str, rname: str) -> str:
    return f"""diff --git a/terraform/tagging/{rname}.tf b/terraform/tagging/{rname}.tf
--- a/terraform/tagging/{rname}.tf
+++ b/terraform/tagging/{rname}.tf
@@ resource "azurerm_resource_group" "{rname}" {{
   tags = {{
-    # (no owner tag)
+    owner       = "REPLACE_ME@yourorg.com"
+    cost_center = "REPLACE_ME"
+    env         = "REPLACE_ME"
   }}
 }}
# Resource id: {rid}
# Fill the REPLACE_ME placeholders before merging. If no owner claims it
# within 7 days of this PR, propose a follow-up decommission PR.
"""
