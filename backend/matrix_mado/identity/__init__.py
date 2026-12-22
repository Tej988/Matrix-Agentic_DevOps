"""Identity & access — tenants, users, sessions, SSO/OIDC/SAML, SCIM, RBAC.

This package is the seam for everything authentication- and authorization-
related. Until P0 of the enterprise roadmap lands, callers go through a
deliberate mock (`identity.deps.require_user`) that returns a single tenant +
user; after P0, the same deps resolve against a real IdP-issued token.

Public exports (filled in during P0):
    Organization, User, Session, Permission     # domain.py
    IdentityService                              # service.py
    require_user, require_permission             # deps.py (FastAPI Depends)
"""
