"""Tenant Resolver Service — Step 2 of the entry flow.

Domain → tenant lookup. Returns identity provider, enabled products,
region, compliance posture, SSO-required flag. The Sign-In panel
calls this on every keystroke (debounced) so the user sees their
enterprise resolve in real time.

Public API:

  - ``resolve_by_domain(db, domain)``  — returns Tenant or None.
  - ``get_tenant(db, tenant_id)``      — by id.
  - ``list_tenants(db)``               — for admin pages.
  - ``upsert_tenant(db, ...)``         — admin / seed.
  - ``boot_seed_tenants(db)``          — idempotent seed at startup.
"""
from .service import (
    boot_seed_tenants,
    get_tenant,
    list_tenants,
    resolve_by_domain,
    upsert_tenant,
)

__all__ = [
    "boot_seed_tenants",
    "get_tenant",
    "list_tenants",
    "resolve_by_domain",
    "upsert_tenant",
]
