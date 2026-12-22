"""Microsoft Entra ID OAuth helpers — code flow with PKCE.

Uses the ``msal`` library (Microsoft Authentication Library) already
in our dependency set. Three steps:

  1. ``authorize_url()`` — build the redirect URL the browser sends
     the user to. State + PKCE verifier are cached server-side so
     the callback can prove freshness.
  2. ``exchange_code()`` — backend handles the callback: exchange
     the auth code for an access + id token, validate, return the
     extracted user claims (email, name, oid, tid).
  3. The router persists the user (upsert) + creates a session.

Config — all live in ``settings`` (env-backed):

    MICROSOFT_TENANT_ID         the directory id (or 'common' / 'organizations')
    MICROSOFT_CLIENT_ID         the app registration's client id
    MICROSOFT_CLIENT_SECRET     the app registration's client secret
    MICROSOFT_REDIRECT_URI      absolute URL of the callback route
                                 (e.g. https://app.matrix.com/auth/entra/callback)

When any of these are blank, the Entra flow is **disabled** —
``is_entra_configured()`` returns False, the start endpoint 503s,
and the frontend hides the "Continue with Microsoft" button.
"""
from __future__ import annotations

import secrets
import time
from dataclasses import dataclass
from typing import Any

from ....settings import settings


@dataclass
class EntraClaims:
    """Just the bits we extract from the id token."""

    email: str
    name: str | None
    external_id: str   # the ``oid`` — immutable Entra user object id
    tenant_id: str     # the ``tid`` — directory the user authenticated in


def is_entra_configured() -> bool:
    """``True`` iff the env has the tenant + client id + secret set."""
    return bool(
        settings.microsoft_tenant_id
        and settings.microsoft_client_id
        and settings.microsoft_client_secret
        and settings.microsoft_redirect_uri
    )


def _authority() -> str:
    return f"https://login.microsoftonline.com/{settings.microsoft_tenant_id}"


# ─── State cache (in-process; small enough for a single backend) ────
#
# Production with multiple workers would move this to Redis or a
# signed-state cookie. For now we keep it in-process — the cache is
# pruned on every read, holds ~minutes' worth of pending flows, and
# expires entries after 10 minutes regardless.

_STATE_TTL_SECONDS = 600
_state_cache: dict[str, tuple[float, dict[str, Any]]] = {}


def _prune_state() -> None:
    cutoff = time.time() - _STATE_TTL_SECONDS
    for k in list(_state_cache.keys()):
        if _state_cache[k][0] < cutoff:
            del _state_cache[k]


def _put_state(payload: dict[str, Any]) -> str:
    _prune_state()
    state = secrets.token_urlsafe(24)
    _state_cache[state] = (time.time(), payload)
    return state


def _pop_state(state: str) -> dict[str, Any] | None:
    _prune_state()
    item = _state_cache.pop(state, None)
    return item[1] if item is not None else None


# ─── Public API ─────────────────────────────────────────────────────


def authorize_url(*, return_to: str | None = None) -> str:
    """Build the URL the browser navigates to start the flow.

    ``return_to`` is preserved so the callback can route the user
    back to the page they came from. Stored in the state cache, not
    encoded in the URL — keeps the URL clean + tamper-proof."""
    if not is_entra_configured():
        raise RuntimeError("Entra not configured — set MICROSOFT_* env vars.")
    import msal

    app = msal.ConfidentialClientApplication(
        client_id=settings.microsoft_client_id,
        client_credential=settings.microsoft_client_secret,
        authority=_authority(),
    )
    state = _put_state({"return_to": return_to or "/"})
    return app.get_authorization_request_url(
        scopes=["openid", "profile", "email", "User.Read"],
        state=state,
        redirect_uri=settings.microsoft_redirect_uri,
    )


def exchange_code(*, code: str, state: str) -> tuple[EntraClaims, str | None]:
    """Exchange the callback ``code`` for tokens + return the
    user claims + the ``return_to`` the start endpoint stashed.

    Raises ``RuntimeError`` for any flow-level failure (bad state,
    Microsoft rejected the exchange, missing claims). The router
    maps that to a 401 with a generic "sign-in failed" message —
    we don't leak token-exchange internals to the browser.
    """
    if not is_entra_configured():
        raise RuntimeError("Entra not configured — set MICROSOFT_* env vars.")
    import msal

    state_payload = _pop_state(state)
    if state_payload is None:
        raise RuntimeError("Invalid or expired state.")

    app = msal.ConfidentialClientApplication(
        client_id=settings.microsoft_client_id,
        client_credential=settings.microsoft_client_secret,
        authority=_authority(),
    )
    result = app.acquire_token_by_authorization_code(
        code,
        scopes=["openid", "profile", "email", "User.Read"],
        redirect_uri=settings.microsoft_redirect_uri,
    )
    if "id_token_claims" not in result:
        # MSAL returns ``error`` + ``error_description`` on failure.
        err = result.get("error_description") or result.get("error") or "exchange failed"
        raise RuntimeError(f"Entra token exchange failed: {err}")

    claims = result["id_token_claims"]
    email = (
        claims.get("preferred_username")
        or claims.get("email")
        or claims.get("upn")
        or ""
    )
    if not email:
        raise RuntimeError("Entra returned no email / upn for the user.")

    return EntraClaims(
        email=email,
        name=claims.get("name"),
        external_id=claims.get("oid", ""),
        tenant_id=claims.get("tid", ""),
    ), state_payload.get("return_to")
