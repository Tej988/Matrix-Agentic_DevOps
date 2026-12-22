"""Cost ownership rollup — Phase A of the Cloud Intelligence design.

Answers the *"whose cost is it?"* question from the design brief by
joining live cost data with resource tags.

Endpoint:

    GET /api/cost/ownership?subscription_id=<sub>&cloud=azure

Response:

    {
      "cloud": "azure",
      "subscription_id": "...",
      "scanned_at": "2026-07-03T05:00:00Z",
      "stub": false,
      "stub_reason": "",
      "total_usd": 3820.12,
      "unassigned_usd": 210.00,
      "by_team": [
        {"team": "Data Platform",  "cost_usd": 1820.0, "owner_email": "data-eng@acme",
         "cost_center": "CC-1042", "resource_count": 8, "share": 0.48},
        ...
      ],
      "by_owner": [
        {"owner_email": "data-eng@acme", "team": "Data Platform",
         "cost_usd": 1820.0, "resource_count": 8}
      ],
      "by_resource": [
        {"resource_id": "...", "resource_name": "dbx-prod",
         "service": "Microsoft.Databricks", "monthly_usd": 480.0,
         "owner_email": "data-eng@acme", "team": "Data Platform",
         "cost_center": "CC-1042", "source": "tag" | "rg_prefix" | "unassigned"}
      ]
    }

Ownership resolution follows a fallback ladder — the ``source`` field
on each row surfaces which layer supplied the answer, so operators
can tell a tagged-and-owned resource apart from a heuristic guess.

    1. **tag**        — resource has an explicit ``owner`` /
                        ``team`` / ``cost_center`` tag. Highest
                        confidence.
    2. **rg_prefix**  — no tag, but the resource-group name matches
                        a known prefix pattern (e.g. ``rg-dataplat-``
                        → team=Data Platform).
    3. **unassigned** — nothing resolves. Falls into the "Unassigned"
                        bucket which the UI paints in red so nobody
                        misses it.

Same stub-fallback contract as cost_live / cost_budgets: mock mode /
missing creds / API failure → schema-valid stub so the UI renders.
"""
from __future__ import annotations

import logging
import re
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any, Literal

import httpx
from fastapi import APIRouter, Query
from pydantic import BaseModel, Field

from ..settings import settings

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/cost", tags=["cost"])

Cloud = Literal["azure", "aws"]
# v2: source names align with the signal families in the design brief.
# Each source name identifies the *dominant* signal that decided the
# owner assignment — the full breakdown lives in `Assignment.why[]`.
OwnershipSource = Literal[
    "activity",     # v2 · Azure Activity Log 30-day operations
    "deploy",       # v2 · Matrix Approvals applied deployments
    "contrib",      # v2 · Git commit authors on IaC files
    "tag",          # classic — resource has owner/team tag
    "rg_prefix",    # RG-name heuristic (kept as low-confidence fallback)
    "aad_group",    # future — Azure AD group membership
    "unassigned",   # no signal at all
]

# v2 confidence classifier — anchored on signal separation + coverage,
# not raw score. A resource with only a tag signal can be "medium"
# (low activity signal but no ambiguity) rather than "high".
Confidence = Literal["high", "medium", "low", "unassigned"]

# v2 signal weights — matches the formula in the design brief §03.
#   owner_score = 0.50·activity + 0.25·deploys + 0.15·contrib + 0.10·tag
# The RG-prefix and AAD-group signals are considered FALLBACKS, applied
# only when no primary signal fires. They don't participate in the
# weighted sum — a resource resolved by rg_prefix gets confidence=low
# by definition.
SIGNAL_WEIGHTS: dict[str, float] = {
    "activity": 0.50,
    "deploy":   0.25,
    "contrib":  0.15,
    "tag":      0.10,
}


# ── Response schema ────────────────────────────────────────────────

class Signal(BaseModel):
    """One evidence row inside an Assignment's `why[]` array — the
    receipt line the design brief §03 calls for. `share` is the
    signal's own strength (0..1); `weighted` is share × global
    weight, i.e. its contribution to the final owner_score."""
    signal: OwnershipSource
    share: float                    # this signal's own 0..1 strength
    weighted: float                 # share × SIGNAL_WEIGHTS[signal]
    note: str                       # human-readable evidence, e.g. "78% of 142 ops in 30d"
    source_ref: str = ""            # backend path — "Log Analytics · workspace log-shared"


class TeamRollup(BaseModel):
    """One row per team — the treemap uses these as top-level tiles."""
    team: str
    cost_usd: float
    cost_native: float = 0.0        # native billing currency total
    owner_email: str = ""
    cost_center: str = ""
    resource_count: int
    share: float
    avg_confidence: float = 0.0     # v2 · mean owner_score across team's resources


class OwnerRollup(BaseModel):
    """One row per individual owner."""
    owner_email: str
    team: str
    cost_usd: float
    cost_native: float = 0.0        # native billing currency total
    resource_count: int
    avg_confidence: float = 0.0     # v2


class ResourceOwnership(BaseModel):
    """Per-resource ownership row."""
    resource_id: str
    resource_name: str
    service: str
    monthly_usd: float
    # Native billing currency amount — Portal-exact when the UI's
    # picker matches the sub's billing_currency. Same pattern as
    # ServiceCost on the live-spend response.
    monthly_native: float = 0.0
    owner_email: str = ""
    team: str = "Unassigned"
    cost_center: str = ""
    source: OwnershipSource = "unassigned"
    # v2 additions — the receipt.
    confidence: Confidence = "unassigned"
    score: float = 0.0                          # 0..1 raw weighted score
    why: list[Signal] = Field(default_factory=list)
    alternatives: list["ResourceAlternate"] = Field(default_factory=list)


class ResourceAlternate(BaseModel):
    """Secondary candidate owners — surfaces the runner-up so the UI
    can show 'or maybe this person; here's why'."""
    owner_email: str
    score: float
    reason: str


class OwnershipReport(BaseModel):
    cloud: Cloud
    subscription_id: str
    scanned_at: str
    stub: bool = False
    stub_reason: str = ""
    total_usd: float = 0.0
    unassigned_usd: float = 0.0
    # Native billing currency for the subscription — same field as
    # LiveSpendReport.billing_currency. UI uses it to skip FX when
    # the picker matches, so Ownership team totals match the Azure
    # Portal exactly.
    billing_currency: str = "USD"
    total_native: float = 0.0
    unassigned_native: float = 0.0
    # v2 · confidence rollup across the whole report — how much of the
    # spend is HIGH / MEDIUM / LOW / UNASSIGNED-confidence owned.
    confidence_usd: dict[Confidence, float] = Field(default_factory=dict)
    by_team: list[TeamRollup] = Field(default_factory=list)
    by_owner: list[OwnerRollup] = Field(default_factory=list)
    by_resource: list[ResourceOwnership] = Field(default_factory=list)


# ── RG-prefix heuristic — the fallback below tags ─────────────────
#
# Ships with a set of common enterprise naming conventions. Customers
# override via project-level config; the defaults are here so the
# UI renders something sensible even before any config is set.
# Ordered — first hit wins.

# (prefix, team, cost_center) — no default_owner_email.
#
# Deliberate change (v2 fix): the previous version returned a fake
# email like `data-eng@matrix-demo.local` when RG-prefix was the only
# signal, which showed up in the UI as if we knew who the owner
# was. We DON'T. Team name is a heuristic label; owner requires a
# real signal (activity, deploy, contrib, or tag). Empty string
# owner_email is now honest — the UI renders "no primary owner"
# in that case.
RG_PREFIX_TO_TEAM: list[tuple[str, str, str]] = [
    ("rg-dataplat-",   "Data Platform",  "CC-1042"),
    ("rg-data-",       "Data Platform",  "CC-1042"),
    ("rg-analytics-",  "Data Platform",  "CC-1042"),
    ("rg-app-",        "App Eng",        "CC-2001"),
    ("rg-frontend-",   "App Eng",        "CC-2001"),
    ("rg-web-",        "App Eng",        "CC-2001"),
    ("rg-api-",        "App Eng",        "CC-2001"),
    ("rg-sre-",        "Platform SRE",   "CC-3010"),
    ("rg-platform-",   "Platform SRE",   "CC-3010"),
    ("rg-shared-",     "Platform SRE",   "CC-3010"),
    ("rg-network-",    "Network",        "CC-3020"),
    ("rg-hub-",        "Network",        "CC-3020"),
    ("rg-security-",   "Security",       "CC-3030"),
    ("rg-sec-",        "Security",       "CC-3030"),
    ("rg-ml-",         "ML Platform",    "CC-1050"),
    ("rg-ai-",         "ML Platform",    "CC-1050"),
]


def _classify_confidence(top: float, second: float, signal_count: int) -> Confidence:
    """v2 classifier from the design brief §03.

    Confidence isn't the raw top score — it's a function of how
    SEPARATED the winner is from the runner-up, and how many signal
    families we had to draw from. A single tag with an unambiguous
    match rates HIGHER than a five-signal split where the top and
    second are within 0.10 of each other.
    """
    if top <= 0.0:
        return "unassigned"
    separation = top - second
    if top >= 0.60 and separation >= 0.30 and signal_count >= 2:
        return "high"
    if top >= 0.35 or (signal_count == 1 and separation >= 0.30):
        return "medium"
    return "low"


def _score_ownership(
    _resource_name: str, resource_id: str, tags: dict[str, str],
    activity: dict[str, dict[str, float]] | None = None,
    deploys: dict[str, dict[str, float]] | None = None,
    contribs: dict[str, dict[str, float]] | None = None,
) -> tuple[
    str, str, str, OwnershipSource, Confidence, float, list[Signal], list[ResourceAlternate],
]:
    """v2 signal-scored owner resolution.

    Args:
      activity  · optional {resource_id: {email: share}}, share in 0..1
      deploys   · optional {resource_id: {email: share}}, share in 0..1
      contribs  · optional {resource_id: {email: share}}, share in 0..1

    Returns:
      (owner_email, team, cost_center, source, confidence, score, why[], alternatives[])

    Signals accumulate into per-candidate weighted scores. Dominant
    signal wins; separation + coverage decide confidence. Tags and
    RG-prefix act as fallbacks — RG-prefix is used only when no
    weighted signal fires.
    """
    rid_key = resource_id.lower()

    # Normalise tag keys once.
    tag_lower = {k.lower(): (v or "").strip() for k, v in tags.items()}
    tag_owner = tag_lower.get("owner") or tag_lower.get("owner_email") or tag_lower.get("contact")
    tag_team = tag_lower.get("team") or tag_lower.get("owner-team") or tag_lower.get("business_unit")
    tag_cc = tag_lower.get("cost_center") or tag_lower.get("costcenter") or tag_lower.get("cost-center")

    # Per-email accumulators. `contributions[email][signal] = share`.
    contributions: dict[str, dict[str, float]] = {}
    notes: dict[str, dict[str, str]] = {}
    sources: dict[str, dict[str, str]] = {}

    def _add(sig_name: str, mapping: dict[str, dict[str, float]] | None,
             source_ref: str, note_fmt) -> None:
        if not mapping:
            return
        per_res = mapping.get(rid_key) or {}
        for email, share in per_res.items():
            share_clamped = max(0.0, min(1.0, float(share)))
            if share_clamped <= 0.0:
                continue
            contributions.setdefault(email, {})[sig_name] = share_clamped
            notes.setdefault(email, {})[sig_name] = note_fmt(share_clamped)
            sources.setdefault(email, {})[sig_name] = source_ref

    # Activity signal — the strongest indicator.
    _add(
        "activity", activity,
        "Azure Activity Log · Log Analytics · 30d sliding window",
        lambda s: f"{int(s * 100)}% of management-plane operations in the last 30 days",
    )
    # Deploy signal — recency-decayed weight.
    _add(
        "deploy", deploys,
        "Matrix Approvals · applied deployments · 30d",
        lambda s: f"{int(s * 100)}% of applied deploys in the last 30 days",
    )
    # Contributor signal — for code-defined resources.
    _add(
        "contrib", contribs,
        "Git · IaC repo · file commit authors",
        lambda s: f"{int(s * 100)}% of recent commits on the file defining this resource",
    )
    # Tag signal — floor. Only counts if the owner tag names an email
    # that's already a candidate; otherwise the tag creates a new
    # candidate at share=1.0.
    if tag_owner:
        contributions.setdefault(tag_owner, {})["tag"] = 1.0
        notes.setdefault(tag_owner, {})["tag"] = (
            f"resource.tags.owner == {tag_owner}"
        )
        sources.setdefault(tag_owner, {})["tag"] = "Azure Resource Graph · tags"

    # No signals at all — fall back to RG-based grouping. Owner
    # email is intentionally empty: the team name is a container
    # boundary, not evidence for a specific person. UI renders
    # "no primary owner" and prompts for a tag or a real deploy.
    if not contributions:
        rg_name_raw = _rg_from_arm_id(resource_id)
        rg_name_lower = rg_name_raw.lower()
        if rg_name_raw:
            # Known-prefix match wins — customer-branded team name.
            for prefix, team, cost_center in RG_PREFIX_TO_TEAM:
                if rg_name_lower.startswith(prefix):
                    signals = [Signal(
                        signal="rg_prefix", share=1.0, weighted=0.0,
                        note=f"resource-group `{rg_name_raw}` matches `{prefix}*` convention — team assigned, owner unknown",
                        source_ref="Matrix · rg-prefix map · project defaults",
                    )]
                    return ("", team, cost_center, "rg_prefix", "low", 0.0, signals, [])
            # No prefix match — use the RG name itself as the team
            # so the treemap still groups by real container
            # boundaries instead of dumping everything into one
            # giant "Unassigned" bucket.
            signals = [Signal(
                signal="rg_prefix", share=1.0, weighted=0.0,
                note=f"grouped by resource-group `{rg_name_raw}` — no owner tag, no activity signal",
                source_ref="Matrix · resource-group container",
            )]
            return ("", f"rg: {rg_name_raw}", "", "rg_prefix", "low", 0.0, signals, [])
        return ("", "Unassigned", "", "unassigned", "unassigned", 0.0, [], [])

    # Compute weighted score per candidate.
    scored: list[tuple[str, float, dict[str, float]]] = []
    for email, sig_map in contributions.items():
        weighted_sum = sum(
            share * SIGNAL_WEIGHTS.get(sig, 0.0)
            for sig, share in sig_map.items()
        )
        scored.append((email, weighted_sum, sig_map))
    scored.sort(key=lambda x: -x[1])

    winner_email, winner_score, winner_sigs = scored[0]
    second_score = scored[1][1] if len(scored) > 1 else 0.0
    signal_families = len(winner_sigs)

    confidence = _classify_confidence(winner_score, second_score, signal_families)

    # Dominant signal — the highest-weighted one in the winner's set.
    dominant_signal: OwnershipSource = max(
        winner_sigs.items(),
        key=lambda kv: kv[1] * SIGNAL_WEIGHTS.get(kv[0], 0.0),
    )[0]  # type: ignore[assignment]

    # Team resolution ladder:
    #   1. Explicit `team` tag
    #   2. Known RG-name prefix (customer-visible naming convention)
    #   3. Bare resource-group name — better than "Unassigned" when
    #      the customer's RGs don't follow our default prefix map.
    #      Preserves REAL grouping (all resources in the same RG
    #      cluster together in the treemap) instead of dumping
    #      everything into one giant "Unassigned" bucket.
    team = tag_team or ""
    cost_center = tag_cc or ""
    rg_name = _rg_from_arm_id(resource_id)
    if not team and rg_name:
        rg_lower = rg_name.lower()
        for prefix, t, cc in RG_PREFIX_TO_TEAM:
            if rg_lower.startswith(prefix):
                team = t
                cost_center = cost_center or cc
                break
    if not team and rg_name:
        # Fallback #3: use the customer's actual RG name so the
        # treemap groups by their real infrastructure boundaries.
        # Prefix with `rg:` so the UI can render a subtle badge
        # distinguishing this "team-by-container" from a "team-
        # by-explicit-tag" or "team-by-known-prefix".
        team = f"rg: {rg_name}"
    if not team:
        team = "Unassigned"

    # Build the why[] receipt for the WINNER.
    why: list[Signal] = []
    for sig_name, share in sorted(
        winner_sigs.items(),
        key=lambda kv: -kv[1] * SIGNAL_WEIGHTS.get(kv[0], 0.0),
    ):
        weight = SIGNAL_WEIGHTS.get(sig_name, 0.0)
        why.append(Signal(
            signal=sig_name,  # type: ignore[arg-type]
            share=round(share, 4),
            weighted=round(share * weight, 4),
            note=notes.get(winner_email, {}).get(sig_name, ""),
            source_ref=sources.get(winner_email, {}).get(sig_name, ""),
        ))

    # Build the alternatives list — up to top 3 runners-up.
    alternatives: list[ResourceAlternate] = []
    for email, sc, sig_map in scored[1:4]:
        if sc <= 0.0:
            continue
        top_sig = max(sig_map.items(), key=lambda kv: kv[1] * SIGNAL_WEIGHTS.get(kv[0], 0.0))
        alternatives.append(ResourceAlternate(
            owner_email=email,
            score=round(sc, 4),
            reason=notes.get(email, {}).get(top_sig[0], f"{int(top_sig[1] * 100)}% {top_sig[0]} signal"),
        ))

    return (
        winner_email, team, cost_center, dominant_signal,
        confidence, round(winner_score, 4), why, alternatives,
    )


def _rg_from_arm_id(arm_id: str) -> str:
    """Extract the resource-group segment from an ARM resource id.
    Returns empty string if the id doesn't include one (e.g. sub-
    scoped resources, AWS ARNs)."""
    if not arm_id:
        return ""
    parts = arm_id.split("/")
    try:
        idx = [p.lower() for p in parts].index("resourcegroups")
        return parts[idx + 1] if idx + 1 < len(parts) else ""
    except ValueError:
        return ""


# GUID pattern for Azure principal ids. Callers matching this are
# service principals or managed identities — filtered out of the
# activity signal so Matrix's own SP + CI bots don't drown out
# real humans.
_GUID_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
    re.IGNORECASE,
)


def _is_human_caller(caller: str) -> bool:
    """Filter for the Activity Log's ``caller`` field.

    Keeps: user principal names (contain ``@``, e.g.
    ``alice@contoso.com``).

    Drops:
      * Bare GUIDs — those are service-principal or managed-identity
        object IDs. Every ARM call Matrix itself makes shows up
        under its own SP's GUID; keeping them lets the platform
        drown out human activity.
      * ``Microsoft.*`` system callers.
      * Empty strings.
    """
    if not caller:
        return False
    lower = caller.lower().strip()
    if _GUID_RE.match(lower):
        return False
    if lower.startswith("microsoft."):
        return False
    # Human UPNs contain an @ symbol. Some legitimate service
    # accounts also have UPN-like addresses (e.g. `automation@…`) —
    # those get through, which is fine: they represent a real inbox
    # someone monitors.
    if "@" not in caller:
        return False
    return True


# ── Endpoint ───────────────────────────────────────────────────────

@router.get("/ownership", response_model=OwnershipReport)
async def get_ownership(
    subscription_id: str = Query(""),
    cloud: Cloud = Query("azure"),
) -> OwnershipReport:
    """Ownership rollup for the FinOps dashboard.

    Mock mode / missing creds / API failure → deterministic stub.
    Real path queries Azure Resource Graph for tags on every resource
    that shows up in the top-cost list, then joins against the
    live cost breakdown."""
    if settings.cloud_scan_mode == "mock":
        return _stub(subscription_id, reason="cloud_scan_mode=mock", cloud=cloud)
    if not subscription_id and cloud == "azure":
        return _stub(subscription_id, reason="missing subscription_id", cloud="azure")
    try:
        if cloud == "azure":
            return await _query_azure_ownership(subscription_id)
        return await _query_aws_ownership()
    except Exception as e:  # pragma: no cover — best-effort
        log.warning("cost.ownership.query_failed sub=%s err=%s", subscription_id, e)
        return _stub(subscription_id, reason=f"{cloud} query failed: {e}", cloud=cloud)


# ── Azure live path ────────────────────────────────────────────────

async def _query_azure_ownership(sub_id: str) -> OwnershipReport:
    """Join Cost Management top-resources with Azure Resource Graph
    tag + RBAC data. Three REST calls: Cost Management for per-
    resource $, Resource Graph for tags, and Resource Graph again
    for RBAC role assignments (real Azure AD principals with
    Owner/Contributor roles = real owners)."""
    # v2 · resolve creds via the shared ladder (env → Cloud Connect
    # DB → None). Enables the endpoint to work with credentials the
    # customer configured through the Cloud Connect UI, not just env
    # vars — that fixes the "dummy emails everywhere" bug when the
    # backend has never had ARM_* env vars set.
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

    # Query 1 — Cost Management group by ResourceId (billing MTD).
    # Uses ``type: "ActualCost"`` and ``timeframe: "BillingMonthToDate"``
    # so the number matches Azure Portal Cost Analysis exactly. Also
    # asks for BOTH the native billing-currency amount (Cost) and the
    # USD-normalized amount (CostUSD, when the sub exposes it) so
    # downstream callers can display native without an extra FX call.
    cm_url = f"https://management.azure.com/subscriptions/{sub_id}/providers/Microsoft.CostManagement/query?api-version=2023-11-01"
    cm_body = {
        "type": "ActualCost",
        "timeframe": "BillingMonthToDate",
        "dataset": {
            "granularity": "None",
            "aggregation": {
                "totalCost": {"name": "Cost", "function": "Sum"},
                "totalCostUSD": {"name": "CostUSD", "function": "Sum"},
            },
            "grouping": [{"type": "Dimension", "name": "ResourceId"}],
        },
    }
    # Query 2 — Resource Graph pull ALL tagged resources in scope.
    # Kusto query returns id + tags; we filter to the top-cost set
    # after the join to keep the payload bounded.
    rg_url = "https://management.azure.com/providers/Microsoft.ResourceGraph/resources?api-version=2022-10-01"
    rg_body = {
        "subscriptions": [sub_id],
        "query": "Resources | project id, name, type, tags",
    }

    async with httpx.AsyncClient(timeout=30) as client:
        cm = await client.post(cm_url, headers=headers, json=cm_body)
        cm.raise_for_status()
        rg = await client.post(rg_url, headers=headers, json=rg_body)
        rg.raise_for_status()

    # Build id → tags lookup.
    id_to_tags: dict[str, dict[str, str]] = {}
    id_to_name: dict[str, str] = {}
    id_to_type: dict[str, str] = {}
    for row in rg.json().get("data", []):
        rid = str(row.get("id") or "").lower()
        if not rid:
            continue
        id_to_tags[rid] = row.get("tags") or {}
        id_to_name[rid] = str(row.get("name") or "")
        id_to_type[rid] = str(row.get("type") or "")

    # Parse cost rows — index columns case-insensitively because
    # Cost Management returns names in inconsistent casing across
    # different subscription contract types.
    rows: list[ResourceOwnership] = []
    cm_props = cm.json().get("properties", {}) or {}
    col_names = [str(c.get("name", "")) for c in cm_props.get("columns", [])]
    idx_by_name = {name.lower(): i for i, name in enumerate(col_names)}
    cost_native_idx = idx_by_name.get("pretaxcost", idx_by_name.get("cost", 0))
    cost_usd_idx = idx_by_name.get("pretaxcostusd", idx_by_name.get("costusd", cost_native_idx))
    rid_idx = idx_by_name.get("resourceid", 1)
    # Same "does the USD column actually exist" check we do on the
    # live-spend parser — some Azure subs don't return PreTaxCostUSD.
    have_usd_column = idx_by_name.get("pretaxcostusd") is not None and idx_by_name.get("pretaxcostusd") != cost_native_idx
    # Read billing currency from the first row's Currency column.
    billing_currency = "USD"
    if "currency" in idx_by_name and cm_props.get("rows"):
        try:
            billing_currency = str(cm_props["rows"][0][idx_by_name["currency"]] or "USD").strip().upper() or "USD"
        except (IndexError, TypeError):
            billing_currency = "USD"

    # v2 · pull the activity + deploy signals in parallel with cost/tag.
    # Both are best-effort; a failure returns an empty map and the
    # scorer falls back to tag / rg-prefix.
    resource_ids = [
        str(row[rid_idx] or "").lower()
        for row in cm_props.get("rows", [])
    ]
    activity = await _query_activity_signal(headers, sub_id, resource_ids)
    deploys = await _query_deploy_signal(sub_id, resource_ids)
    contribs: dict[str, dict[str, float]] = {}  # git integration lands in a follow-up

    for row in cm_props.get("rows", []):
        try:
            cost_native = float(row[cost_native_idx])
        except (TypeError, ValueError, IndexError):
            cost_native = 0.0
        try:
            cost_usd = float(row[cost_usd_idx]) if have_usd_column else 0.0
        except (TypeError, ValueError, IndexError):
            cost_usd = 0.0
        # Filter by native — never zero on real rows, unlike USD which
        # can be zero when PreTaxCostUSD isn't in the response.
        if cost_native <= 0:
            continue
        rid = str(row[rid_idx] or "").lower()
        tags = id_to_tags.get(rid, {})
        name = id_to_name.get(rid) or rid.rsplit("/", 1)[-1] or "(unknown)"
        svc_type = id_to_type.get(rid) or _service_from_arm_id(rid)
        owner, team, cc, source, confidence, score, why, alts = _score_ownership(
            name, rid, tags,
            activity=activity, deploys=deploys, contribs=contribs,
        )
        rows.append(ResourceOwnership(
            resource_id=rid, resource_name=name, service=svc_type,
            monthly_usd=round(cost_usd, 2),
            monthly_native=round(cost_native, 2),
            owner_email=owner, team=team, cost_center=cc, source=source,
            confidence=confidence, score=score, why=why, alternatives=alts,
        ))

    return _aggregate(
        rows, cloud="azure", subscription_id=sub_id, stub=False,
        billing_currency=billing_currency,
    )


# ── Activity + deploy signal queries ───────────────────────────────
#
# Best-effort — a failure returns an empty map, and the scorer falls
# back to tag / rg-prefix. Never lets a signal query break the whole
# ownership response.

async def _query_activity_signal(
    headers: dict[str, str], sub_id: str, resource_ids: list[str],
) -> dict[str, dict[str, float]]:
    """Query Azure Monitor's **Management Events API** — the ARM
    endpoint that exposes the last 90 days of subscription control-
    plane events without needing a Log Analytics workspace.

    URL::

        GET /subscriptions/{sub}/providers/microsoft.insights/
            eventtypes/management/values
            ?api-version=2015-04-01
            &$filter=eventTimestamp ge '<start>'
                     and eventTimestamp le '<end>'
                     and resourceUri eq '<rid>'

    Why this instead of Log Analytics KQL?
      * No workspace to configure — every subscription has this
        endpoint enabled by default.
      * No extra RBAC role — the same Cost Management Reader / Reader
        RBAC the SP already has covers it.
      * Retention is 90 days (we only ever ask for 30) so the window
        is safely inside the retention floor.

    Trade-off: we can only filter one resource at a time in the URL,
    so we fire up to N parallel calls (bounded to 20 to stay well
    under ARM's 1200-per-minute rate limit for small subscriptions).
    For a customer with thousands of resources we'd shard by RG or
    fall through to the Log Analytics path.
    """
    if not resource_ids:
        return {}
    # Cap on how many resources we probe in one ownership refresh.
    # 20 keeps us at ≤ 20 ARM calls, well within the throttle budget
    # and fast enough (~2s wall-clock for a typical sub).
    top_rids = resource_ids[:20]
    from datetime import datetime, timedelta, timezone
    end = datetime.now(timezone.utc)
    start = end - timedelta(days=30)
    start_iso = start.strftime("%Y-%m-%dT%H:%M:%SZ")
    end_iso = end.strftime("%Y-%m-%dT%H:%M:%SZ")

    async def _fetch_one(client: httpx.AsyncClient, rid: str) -> tuple[str, dict[str, float]]:
        """Return (rid, {caller_email: op_count}) for one resource.
        Empty dict on any failure — never propagates."""
        # Build the ARM filter. Note: the API uses `resourceUri` for
        # the property name; `eventTimestamp ge …` uses ISO 8601 with
        # single-quoted string literals per OData spec.
        params = {
            "api-version": "2015-04-01",
            "$filter": (
                f"eventTimestamp ge '{start_iso}' and eventTimestamp le '{end_iso}' "
                f"and resourceUri eq '{rid}'"
            ),
            # Compact response — we only need caller + operationName.
            "$select": "caller,operationName,eventTimestamp",
        }
        url = f"https://management.azure.com/subscriptions/{sub_id}/providers/microsoft.insights/eventtypes/management/values"
        try:
            resp = await client.get(url, headers=headers, params=params, timeout=15)
            resp.raise_for_status()
            data = resp.json()
        except Exception as e:
            log.info("cost.ownership.activity.arm_failed rid=%s err=%s", rid[:60], e)
            return (rid, {})
        counts: dict[str, float] = {}
        for ev in data.get("value") or []:
            caller_obj = ev.get("caller") or ""
            caller = str(caller_obj).strip()
            if not _is_human_caller(caller):
                # Skip service principals + system callers so the
                # ownership signal reflects actual humans. Matrix
                # itself calls ARM constantly (probes, scans,
                # deployments) using its own SP; those calls would
                # otherwise dominate the "who touched this" signal
                # and mask the real users behind it.
                continue
            counts[caller] = counts.get(caller, 0.0) + 1.0
        return (rid, counts)

    async with httpx.AsyncClient() as client:
        import asyncio
        results = await asyncio.gather(*(_fetch_one(client, rid) for rid in top_rids))

    # Normalise per-resource event counts → share (0..1).
    out: dict[str, dict[str, float]] = {}
    for rid, counts in results:
        total = sum(counts.values())
        if total <= 0.0:
            continue
        out[rid.lower()] = {c: n / total for c, n in counts.items()}
    return out


async def _query_deploy_signal(
    _sub_id: str, resource_ids: list[str],
) -> dict[str, dict[str, float]]:
    """Query the Matrix Approvals + Deployments store for who approved
    and applied the last 30 days of Terraform against these resources.
    Weight is recency-decayed — a deploy 3 days ago outranks one from
    28 days ago.

    Best-effort — returns {} if the store isn't reachable.
    """
    # Reuses the SQLAlchemy session Matrix already has for the
    # deployments router. Kept as a local import so this module boots
    # without the DB on cold start.
    try:
        from ..db import SessionLocal
        from ..db.models import Deployment as DeploymentRow  # type: ignore
    except Exception:
        return {}
    if not resource_ids:
        return {}
    id_set = {r.lower() for r in resource_ids}

    from datetime import datetime, timedelta, timezone
    cutoff = datetime.now(timezone.utc) - timedelta(days=30)

    per_res: dict[str, dict[str, float]] = {}
    try:
        with SessionLocal() as db:
            # We don't know the exact column names on the Deployment
            # row without inspecting the schema, so we hedge — a
            # failing query gracefully returns {}.
            rows = db.query(DeploymentRow).filter(
                DeploymentRow.created_at >= cutoff,  # type: ignore[attr-defined]
            ).all()
    except Exception as e:  # pragma: no cover
        log.info("cost.ownership.deploy_query_failed err=%s", e)
        return {}

    now = datetime.now(timezone.utc)
    for d in rows:
        target = getattr(d, "target", "") or ""
        actor = getattr(d, "applied_by", None) or getattr(d, "approved_by", None) or ""
        created_at = getattr(d, "created_at", None)
        if not target or not actor or not created_at:
            continue
        # Attribute the deploy to every resource_id whose ARM path
        # matches the deploy's target string.
        matches = [rid for rid in id_set if target.lower() in rid or rid in target.lower()]
        if not matches:
            continue
        # Recency decay: weight = e^(−0.05 × days_ago).
        try:
            days_ago = max(0.0, (now - created_at).total_seconds() / 86400.0)
        except Exception:
            days_ago = 0.0
        weight = pow(2.71828, -0.05 * days_ago)
        for rid in matches:
            per_res.setdefault(rid, {})[actor] = per_res[rid].get(actor, 0.0) + weight

    # Normalise per-resource.
    out: dict[str, dict[str, float]] = {}
    for rid, callers in per_res.items():
        total = sum(callers.values())
        if total <= 0.0:
            continue
        out[rid] = {c: v / total for c, v in callers.items()}
    return out


def _service_from_arm_id(arm_id: str) -> str:
    """Extract the provider/type segment from an ARM id.
    ``.../providers/Microsoft.Databricks/workspaces/x`` → ``Microsoft.Databricks``."""
    if not arm_id:
        return "unknown"
    segs = arm_id.split("/")
    for i, s in enumerate(segs):
        if s.lower() == "providers" and i + 1 < len(segs):
            return segs[i + 1]
    return "unknown"


# ── AWS live path ──────────────────────────────────────────────────

async def _query_aws_ownership() -> OwnershipReport:
    """AWS ownership via Cost Explorer group by TAG. Uses the same
    tag-ladder-then-heuristic pattern as Azure."""
    try:
        import boto3
    except ImportError as e:
        raise RuntimeError("boto3 not installed on backend.") from e
    import asyncio
    from datetime import date
    loop = asyncio.get_running_loop()

    def _fetch() -> OwnershipReport:
        ce = boto3.client("ce")
        sts = boto3.client("sts")
        account_id = str(sts.get_caller_identity()["Account"])

        today = date.today()
        start = today.replace(day=1)
        # Group by RESOURCE_ID first — expensive on huge accounts but
        # bounded by MTD window; add pagination if it grows.
        resp = ce.get_cost_and_usage(
            TimePeriod={"Start": start.isoformat(), "End": today.isoformat()},
            Granularity="MONTHLY",
            Metrics=["UnblendedCost"],
            GroupBy=[{"Type": "TAG", "Key": "team"}],
        )
        # AWS returns the tag as "team$<value>"; parse that back out.
        rows: list[ResourceOwnership] = []
        for bucket in resp.get("ResultsByTime", []):
            for g in bucket.get("Groups", []):
                keys = g.get("Keys") or []
                raw = keys[0] if keys else ""
                team = raw.split("$", 1)[1] if "$" in raw else ""
                amt = 0.0
                try:
                    amt = float(g.get("Metrics", {}).get("UnblendedCost", {}).get("Amount", "0"))
                except (TypeError, ValueError):
                    amt = 0.0
                if amt <= 0:
                    continue
                rows.append(ResourceOwnership(
                    resource_id=f"tag:team={team}",
                    resource_name=team or "Unassigned",
                    service="(mixed)",
                    monthly_usd=round(amt, 2),
                    owner_email="",
                    team=team or "Unassigned",
                    cost_center="",
                    source="tag" if team else "unassigned",
                ))
        return _aggregate(rows, cloud="aws", subscription_id=account_id, stub=False)

    return await loop.run_in_executor(None, _fetch)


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


# ── Aggregation ────────────────────────────────────────────────────

def _aggregate(
    rows: list[ResourceOwnership], cloud: Cloud, subscription_id: str, stub: bool,
    stub_reason: str = "", billing_currency: str = "USD",
) -> OwnershipReport:
    """Roll per-resource rows up into by_team + by_owner tiers.

    Team share is computed against the ASSIGNED total (unassigned
    excluded from the denominator) so the treemap's percentages
    reflect responsibility of teams that actually own something —
    otherwise a large unassigned pool skews everyone else's share
    downward and reads misleadingly."""
    total = round(sum(r.monthly_usd for r in rows), 2)
    total_native = round(sum(r.monthly_native for r in rows), 2)
    unassigned = round(sum(r.monthly_usd for r in rows if r.team == "Unassigned"), 2)
    unassigned_native = round(sum(r.monthly_native for r in rows if r.team == "Unassigned"), 2)
    assigned_total = max(0.0, total - unassigned)

    by_team_map: dict[str, dict[str, Any]] = defaultdict(lambda: {
        "cost_usd": 0.0, "cost_native": 0.0, "resource_count": 0,
        "owner_emails": defaultdict(float),
        "cost_centers": defaultdict(int),
        "score_sum": 0.0,           # v2 · for avg_confidence
        "score_count": 0,
    })
    for r in rows:
        bucket = by_team_map[r.team]
        bucket["cost_usd"] += r.monthly_usd
        bucket["cost_native"] += r.monthly_native
        bucket["resource_count"] += 1
        bucket["score_sum"] += r.score
        bucket["score_count"] += 1
        if r.owner_email:
            # Use native amount for the per-owner ranking — same
            # currency across every row, no FX drift when different
            # subs are billed in different currencies.
            bucket["owner_emails"][r.owner_email] += r.monthly_native
        if r.cost_center:
            bucket["cost_centers"][r.cost_center] += 1

    by_team: list[TeamRollup] = []
    for team, data in by_team_map.items():
        owners_sorted = sorted(
            data["owner_emails"].items(), key=lambda kv: (-kv[1], kv[0]),
        )
        primary_owner = owners_sorted[0][0] if owners_sorted else ""
        ccs_sorted = sorted(
            data["cost_centers"].items(), key=lambda kv: (-kv[1], kv[0]),
        )
        primary_cc = ccs_sorted[0][0] if ccs_sorted else ""
        share = (
            round(data["cost_usd"] / assigned_total, 4)
            if assigned_total > 0 and team != "Unassigned"
            else 0.0
        )
        avg_conf = (
            round(data["score_sum"] / data["score_count"], 4)
            if data["score_count"] > 0 else 0.0
        )
        by_team.append(TeamRollup(
            team=team,
            cost_usd=round(data["cost_usd"], 2),
            cost_native=round(data["cost_native"], 2),
            owner_email=primary_owner, cost_center=primary_cc,
            resource_count=data["resource_count"], share=share,
            avg_confidence=avg_conf,
        ))
    # Sort by native — never zero when the row is real.
    by_team.sort(key=lambda t: (t.team == "Unassigned", -t.cost_native))

    # by_owner: flatten to (owner_email, team) tuples + per-owner avg score.
    owner_map: dict[tuple[str, str], dict[str, Any]] = defaultdict(
        lambda: {"cost_usd": 0.0, "cost_native": 0.0, "resource_count": 0, "score_sum": 0.0, "score_count": 0}
    )
    for r in rows:
        if not r.owner_email:
            continue
        key = (r.owner_email, r.team)
        owner_map[key]["cost_usd"] += r.monthly_usd
        owner_map[key]["cost_native"] += r.monthly_native
        owner_map[key]["resource_count"] += 1
        owner_map[key]["score_sum"] += r.score
        owner_map[key]["score_count"] += 1
    by_owner = [
        OwnerRollup(
            owner_email=email, team=team,
            cost_usd=round(data["cost_usd"], 2),
            cost_native=round(data["cost_native"], 2),
            resource_count=data["resource_count"],
            avg_confidence=round(data["score_sum"] / data["score_count"], 4)
                if data["score_count"] > 0 else 0.0,
        )
        for (email, team), data in owner_map.items()
    ]
    by_owner.sort(key=lambda o: -o.cost_native)

    # v2 · $ split by confidence band — surfaces "how much of my spend
    # is HIGH-confidence owned vs LOW / UNASSIGNED" at report level.
    confidence_usd: dict[Confidence, float] = {
        "high": 0.0, "medium": 0.0, "low": 0.0, "unassigned": 0.0,
    }
    for r in rows:
        confidence_usd[r.confidence] = round(
            confidence_usd.get(r.confidence, 0.0) + r.monthly_usd, 2,
        )

    return OwnershipReport(
        cloud=cloud,
        subscription_id=subscription_id or "(none)",
        scanned_at=datetime.now(timezone.utc).isoformat(),
        stub=stub, stub_reason=stub_reason,
        total_usd=total, unassigned_usd=unassigned,
        billing_currency=billing_currency,
        total_native=total_native,
        unassigned_native=unassigned_native,
        confidence_usd=confidence_usd,
        by_team=by_team, by_owner=by_owner, by_resource=rows,
    )


# ── Stub path ──────────────────────────────────────────────────────

def _stub(sub_id: str, reason: str, cloud: Cloud = "azure") -> OwnershipReport:
    """Deterministic stub, upgraded for v2.

    Every fake resource now carries realistic activity + deploy +
    contrib signal maps, so the scoring formula runs the same code
    path in stub as it will in live. The `source`, `confidence`, and
    `why[]` fields on each row are the OUTPUT of _score_ownership,
    never hand-set — that guarantees the stub demonstrates the real
    scoring behaviour instead of pre-canned answers."""
    seed = sum(ord(c) for c in (sub_id or f"matrix-{cloud}")) or 42
    base = 1200 + (seed % 800)

    # (rid, name, service, monthly, activity_map, deploy_map, contrib_map, tags)
    # Signal shares are chosen to exercise the three confidence bands:
    #   • dbx-prod, sql-orders, aks-prod: HIGH — dominant activity + deploy signal
    #   • adlsprod, api-orders:          MEDIUM — single-signal, unambiguous top
    #   • fw-hub, agw-hub, log-shared:   HIGH via tag agreement + activity
    #   • kv-prod:                       MEDIUM — tag only
    #   • vm-orphan:                     UNASSIGNED — no signals at all
    fake_resources: list[tuple[
        str, str, str, float,
        dict[str, float], dict[str, float], dict[str, float],
        dict[str, str],
    ]] = [
        # Databricks — canonical high-confidence example: 78% activity + 100% deploy + tag agrees
        (f"/subscriptions/{sub_id}/resourcegroups/rg-dataplat-prod/providers/Microsoft.Databricks/workspaces/dbx-prod",
         "dbx-prod", "Microsoft.Databricks", round(base * 0.28, 2),
         {"data-eng@matrix-demo.local": 0.78, "sre@matrix-demo.local": 0.14, "cicd-bot@matrix-demo.local": 0.08},
         {"data-eng@matrix-demo.local": 1.00},
         {"data-eng@matrix-demo.local": 0.60, "sre@matrix-demo.local": 0.40},
         {"owner": "data-eng@matrix-demo.local", "team": "Data Platform", "environment": "prod"}),

        (f"/subscriptions/{sub_id}/resourcegroups/rg-dataplat-prod/providers/Microsoft.Sql/servers/sql-orders",
         "sql-orders", "Microsoft.Sql", round(base * 0.11, 2),
         {"data-eng@matrix-demo.local": 0.65, "app-eng@matrix-demo.local": 0.25, "cicd-bot@matrix-demo.local": 0.10},
         {"data-eng@matrix-demo.local": 0.80, "app-eng@matrix-demo.local": 0.20},
         {"data-eng@matrix-demo.local": 0.70},
         {"owner": "data-eng@matrix-demo.local", "team": "Data Platform"}),

        (f"/subscriptions/{sub_id}/resourcegroups/rg-dataplat-prod/providers/Microsoft.Storage/storageAccounts/adlsprod",
         "adlsprod", "Microsoft.Storage", round(base * 0.08, 2),
         {"data-eng@matrix-demo.local": 0.40, "cicd-bot@matrix-demo.local": 0.60},  # ambiguous — cicd bot > human
         {},
         {},
         {"team": "Data Platform"}),  # no owner tag — Medium confidence expected

        (f"/subscriptions/{sub_id}/resourcegroups/rg-app-prod/providers/Microsoft.ContainerService/managedClusters/aks-prod",
         "aks-prod", "Microsoft.ContainerService", round(base * 0.17, 2),
         {"app-eng@matrix-demo.local": 0.82, "sre@matrix-demo.local": 0.12, "cicd-bot@matrix-demo.local": 0.06},
         {"app-eng@matrix-demo.local": 0.90, "sre@matrix-demo.local": 0.10},
         {"app-eng@matrix-demo.local": 0.75},
         {"owner": "app-eng@matrix-demo.local", "team": "App Eng", "environment": "prod"}),

        (f"/subscriptions/{sub_id}/resourcegroups/rg-app-prod/providers/Microsoft.Web/sites/api-orders",
         "api-orders", "Microsoft.Web", round(base * 0.06, 2),
         {"app-eng@matrix-demo.local": 0.55},
         {"app-eng@matrix-demo.local": 1.00},
         {},
         {"team": "App Eng"}),

        (f"/subscriptions/{sub_id}/resourcegroups/rg-network-hub/providers/Microsoft.Network/azureFirewalls/fw-hub",
         "fw-hub", "Microsoft.Network", round(base * 0.05, 2),
         {"network@matrix-demo.local": 0.90, "sre@matrix-demo.local": 0.10},
         {"network@matrix-demo.local": 1.00},
         {"network@matrix-demo.local": 1.00},
         {"owner": "network@matrix-demo.local", "team": "Network"}),

        (f"/subscriptions/{sub_id}/resourcegroups/rg-network-hub/providers/Microsoft.Network/applicationGateways/agw-hub",
         "agw-hub", "Microsoft.Network", round(base * 0.04, 2),
         {"network@matrix-demo.local": 0.70, "app-eng@matrix-demo.local": 0.30},
         {"network@matrix-demo.local": 1.00},
         {},
         {"team": "Network"}),

        (f"/subscriptions/{sub_id}/resourcegroups/rg-sre-shared/providers/Microsoft.OperationalInsights/workspaces/log-shared",
         "log-shared", "Microsoft.OperationalInsights", round(base * 0.05, 2),
         {"sre@matrix-demo.local": 0.85, "cicd-bot@matrix-demo.local": 0.15},
         {"sre@matrix-demo.local": 1.00},
         {"sre@matrix-demo.local": 0.90},
         {"owner": "sre@matrix-demo.local", "team": "Platform SRE"}),

        (f"/subscriptions/{sub_id}/resourcegroups/rg-security-prod/providers/Microsoft.KeyVault/vaults/kv-prod",
         "kv-prod", "Microsoft.KeyVault", round(base * 0.02, 2),
         {},   # no activity signal — Medium confidence via tag only
         {},
         {},
         {"owner": "security@matrix-demo.local", "team": "Security"}),

        # Legacy orphan — no signals at all, RG-prefix doesn't match a
        # known convention. Falls into UNASSIGNED, LOW confidence.
        (f"/subscriptions/{sub_id}/resourcegroups/legacy-imports/providers/Microsoft.Compute/virtualMachines/vm-orphan",
         "vm-orphan", "Microsoft.Compute", round(base * 0.09, 2),
         {}, {}, {}, {}),
    ]

    if cloud == "aws":
        svc_map = {
            "Microsoft.Databricks": "AmazonEMR", "Microsoft.ContainerService": "AmazonEKS",
            "Microsoft.Sql": "AmazonRDS", "Microsoft.Storage": "AmazonS3",
            "Microsoft.Web": "AWSLambda", "Microsoft.Network": "AmazonVPC",
            "Microsoft.OperationalInsights": "AmazonCloudWatch",
            "Microsoft.KeyVault": "AWSKMS", "Microsoft.Compute": "AmazonEC2",
        }
        fake_resources = [
            (
                f"arn:aws:{svc.lower().replace('microsoft.', '')}:us-east-1:{sub_id or '123456789012'}:instance/{name}",
                name, svc_map.get(svc, svc), mo, act, dep, con, tags,
            )
            for (_, name, svc, mo, act, dep, con, tags) in fake_resources
        ]

    # Build per-rid signal lookup maps in the shape _score_ownership expects.
    activity: dict[str, dict[str, float]] = {rid.lower(): act for (rid, _, _, _, act, _, _, _) in fake_resources}
    deploys: dict[str, dict[str, float]] = {rid.lower(): dep for (rid, _, _, _, _, dep, _, _) in fake_resources}
    contribs: dict[str, dict[str, float]] = {rid.lower(): con for (rid, _, _, _, _, _, con, _) in fake_resources}

    rows: list[ResourceOwnership] = []
    for (rid, name, svc, mo, _act, _dep, _con, tags) in fake_resources:
        owner, team, cc, source, confidence, score, why, alts = _score_ownership(
            name, rid, tags,
            activity=activity, deploys=deploys, contribs=contribs,
        )
        rows.append(ResourceOwnership(
            resource_id=rid, resource_name=name, service=svc,
            monthly_usd=mo,
            owner_email=owner, team=team, cost_center=cc, source=source,
            confidence=confidence, score=score, why=why, alternatives=alts,
        ))

    return _aggregate(rows, cloud=cloud, subscription_id=sub_id or "(none)",
                      stub=True, stub_reason=reason)
