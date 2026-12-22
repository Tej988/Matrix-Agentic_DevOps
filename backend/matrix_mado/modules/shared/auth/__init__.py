"""Authentication subsystem — local email/password + Entra OAuth.

The exports below are the public surface every router + middleware
imports. Internal helpers (scrypt parameters, OAuth state cache) stay
private inside the submodules.
"""
from . import audit, lockout, reset
from .passwords import hash_password, verify_password
from .sessions import (
    create_session,
    get_active_session,
    revoke_session,
    session_token_from_bearer,
)
from .users import (
    create_local_user,
    upsert_entra_user,
    get_user_by_email,
    get_user_by_id,
    touch_last_login,
)

__all__ = [
    "audit",
    "create_local_user",
    "create_session",
    "get_active_session",
    "get_user_by_email",
    "get_user_by_id",
    "hash_password",
    "lockout",
    "reset",
    "revoke_session",
    "session_token_from_bearer",
    "touch_last_login",
    "upsert_entra_user",
    "verify_password",
]
