"""Identity domain entities.

Schema is intentionally minimal — fields fill in during P0 (Postgres + Alembic).
Names are locked here so future code knows where to land.
"""
# from __future__ import annotations
# from pydantic import BaseModel
# from datetime import datetime
# from typing import Literal

# class Organization(BaseModel):
#     id: str
#     name: str
#     plan: Literal["starter", "pro", "enterprise"]
#     created_at: datetime
#     # data_residency, sso_enabled, scim_token, ...

# class User(BaseModel):
#     id: str
#     org_id: str
#     email: str
#     name: str
#     # idp_subject, mfa_enrolled, last_seen_at, ...

# class Session(BaseModel):
#     id: str
#     user_id: str
#     org_id: str
#     expires_at: datetime
#     # ip, user_agent, refresh_token_hash, ...

# class Role(BaseModel):
#     id: str          # "platform-admin" | "devops" | "viewer" | custom
#     org_id: str
#     name: str
#     permissions: list[str]  # ["projects:create", "policies:manage", ...]

# class Permission(BaseModel):
#     resource: str   # "projects" | "architectures" | "policies" | ...
#     action: str     # "create" | "read" | "update" | "delete" | "manage"
