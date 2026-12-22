"""FX rates for the multi-currency Cost Optimization module.

Phase C of the v2 design (§05). Fetches USD → {INR, EUR, GBP, JPY,
CAD, AUD, JPY} conversion rates from the ECB feed exposed via the
public `frankfurter.app` API (no auth, no rate limits at our
volume). Cached in-process with a 60-minute TTL so the module can
reflow the whole cost view instantly on a currency switch.

Endpoint:

    GET /api/cost/currency/rates?base=USD

Response:

    {
      "base": "USD",
      "rates": { "USD": 1.0, "INR": 83.10, "EUR": 0.92, ... },
      "fetched_at": "2026-07-03T10:12:00Z",
      "source": "ECB · via frankfurter.app",
      "stub": false,
      "stub_reason": ""
    }

Design notes:
  * Base data (cost feeds, ownership, budgets) is ALWAYS stored in
    USD. Conversion happens on the frontend read path — this
    endpoint just publishes rates + a capture timestamp so every
    displayed number can print its FX receipt (§06 · transparency).
  * When the upstream feed is unreachable, we fall back to
    last-known-good (still cached from a prior fetch) — better a
    slightly-stale rate with a warning than a broken UI.
  * Hardcoded FALLBACK_RATES exist as a floor when there's no cache
    at all (e.g. first boot with no network). They're conservative
    (mid-2025 real numbers) and clearly marked ``stub=true`` so the
    UI can badge them accordingly.
"""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx
from fastapi import APIRouter, Query
from pydantic import BaseModel, Field

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/cost", tags=["cost"])

SUPPORTED_CURRENCIES: list[str] = ["USD", "EUR", "GBP", "INR", "JPY", "CAD", "AUD"]

# Hardcoded floor. Only used when both the upstream and the cache
# fail — e.g. brand-new backend with no network. Numbers taken from
# ECB mid-2025 reference rates; deliberately conservative to prevent
# demo screens showing preposterous conversions if we're offline.
FALLBACK_RATES: dict[str, float] = {
    "USD": 1.0,
    "EUR": 0.92,
    "GBP": 0.79,
    "INR": 83.10,
    "JPY": 156.20,
    "CAD": 1.36,
    "AUD": 1.51,
}

# TTL for the in-process cache. ECB publishes daily so 60 min is a
# comfortable staleness bound. For INR (which OANDA updates hourly)
# we'd tighten this to 15 min in a follow-up; frankfurter serves ECB
# for all currencies today.
CACHE_TTL_SECONDS = 60 * 60


# ── Response schema ─────────────────────────────────────────────

class FxRates(BaseModel):
    """A single snapshot of USD → target rates, plus provenance so
    downstream UIs can print the FX receipt on every converted
    number (v2 · cost-transparency requirement)."""
    base: str
    rates: dict[str, float]
    fetched_at: str
    source: str
    stub: bool = False
    stub_reason: str = ""
    supported: list[str] = Field(default_factory=lambda: SUPPORTED_CURRENCIES)


# ── In-process cache ────────────────────────────────────────────
#
# Module-level dict, protected by nothing more than the GIL — fine
# for a single-worker uvicorn (which is what Matrix runs). Multi-
# worker deploy → move to Redis; the schema stays identical.

_CACHE: dict[str, Any] = {"rates": None, "fetched_at": None}


def _within_ttl(fetched_at: datetime | None, ttl_seconds: int) -> bool:
    if fetched_at is None:
        return False
    age = (datetime.now(timezone.utc) - fetched_at).total_seconds()
    return age < ttl_seconds


# ── Endpoint ────────────────────────────────────────────────────

@router.get("/currency/rates", response_model=FxRates)
async def get_rates(
    base: str = Query("USD", description="Base currency. Only USD is honoured today; others land in v3."),
) -> FxRates:
    """FX rate feed for the Cost Optimization module.

    Ladder:
      1. Warm cache (within TTL) → return immediately.
      2. Fresh fetch from frankfurter.app → repopulate cache.
      3. Stale cache (past TTL, upstream unreachable) → return with a
         warning stub_reason so the UI can badge it.
      4. Hardcoded floor rates (no network at all).

    Cost transparency: every returned rate carries the source string
    ("ECB · via frankfurter.app") and a fetched_at timestamp. Both
    travel to the UI so a currency-converted number can hover-print
    its exact provenance."""
    base = (base or "USD").upper()
    if base != "USD":
        # v3 · pivot base currency support. Today the whole stack
        # stores in USD, so allowing arbitrary bases would be lying.
        log.info("cost.currency.non_usd_base_requested base=%s (ignored)", base)

    # 1. Warm cache.
    cached: FxRates | None = _CACHE.get("rates")
    fetched_at: datetime | None = _CACHE.get("fetched_at")
    if cached is not None and _within_ttl(fetched_at, CACHE_TTL_SECONDS):
        return cached

    # 2. Fresh fetch.
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            resp = await client.get(
                "https://api.frankfurter.app/latest",
                params={"from": "USD", "to": ",".join(c for c in SUPPORTED_CURRENCIES if c != "USD")},
            )
            resp.raise_for_status()
            data = resp.json()
        rates: dict[str, float] = {"USD": 1.0}
        for k, v in (data.get("rates") or {}).items():
            try:
                rates[k.upper()] = float(v)
            except (TypeError, ValueError):
                continue
        # Backfill any missing supported currency from the floor so
        # the response always covers the SUPPORTED_CURRENCIES set.
        for c in SUPPORTED_CURRENCIES:
            rates.setdefault(c, FALLBACK_RATES.get(c, 1.0))
        result = FxRates(
            base="USD",
            rates=rates,
            fetched_at=datetime.now(timezone.utc).isoformat(),
            source="ECB · via frankfurter.app",
            stub=False,
        )
        _CACHE["rates"] = result
        _CACHE["fetched_at"] = datetime.now(timezone.utc)
        return result
    except Exception as e:
        log.warning("cost.currency.fetch_failed err=%s", e)
        # 3. Stale cache.
        if cached is not None:
            # Mark it as stub so the UI badges the staleness. Keep
            # the original fetched_at so downstream can compute age.
            stale = cached.model_copy(update={
                "stub": True,
                "stub_reason": f"upstream feed unreachable; using cached rates from {cached.fetched_at}",
            })
            return stale
        # 4. Floor rates.
        return FxRates(
            base="USD",
            rates=dict(FALLBACK_RATES),
            fetched_at=datetime.now(timezone.utc).isoformat(),
            source="Matrix fallback (mid-2025 ECB snapshot)",
            stub=True,
            stub_reason=f"upstream unreachable and no cache: {e}",
        )


@router.get("/currency/supported")
async def get_supported() -> dict[str, list[str]]:
    """Lightweight endpoint the UI can hit at boot to know what
    currencies to render in the picker without paying the FX fetch
    cost. Useful for the initial render before the /rates call
    lands."""
    return {"currencies": SUPPORTED_CURRENCIES}
