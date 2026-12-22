# identity/ — bounded context

> Tenants, users, sessions, SSO/OIDC/SAML, SCIM provisioning, RBAC.

## What lives here

- `domain.py` — `Organization`, `User`, `Session`, `Role`, `Permission` entities.
- `repository.py` — persistence (Postgres tables: `organizations`, `users`,
  `sessions`, `role_assignments`, `permissions`).
- `service.py` — `IdentityService` (sign-in, sign-out, current-user resolution,
  permission checks, SCIM user/group CRUD).
- `router.py` — `/api/auth/*` (sign-in/sign-out, current user),
  `/api/orgs/*`, `/api/scim/v2/*`.
- `deps.py` — `require_user`, `require_permission(resource, action)` — the
  only FastAPI dependencies the rest of the backend uses for authz.
- `events.py` — emits `UserSignedIn`, `UserCreated`, `RoleAssigned`, etc.

## What does NOT live here

- Per-feature authorization rules — those live with the feature
  (`catalog/`, `gitops/`, etc.) but **call** `identity.deps.require_permission`.
- Audit log persistence — that's `observability/audit.py`. We emit events
  here; `observability` subscribes.

## Dependency contract

This package may import from:

- `core/` (settings, events bus)
- `db/` (SQLAlchemy session)
- standard library + auth libs

This package **must not** import from any other bounded context.
Other packages may only import from `identity.deps` and `identity.service`.

## Build vs buy

Per [ADR-001](../../../_workspace/docs/adr/001-modular-monolith-bounded-contexts.md),
SSO/SCIM is a buy: Keycloak for self-host, Auth0 for SaaS. Both speak OIDC;
`IdentityService` configures which against `settings.identity_provider`.

## Roadmap phase

P0 — gates first enterprise pilot. Until then, `deps.require_user` returns
a single mock principal (`features/settings/account-data.ts` `CURRENT_USER`)
and `require_permission` is a no-op.
