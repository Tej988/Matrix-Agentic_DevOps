"""Tenant Resolver Service implementation.

The resolver is read-heavy — every keystroke on the Sign-In panel's
Organization Domain field triggers a lookup. We normalize the input
(strip @, lowercase, drop whitespace) before matching against
``tenants.domain``.

Seed at boot — three example tenants so the demo has something to
resolve against on a fresh install:

  • northwindtech.com — Entra ID · Build + Operate · Europe ·
                       Enterprise · SSO required
  • matrix.dev       — Entra ID · Build + Operate · US-East ·
                       Enterprise · SSO optional
  • acme.com         — Local · Build only · US-West · Public ·
                       SSO not required

The seed is idempotent — re-running on an existing install only
inserts missing rows; existing rows are left alone so an admin who
edits them in production isn't overwritten.
"""
from __future__ import annotations

import logging
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session as OrmSession

from ....db import Tenant

log = logging.getLogger(__name__)


# ─── Public API ──────────────────────────────────────────────────────


def resolve_by_domain(db: OrmSession, raw: str) -> Tenant | None:
    """Look up a tenant by user-typed domain. Returns None when no
    enterprise tenant matches — the Sign-In panel then renders the
    password-only path."""
    domain = _normalize(raw)
    if not domain:
        return None
    stmt = select(Tenant).where(Tenant.domain == domain)
    return db.execute(stmt).scalar_one_or_none()


def get_tenant(db: OrmSession, tenant_id: str) -> Tenant | None:
    return db.get(Tenant, tenant_id)


def list_tenants(db: OrmSession) -> list[Tenant]:
    return list(db.execute(select(Tenant).order_by(Tenant.domain.asc())).scalars().all())


def upsert_tenant(
    db: OrmSession,
    *,
    name: str,
    domain: str,
    identity_provider: str = "local",
    identity_provider_config: dict[str, Any] | None = None,
    enabled_products: list[str] | None = None,
    region: str = "us-east",
    compliance_profile: str = "enterprise",
    sso_required: bool = False,
) -> Tenant:
    """Insert-or-update a tenant by domain. Used by the seed + the
    admin pages once those land."""
    normalised = _normalize(domain) or domain.lower().strip()
    existing = db.execute(
        select(Tenant).where(Tenant.domain == normalised)
    ).scalar_one_or_none()
    if existing is not None:
        existing.name = name
        existing.identity_provider = identity_provider
        existing.identity_provider_config_json = identity_provider_config or {}
        existing.enabled_products_json = enabled_products or []
        existing.region = region
        existing.compliance_profile = compliance_profile
        existing.sso_required = sso_required
        db.commit()
        db.refresh(existing)
        return existing
    row = Tenant(
        name=name,
        domain=normalised,
        identity_provider=identity_provider,
        identity_provider_config_json=identity_provider_config or {},
        enabled_products_json=enabled_products or [],
        region=region,
        compliance_profile=compliance_profile,
        sso_required=sso_required,
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


# ─── Boot-time seed ──────────────────────────────────────────────────


_SEED: list[dict[str, Any]] = [
    {
        "name": "Northwind Technologies",
        "domain": "northwindtech.com",
        "identity_provider": "entra",
        "identity_provider_config": {
            "tenant_id": "common",
            "display_name": "Northwind Tech (Microsoft Entra ID)",
        },
        "enabled_products": ["build", "operate"],
        "region": "europe",
        "compliance_profile": "enterprise",
        "sso_required": True,
    },
    {
        "name": "Matrix (Demo)",
        "domain": "matrix.dev",
        "identity_provider": "entra",
        "identity_provider_config": {
            "tenant_id": "common",
            "display_name": "Matrix Demo (Microsoft Entra ID)",
        },
        "enabled_products": ["build", "operate"],
        "region": "us-east",
        "compliance_profile": "enterprise",
        "sso_required": False,
    },
    {
        "name": "Acme (Sandbox)",
        "domain": "acme.com",
        "identity_provider": "local",
        "identity_provider_config": {},
        "enabled_products": ["build"],
        "region": "us-west",
        "compliance_profile": "public",
        "sso_required": False,
    },
]


def boot_seed_tenants(db: OrmSession) -> int:
    """Idempotent seed — only inserts rows for domains that don't
    already exist. Returns the count inserted."""
    # ``select(Tenant.domain).scalars().all()`` returns raw strings
    # (the column values), not Tenant rows — so we treat each item
    # as a string directly. The earlier ``t.domain`` was a bug that
    # got swallowed by the lifespan try/except + meant the seed
    # never ran on fresh installs.
    existing = set(db.execute(select(Tenant.domain)).scalars().all())
    inserted = 0
    for spec in _SEED:
        domain = _normalize(spec["domain"]) or spec["domain"]
        if domain in existing:
            continue
        row = Tenant(
            name=spec["name"],
            domain=domain,
            identity_provider=spec["identity_provider"],
            identity_provider_config_json=spec["identity_provider_config"],
            enabled_products_json=spec["enabled_products"],
            region=spec["region"],
            compliance_profile=spec["compliance_profile"],
            sso_required=spec["sso_required"],
        )
        db.add(row)
        inserted += 1
    if inserted:
        db.commit()
        log.info("tenants.seed.inserted count=%d", inserted)
    return inserted


# ─── Helpers ─────────────────────────────────────────────────────────


def _normalize(raw: str) -> str:
    """Normalize user-typed domain input — accepts ``acme.com``,
    ``  ACME.COM  ``, or a full email ``alice@acme.com``. Returns
    the lowercased domain or empty string for unusable input."""
    if not raw:
        return ""
    v = raw.strip().lower()
    # User might paste an email — keep just the @domain part.
    if "@" in v:
        v = v.split("@", 1)[1]
    # Strip leading ``www.`` for forgiving matching.
    if v.startswith("www."):
        v = v[4:]
    if "." not in v or " " in v:
        return ""
    return v
