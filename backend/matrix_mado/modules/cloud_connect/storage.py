"""Per-tenant cloud-connection store — DB-backed with encryption at rest.

Replaces the Phase 1 in-memory dict. Auth payloads are encrypted via
Fernet before they hit the DB (see ``matrix_mado.core.secrets``); the
DB only ever stores ciphertext. The redacted ``ConnectionInfo``
projection is the only outbound shape — secrets never leave the
storage layer.

This file owns:
  • Persistence to the ``cloud_connections`` table.
  • Encrypt-on-write / decrypt-on-read of the auth payload.
  • Redactor that strips secrets when projecting to ``ConnectionInfo``.

Public API kept identical to the in-memory version — the routers
don't change.
"""
from __future__ import annotations

import json
import secrets
from collections.abc import Iterable
from dataclasses import dataclass

from sqlalchemy import select

from ...core.secrets import decrypt, encrypt
from ...db import SessionLocal
from ...db.models import CloudConnection as CloudConnectionRow
from .schemas import (
    AuthPayload,
    AwsAccessKeyAuth,
    AwsAssumeRoleAuth,
    AzureSpAuth,
    ConnectionDraft,
    ConnectionInfo,
    ConnectionStatus,
)


# ── Internal "decrypted view" shape ────────────────────────────────────────
@dataclass
class StoredConnection:
    """Decrypted, in-memory shape callers consume. The auth payload is
    a typed AuthPayload (AzureSpAuth / AwsAccessKeyAuth / etc.) — same
    contract the routers and the infra-agent rely on.

    `to_info()` is the only path that serialises back to the browser
    and it drops the auth payload entirely."""

    id: str
    tenant_id: str
    label: str
    cloud: str
    auth: AuthPayload
    status: ConnectionStatus = "draft"
    scope_summary: str = ""
    last_tested_at: str | None = None
    last_scanned_at: str | None = None
    detail: str = ""

    def to_info(self) -> ConnectionInfo:
        # Surface non-secret scope identifiers so the UI can pass them
        # into cost / governance / drift queries without a round-trip
        # to decrypt the auth blob. Kind-specific because the field
        # name differs between Azure and AWS payloads.
        sub_id = getattr(self.auth, "subscription_id", None) if self.auth.kind == "azure_sp" else None
        region = getattr(self.auth, "default_region", None) if self.auth.kind != "azure_sp" else None
        return ConnectionInfo(
            id=self.id,
            label=self.label,
            cloud=self.cloud,            # type: ignore[arg-type]
            auth_kind=self.auth.kind,
            status=self.status,
            scope_summary=self.scope_summary,
            last_tested_at=self.last_tested_at,
            last_scanned_at=self.last_scanned_at,
            detail=self.detail,
            subscription_id=sub_id,
            default_region=region,
        )


def _new_id() -> str:
    return "cc_" + secrets.token_urlsafe(10)


# ── Encrypt / decrypt the typed AuthPayload ────────────────────────────────


def _encrypt_auth(auth: AuthPayload) -> str:
    """Dump the auth payload to JSON, encrypt with Fernet, return
    the urlsafe-base64 ciphertext for storage."""
    return encrypt(auth.model_dump_json())


def _decrypt_auth(kind: str, ciphertext: str) -> AuthPayload:
    """Decrypt + re-hydrate the right Pydantic auth subclass based on
    the `auth_kind` column. Raises if the kind isn't recognised — a
    DB row out of sync with the schema (e.g. someone hand-INSERTed)."""
    raw = decrypt(ciphertext)
    blob = json.loads(raw) if raw else {}
    if kind == "azure_sp":
        return AzureSpAuth.model_validate(blob)
    if kind == "aws_access_key":
        return AwsAccessKeyAuth.model_validate(blob)
    if kind == "aws_assume_role":
        return AwsAssumeRoleAuth.model_validate(blob)
    raise ValueError(f"unknown auth_kind in DB: {kind!r}")


# ── Row → StoredConnection projection ──────────────────────────────────────


def _row_to_stored(row: CloudConnectionRow) -> StoredConnection:
    return StoredConnection(
        id=row.id,
        tenant_id=row.tenant_id,
        label=row.label,
        cloud=row.cloud,
        auth=_decrypt_auth(row.auth_kind, row.encrypted_secret),
        status=row.status,                  # type: ignore[arg-type]
        scope_summary=row.scope_summary,
        last_tested_at=row.last_tested_at,
        last_scanned_at=row.last_scanned_at,
        detail=row.detail,
    )


# ── Public API (router-facing) ─────────────────────────────────────────────


def list_connections(tenant_id: str) -> list[StoredConnection]:
    with SessionLocal() as db:
        stmt = select(CloudConnectionRow).where(CloudConnectionRow.tenant_id == tenant_id)
        rows = list(db.execute(stmt).scalars())
        return [_row_to_stored(r) for r in rows]


def get_connection(tenant_id: str, connection_id: str) -> StoredConnection | None:
    with SessionLocal() as db:
        row = db.get(CloudConnectionRow, connection_id)
        if row is None or row.tenant_id != tenant_id:
            return None
        return _row_to_stored(row)


def create_connection(tenant_id: str, draft: ConnectionDraft) -> StoredConnection:
    """Persist a connection draft. Validates the auth payload kind matches
    the declared cloud — otherwise we'd have an Azure connection holding
    AWS creds and the test step would fail confusingly."""
    _validate_auth_matches_cloud(draft)
    with SessionLocal() as db:
        row = CloudConnectionRow(
            id=_new_id(),
            tenant_id=tenant_id,
            label=draft.label.strip(),
            cloud=draft.cloud,
            auth_kind=draft.auth.kind,
            encrypted_secret=_encrypt_auth(draft.auth),
            status="draft",
        )
        db.add(row)
        db.commit()
        db.refresh(row)
        return _row_to_stored(row)


def delete_connection(tenant_id: str, connection_id: str) -> bool:
    with SessionLocal() as db:
        row = db.get(CloudConnectionRow, connection_id)
        if row is None or row.tenant_id != tenant_id:
            return False
        db.delete(row)
        db.commit()
        return True


def get_edit_prefill(tenant_id: str, connection_id: str) -> dict | None:
    """Return the non-secret auth fields for the Edit modal to pre-fill.

    Decrypts the stored payload server-side, strips the secret(s), and
    returns the remaining identifiers. The wire-shape is a flat dict
    matched to `ConnectionEditPrefill` so the router doesn't need to
    know what auth kind it is."""
    stored = get_connection(tenant_id, connection_id)
    if stored is None:
        return None
    auth = stored.auth
    out: dict = {
        "id": stored.id,
        "label": stored.label,
        "cloud": stored.cloud,
        "auth_kind": auth.kind,
    }
    if auth.kind == "azure_sp":
        out["tenant_id"] = auth.tenant_id
        out["client_id"] = auth.client_id
        out["subscription_id"] = auth.subscription_id
    elif auth.kind == "aws_access_key":
        out["access_key_id"] = auth.access_key_id
        out["default_region"] = auth.default_region
    elif auth.kind == "aws_assume_role":
        out["role_arn"] = auth.role_arn
    return out


def update_connection(
    tenant_id: str, connection_id: str, draft: ConnectionDraft,
) -> StoredConnection | None:
    """Replace the auth payload + label on an existing connection.

    Used by the rotate-credentials flow when a customer's SP secret
    expires (Azure secrets max out at 24 months). Resets status to
    ``draft`` so the user re-runs Test to confirm the new bytes work
    against the cloud — old `scope_summary` / `last_tested_at` would
    be misleading after a rotation.
    """
    _validate_auth_matches_cloud(draft)
    with SessionLocal() as db:
        row = db.get(CloudConnectionRow, connection_id)
        if row is None or row.tenant_id != tenant_id:
            return None
        row.label = draft.label.strip()
        row.cloud = draft.cloud
        row.auth_kind = draft.auth.kind
        row.encrypted_secret = _encrypt_auth(draft.auth)
        row.status = "draft"
        row.scope_summary = ""
        row.last_tested_at = None
        row.detail = "Credentials rotated — click Test to verify."
        db.commit()
        db.refresh(row)
        return _row_to_stored(row)


def update_status(
    tenant_id: str,
    connection_id: str,
    *,
    status: ConnectionStatus | None = None,
    scope_summary: str | None = None,
    last_tested_at: str | None = None,
    last_scanned_at: str | None = None,
    detail: str | None = None,
) -> StoredConnection | None:
    with SessionLocal() as db:
        row = db.get(CloudConnectionRow, connection_id)
        if row is None or row.tenant_id != tenant_id:
            return None
        if status is not None:         row.status = status
        if scope_summary is not None:  row.scope_summary = scope_summary
        if last_tested_at is not None: row.last_tested_at = last_tested_at
        if last_scanned_at is not None:row.last_scanned_at = last_scanned_at
        if detail is not None:         row.detail = detail
        db.commit()
        db.refresh(row)
        return _row_to_stored(row)


# ── Helpers ────────────────────────────────────────────────────────────────


def to_infos(stored: Iterable[StoredConnection]) -> list[ConnectionInfo]:
    return [s.to_info() for s in stored]


def _validate_auth_matches_cloud(draft: ConnectionDraft) -> None:
    """Each cloud expects a specific auth kind; raises ValueError on
    mismatch so the router returns 400 cleanly."""
    if draft.cloud == "azure" and not isinstance(draft.auth, AzureSpAuth):
        raise ValueError("Azure connections require an azure_sp auth payload.")
    if draft.cloud == "aws" and not isinstance(draft.auth, (AwsAccessKeyAuth, AwsAssumeRoleAuth)):
        raise ValueError("AWS connections require an aws_access_key or aws_assume_role auth payload.")
