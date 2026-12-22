"""Authentication HTTP surface — mounted under ``/api/auth``.

Endpoints:

  POST   /api/auth/register           — local email + password sign-up
  POST   /api/auth/login              — local email + password sign-in
  POST   /api/auth/logout             — revoke the current bearer token
  GET    /api/auth/me                 — return the signed-in user
  GET    /api/auth/entra/configured   — whether Entra is wired (UI gate)
  GET    /api/auth/entra/start        — kick off Entra OAuth (returns URL)
  GET    /api/auth/entra/callback     — handle the OAuth callback

Authorisation header convention: ``Authorization: Bearer <token>``.
The token is returned by ``/login`` and ``/register`` — clients
store it (typically localStorage) + send it on every API call.

Failure modes are deliberately generic ("Invalid credentials.")
to avoid leaking whether an email exists in the system.
"""
from __future__ import annotations

import logging
from typing import Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.orm import Session as OrmSession

from ..db import User, get_db
from ..modules.shared.auth import (
    audit,
    create_local_user,
    create_session,
    get_active_session,
    get_user_by_email,
    hash_password,
    lockout,
    reset,
    revoke_session,
    session_token_from_bearer,
    touch_last_login,
    upsert_entra_user,
    verify_password,
)
from ..modules.shared.auth.entra import (
    authorize_url,
    exchange_code,
    is_entra_configured,
)
from ..modules.shared.auth.users import ProviderMismatchError
from ..modules.shared.tenants import resolve_by_domain

log = logging.getLogger(__name__)

router = APIRouter(prefix="/api/auth", tags=["auth"])


# ─── Request / response shapes ───────────────────────────────────────


def _validate_email_basic(v: str) -> str:
    """Loose email check — we don't pull in ``email-validator`` for
    this. Belt-and-braces validation lives at the auth-provider
    layer (Entra returns properly-formatted addresses; local users
    just need a plausible string)."""
    v = v.strip().lower()
    if "@" not in v or " " in v or len(v) < 5 or len(v) > 254:
        raise ValueError("Invalid email format.")
    return v


class RegisterRequest(BaseModel):
    email: str = Field(min_length=5, max_length=254)
    password: str = Field(min_length=8, max_length=128)
    name: str | None = None

    @field_validator("email")
    @classmethod
    def _email_ok(cls, v: str) -> str:
        return _validate_email_basic(v)


class LoginRequest(BaseModel):
    email: str = Field(min_length=5, max_length=254)
    password: str = Field(min_length=1, max_length=128)

    @field_validator("email")
    @classmethod
    def _email_ok(cls, v: str) -> str:
        return _validate_email_basic(v)


class UserOut(BaseModel):
    id: str
    email: str
    name: str | None
    provider: Literal["local", "entra", "saml", "oidc", "google", "github"]


class LoginResponse(BaseModel):
    user: UserOut
    token: str   # bearer token — store and send as Authorization header


class EntraConfiguredResponse(BaseModel):
    configured: bool


class EntraStartResponse(BaseModel):
    authorize_url: str


class ProvidersConfiguredResponse(BaseModel):
    """Step 3 — Login Method Selection. The Sign-In panel calls
    this on mount + after tenant resolution to decide which
    secondary-provider buttons are functional vs screen-only.

    A provider is ``configured=True`` when ALL of its env vars are
    set; otherwise the matching button still renders (per the
    founder spec) but clicking it returns 503 with a polite
    "Configure in Settings → Identity Provider" message.
    """

    entra: bool
    saml: bool
    oidc: bool
    github: bool


# ── Tenant Resolver (Step 2 of the entry flow) ──────────────────────


class TenantResolution(BaseModel):
    """Read-shape returned by ``GET /api/auth/tenant/resolve``.

    Mirrors the founder-spec data object: tenant_id, tenant_name,
    tenant_domain, identity_provider, enabled_products, region,
    compliance_profile, sso_required. Optional ``identity_provider_
    display_name`` lets the UI render a friendly label without
    looking up the IdP enum.
    """

    tenant_id: str
    tenant_name: str
    tenant_domain: str
    identity_provider: Literal["local", "entra", "saml", "oidc", "google", "github"]
    identity_provider_display_name: str | None = None
    enabled_products: list[Literal["build", "operate"]]
    region: str
    compliance_profile: Literal["public", "enterprise", "regulated"]
    sso_required: bool


# ─── Local auth ──────────────────────────────────────────────────────


@router.post("/register", response_model=LoginResponse)
def post_register(
    req: RegisterRequest,
    request: Request,
    db: OrmSession = Depends(get_db),
) -> LoginResponse:
    """Create a local-provider user + open a session immediately so
    the client doesn't need a second round-trip."""
    try:
        user = create_local_user(
            db, email=req.email, password=req.password, name=req.name,
        )
    except ProviderMismatchError as e:
        audit.record(
            db, action=audit.REGISTER, request=request,
            actor_email=req.email, outcome="failure",
            metadata={"reason": "provider_mismatch"},
        )
        raise HTTPException(status_code=409, detail=str(e)) from e
    except ValueError as e:
        audit.record(
            db, action=audit.REGISTER, request=request,
            actor_email=req.email, outcome="failure",
            metadata={"reason": str(e)},
        )
        raise HTTPException(status_code=409, detail=str(e)) from e
    touch_last_login(db, user)
    _row, token = create_session(
        db, user=user,
        user_agent=request.headers.get("user-agent"),
        ip_addr=request.client.host if request.client else None,
    )
    audit.record(
        db, action=audit.REGISTER, request=request,
        actor_user_id=user.id, actor_email=user.email,
    )
    return LoginResponse(user=_to_user_out(user), token=token)


@router.post("/login", response_model=LoginResponse)
def post_login(
    req: LoginRequest,
    request: Request,
    db: OrmSession = Depends(get_db),
) -> LoginResponse:
    """Local email + password sign-in. Generic 401 on any failure
    so attackers can't probe which emails exist.

    Lockout: 5 failures in 15 min on the same (email, ip) returns
    423 Locked until the sliding window clears. Audit log captures
    each failure + each lockout."""
    client_ip = request.client.host if request.client else None
    unlock_at = lockout.is_locked(db, email=req.email, ip_addr=client_ip)
    if unlock_at is not None:
        audit.record(
            db, action=audit.LOCKOUT, request=request,
            actor_email=req.email, outcome="failure",
            metadata={"unlock_at": unlock_at.isoformat()},
        )
        raise HTTPException(
            status_code=423,
            detail=(
                "Too many failed attempts. Try again after "
                f"{unlock_at.isoformat()}."
            ),
            headers={"X-Unlock-At": unlock_at.isoformat()},
        )

    user = get_user_by_email(db, req.email)
    if user is None or user.provider != "local":
        # Same response when the user doesn't exist or signed up via
        # a different provider — don't leak the distinction.
        reason = "unknown_user" if user is None else "provider_mismatch"
        lockout.record_failure(
            db, email=req.email, ip_addr=client_ip, reason=reason,
        )
        audit.record(
            db, action=audit.LOGIN_FAILURE, request=request,
            actor_email=req.email, outcome="failure",
            metadata={"reason": reason},
        )
        raise HTTPException(status_code=401, detail="Invalid credentials.")
    if not verify_password(req.password, user.password_hash):
        lockout.record_failure(
            db, email=req.email, ip_addr=client_ip, reason="bad_password",
        )
        audit.record(
            db, action=audit.LOGIN_FAILURE, request=request,
            actor_user_id=user.id, actor_email=user.email,
            outcome="failure", metadata={"reason": "bad_password"},
        )
        raise HTTPException(status_code=401, detail="Invalid credentials.")
    # Success — clear the in-window failures so the next failure
    # doesn't compound onto a forgiven streak.
    lockout.clear_failures(db, email=user.email)
    touch_last_login(db, user)
    _row, token = create_session(
        db, user=user,
        user_agent=request.headers.get("user-agent"),
        ip_addr=client_ip,
    )
    audit.record(
        db, action=audit.LOGIN_SUCCESS, request=request,
        actor_user_id=user.id, actor_email=user.email,
    )
    return LoginResponse(user=_to_user_out(user), token=token)


@router.post("/logout", status_code=204)
def post_logout(
    request: Request,
    authorization: str | None = Header(default=None),
    db: OrmSession = Depends(get_db),
) -> None:
    """Revoke the bearer token. Idempotent — re-revoking returns
    204 too. Clients clear their localStorage regardless."""
    token = session_token_from_bearer(authorization)
    actor_user_id = None
    actor_email = None
    if token:
        result = get_active_session(db, token)
        if result is not None:
            _session, user = result
            actor_user_id = user.id
            actor_email = user.email
        revoke_session(db, token)
    audit.record(
        db, action=audit.LOGOUT, request=request,
        actor_user_id=actor_user_id, actor_email=actor_email,
    )
    return None


@router.get("/me", response_model=UserOut)
def get_me(
    authorization: str | None = Header(default=None),
    db: OrmSession = Depends(get_db),
) -> UserOut:
    """Return the signed-in user (used by the frontend to rehydrate
    state on app start). 401 when the bearer token is missing,
    expired, or revoked."""
    token = session_token_from_bearer(authorization)
    if token is None:
        raise HTTPException(status_code=401, detail="Not authenticated.")
    result = get_active_session(db, token)
    if result is None:
        raise HTTPException(status_code=401, detail="Session expired. Sign in again.")
    _session, user = result
    return _to_user_out(user)


# ─── Tenant Resolver (Step 2 of the entry flow) ─────────────────────


@router.get("/tenant/resolve", response_model=TenantResolution | None)
def get_resolve_tenant(
    domain: str,
    db: OrmSession = Depends(get_db),
) -> TenantResolution | None:
    """Domain → tenant lookup. Returns ``null`` when no enterprise
    tenant matches that domain (the Sign-In panel then renders the
    password-only path).

    The frontend calls this on every keystroke (debounced) of the
    Organization Domain field so the user sees their enterprise
    resolve in real time.
    """
    row = resolve_by_domain(db, domain)
    if row is None:
        return None
    display = None
    cfg = row.identity_provider_config_json or {}
    if isinstance(cfg, dict):
        display = cfg.get("display_name") or None
    return TenantResolution(
        tenant_id=row.id,
        tenant_name=row.name,
        tenant_domain=row.domain,
        identity_provider=row.identity_provider,  # type: ignore[arg-type]
        identity_provider_display_name=display,
        enabled_products=list(row.enabled_products_json or []),  # type: ignore[arg-type]
        region=row.region,
        compliance_profile=row.compliance_profile,  # type: ignore[arg-type]
        sso_required=row.sso_required,
    )


# ─── Entra OAuth ─────────────────────────────────────────────────────


@router.get("/entra/configured", response_model=EntraConfiguredResponse)
def get_entra_configured() -> EntraConfiguredResponse:
    """UI calls this on /login mount — when ``configured=false``,
    the "Continue with Microsoft" button is hidden so the user
    isn't offered a button that 503s on click."""
    return EntraConfiguredResponse(configured=is_entra_configured())


@router.get("/providers/configured", response_model=ProvidersConfiguredResponse)
def get_providers_configured() -> ProvidersConfiguredResponse:
    """Step 3 — Login Method Selection. Returns which secondary
    providers are functional on this deployment. The four-button
    bank in the Sign-In panel renders regardless; only the
    ``configured=True`` ones can complete a sign-in. The rest 503
    on click with a setup hint."""
    from ..settings import settings as _s
    return ProvidersConfiguredResponse(
        entra=is_entra_configured(),
        saml=bool(
            _s.saml_idp_metadata_url and _s.saml_sp_entity_id
            and _s.saml_sp_cert and _s.saml_sp_private_key
        ),
        oidc=bool(
            _s.oidc_issuer and _s.oidc_client_id
            and _s.oidc_client_secret and _s.oidc_redirect_uri
        ),
        github=bool(
            _s.github_enterprise_base_url
            and _s.github_enterprise_client_id
            and _s.github_enterprise_client_secret
            and _s.github_enterprise_redirect_uri
        ),
    )


# ─── SAML / OIDC / GitHub Enterprise start stubs ─────────────────────
#
# All three return 503 today — real OAuth flows are deferred to
# go-live per ``_workspace/GO_LIVE_TRACKER.md``. The endpoints exist
# now so the frontend can wire its "Continue with X" buttons against
# a stable API surface; flipping each to a real flow is a swap of
# the stub body, not a contract change.


class _ProviderStartResponse(BaseModel):
    authorize_url: str


def _not_configured(provider: str, env_vars: list[str]) -> HTTPException:
    return HTTPException(
        status_code=503,
        detail=(
            f"{provider} is not configured on this deployment. "
            "Ask an admin to set the matching env vars: "
            + ", ".join(env_vars)
            + ". Tracked in _workspace/GO_LIVE_TRACKER.md."
        ),
    )


@router.get("/saml/start", response_model=_ProviderStartResponse)
def get_saml_start(return_to: str | None = None) -> _ProviderStartResponse:
    """SAML SSO start endpoint — returns the IdP authorize URL the
    browser navigates to. **Stub.** Real ``python3-saml``-backed
    handshake lands when SAML config env vars exist."""
    _ = return_to
    raise _not_configured(
        "SAML SSO",
        ["SAML_IDP_METADATA_URL", "SAML_SP_ENTITY_ID", "SAML_SP_CERT", "SAML_SP_PRIVATE_KEY"],
    )


@router.get("/oidc/start", response_model=_ProviderStartResponse)
def get_oidc_start(return_to: str | None = None) -> _ProviderStartResponse:
    """Generic OIDC start endpoint — for Auth0 / Keycloak / Cognito
    / etc. **Stub.** Real ``authlib``-backed handshake lands when
    OIDC config env vars exist."""
    _ = return_to
    raise _not_configured(
        "Generic OIDC",
        ["OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET", "OIDC_REDIRECT_URI"],
    )


@router.get("/github/start", response_model=_ProviderStartResponse)
def get_github_start(return_to: str | None = None) -> _ProviderStartResponse:
    """GitHub Enterprise OAuth start endpoint. **Stub.** Real flow
    against a per-deployment GitHub App lands at go-live."""
    _ = return_to
    raise _not_configured(
        "GitHub Enterprise",
        [
            "GITHUB_ENTERPRISE_BASE_URL",
            "GITHUB_ENTERPRISE_CLIENT_ID",
            "GITHUB_ENTERPRISE_CLIENT_SECRET",
            "GITHUB_ENTERPRISE_REDIRECT_URI",
        ],
    )


@router.get("/entra/start", response_model=EntraStartResponse)
def get_entra_start(return_to: str | None = None) -> EntraStartResponse:
    """Returns the URL the browser navigates to start the OAuth
    flow. The frontend reads this + sets ``window.location``."""
    if not is_entra_configured():
        raise HTTPException(
            status_code=503,
            detail=(
                "Microsoft Entra ID isn't configured on this deployment. "
                "Use email + password, or ask an admin to set the "
                "MICROSOFT_TENANT_ID / CLIENT_ID / CLIENT_SECRET / "
                "REDIRECT_URI env vars."
            ),
        )
    return EntraStartResponse(authorize_url=authorize_url(return_to=return_to))


@router.get("/entra/callback")
def get_entra_callback(
    code: str,
    state: str,
    request: Request,
    db: OrmSession = Depends(get_db),
) -> RedirectResponse:
    """Microsoft redirects here after the user authorises. We
    exchange the code, upsert the user, create a session, then
    bounce the browser back to the frontend's callback route with
    the bearer token in the URL fragment (so it never hits server
    access logs).

    The frontend's ``/auth/callback`` route picks up
    ``#token=<...>&return_to=<...>``, stores the token, and
    routes the user to ``return_to`` (or ``/``)."""
    try:
        claims, return_to = exchange_code(code=code, state=state)
    except RuntimeError as e:
        log.warning("auth.entra.callback.failed err=%s", e)
        # Redirect to login with an error param. Never echo the raw
        # error to the URL — that's a small leak surface.
        return RedirectResponse(url="/login?err=entra")
    try:
        user = upsert_entra_user(
            db,
            email=claims.email,
            name=claims.name,
            external_id=claims.external_id,
            tenant_id=claims.tenant_id,
        )
    except ProviderMismatchError as e:
        log.warning("auth.entra.callback.mismatch %s", e)
        return RedirectResponse(url="/login?err=provider_mismatch")
    touch_last_login(db, user)
    _row, token = create_session(
        db, user=user,
        user_agent=request.headers.get("user-agent"),
        ip_addr=request.client.host if request.client else None,
    )
    safe_return = (return_to or "/").lstrip("/")
    target = f"/auth/callback#token={token}&return_to=%2F{safe_return}"
    return RedirectResponse(url=target)


# ─── Password reset (admin-driven) ──────────────────────────────────


class AdminResetRequest(BaseModel):
    """Admin payload — identifies the target user by either email or
    id. Email is the common case (admin types it in the support
    console); id is for when the admin is staring at a user row."""

    user_email: str | None = Field(default=None, min_length=5, max_length=254)
    user_id: str | None = Field(default=None, max_length=32)

    @field_validator("user_email")
    @classmethod
    def _email_ok(cls, v: str | None) -> str | None:
        if v is None:
            return None
        return _validate_email_basic(v)


class AdminResetResponse(BaseModel):
    """The raw token is returned ONCE here. The admin pastes it into
    chat / phone for the user. Never stored or re-fetchable."""

    user_id: str
    user_email: str
    reset_token: str
    expires_at: str  # ISO-8601


class UserResetRequest(BaseModel):
    token: str = Field(min_length=8, max_length=128)
    new_password: str = Field(min_length=8, max_length=128)


@router.post("/admin/reset-password", response_model=AdminResetResponse)
def post_admin_reset_password(
    req: AdminResetRequest,
    request: Request,
    authorization: str | None = Header(default=None),
    db: OrmSession = Depends(get_db),
) -> AdminResetResponse:
    """Admin endpoint — issue a one-time reset token for a local
    user. The raw token is returned in the response **exactly once**;
    only its sha256 hash is persisted.

    Requires an authenticated admin session. Until RBAC enforcement
    lands ([GO_LIVE_TRACKER.md]) we accept any authenticated user
    as "admin" — the route is UI-gated. Real role check goes here at
    go-live.

    Returns 404 when the target user doesn't exist (admin needs to
    know they typo'd) — this is admin-only so the
    enumeration-prevention 401 logic doesn't apply."""
    token = session_token_from_bearer(authorization)
    if token is None:
        raise HTTPException(status_code=401, detail="Sign in to manage users.")
    active = get_active_session(db, token)
    if active is None:
        raise HTTPException(status_code=401, detail="Session expired. Sign in again.")
    _session, admin_user = active

    if not req.user_email and not req.user_id:
        raise HTTPException(
            status_code=400,
            detail="Provide either user_email or user_id.",
        )
    target: User | None = None
    if req.user_id:
        target = db.get(User, req.user_id)
    elif req.user_email:
        target = get_user_by_email(db, req.user_email)
    if target is None:
        raise HTTPException(status_code=404, detail="User not found.")
    if target.provider != "local":
        raise HTTPException(
            status_code=409,
            detail=(
                f"Cannot reset password — this user signs in via "
                f"{target.provider}. Passwords are managed by that provider."
            ),
        )
    row, raw_token = reset.issue_token(
        db, target_user=target, issued_by_email=admin_user.email,
    )
    audit.record(
        db, action=audit.PASSWORD_RESET_REQUESTED, request=request,
        actor_user_id=admin_user.id, actor_email=admin_user.email,
        target_type="user", target_id=target.id,
        metadata={
            "target_email": target.email,
            "expires_at": row.expires_at.isoformat(),
        },
    )
    return AdminResetResponse(
        user_id=target.id,
        user_email=target.email,
        reset_token=raw_token,
        expires_at=row.expires_at.isoformat(),
    )


@router.post("/reset-password", status_code=204)
def post_reset_password(
    req: UserResetRequest,
    request: Request,
    db: OrmSession = Depends(get_db),
) -> None:
    """User submits a token + their new password. On success the
    token is marked used + the user's scrypt hash is rotated.

    No bearer token required — the reset token IS the auth."""
    try:
        user = reset.redeem_token(
            db, raw_token=req.token, new_password=req.new_password,
        )
    except reset.ResetError as e:
        audit.record(
            db, action=audit.PASSWORD_RESET_COMPLETED, request=request,
            outcome="failure", metadata={"reason": str(e)},
        )
        raise HTTPException(status_code=400, detail=str(e)) from e
    # Drop any active sessions for this user so old browsers don't
    # keep working with the old password's session.
    from sqlalchemy import update
    from ..db import AuthSession
    from datetime import UTC, datetime
    db.execute(
        update(AuthSession)
        .where(AuthSession.user_id == user.id, AuthSession.revoked_at.is_(None))
        .values(revoked_at=datetime.now(UTC))
    )
    # And clear any in-window lockout so the user can sign in
    # immediately with the new password.
    lockout.clear_failures(db, email=user.email)
    db.commit()
    audit.record(
        db, action=audit.PASSWORD_RESET_COMPLETED, request=request,
        actor_user_id=user.id, actor_email=user.email,
    )
    return None


# ─── Helpers ────────────────────────────────────────────────────────


def _to_user_out(user) -> UserOut:
    return UserOut(
        id=user.id,
        email=user.email,
        name=user.name,
        provider=user.provider,
    )
