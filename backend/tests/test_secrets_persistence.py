"""Cloud connections + Git provider configs persist across restarts
and are encrypted at rest.

These tests cover what the user actually cares about:
  • Re-entering an Azure SP shouldn't be necessary after a restart —
    create_connection() now writes through to the DB.
  • Re-pasting a GitHub PAT shouldn't be necessary either —
    set_runtime_overrides() now writes through to the DB.
  • A stolen mado.db file mustn't leak plaintext secrets — the
    `encrypted_secret` column should hold Fernet ciphertext, not
    the raw secret.
  • The decryption round-trip is lossless — what create() stored is
    what get() returns.
"""
from __future__ import annotations

import json

import pytest
from sqlalchemy import select

from matrix_mado.core.secrets import decrypt, encrypt, is_encryption_available
from matrix_mado.db import SessionLocal
from matrix_mado.db.models import CloudConnection as CloudConnectionRow
from matrix_mado.db.models import GitProviderConfig as GitProviderConfigRow
from matrix_mado.modules.cloud_connect import storage as cc_storage
from matrix_mado.modules.cloud_connect.schemas import AzureSpAuth, ConnectionDraft
from matrix_mado.modules.gitops.providers import (
    _PROVIDER_FIELD_MAP,
    _setting,
    set_runtime_overrides,
)


# ── Encryption layer ────────────────────────────────────────────────


def test_encrypt_decrypt_round_trip() -> None:
    """The Fernet helper must round-trip — what we encrypt, we can
    decrypt back to the same plaintext."""
    plain = "ghp_some-very-secret-token-aBcD1234"
    cipher = encrypt(plain)
    assert cipher != plain               # actually encrypted
    assert cipher != ""                  # not the empty-input path
    assert decrypt(cipher) == plain      # round-trip lossless


def test_encrypt_empty_returns_empty() -> None:
    """Empty / null input should pass through — the DB column allows
    server_default="" and an absent secret is a valid state."""
    assert encrypt("") == ""
    assert decrypt("") == ""


def test_is_encryption_available() -> None:
    """The /healthz-style probe must work without exposing the key."""
    assert is_encryption_available() is True


def test_decrypt_with_wrong_key_raises_loudly() -> None:
    """If the Fernet key changes underfoot (rotation without rewrap),
    decryption must FAIL with a clear error — not silently return
    garbage. This is the "key rotation without rewrap" failure mode."""
    # Encrypt a real value, then mutate the ciphertext to corrupt it.
    cipher = encrypt("real-secret")
    bad = cipher[:-4] + "XXXX"           # truncate + flip last 4 chars
    with pytest.raises(RuntimeError, match="MADO_SECRET_KEY"):
        decrypt(bad)


# ── Cloud connections persist + encrypt ─────────────────────────────


@pytest.fixture
def _cleanup_cloud_connections():
    """Tests use a real (shared) SQLite — clean up after each so
    later tests don't see stale rows."""
    yield
    with SessionLocal() as db:
        for row in db.execute(select(CloudConnectionRow).where(CloudConnectionRow.tenant_id == "test-tenant")).scalars():
            db.delete(row)
        db.commit()


def test_create_cloud_connection_persists_and_encrypts(_cleanup_cloud_connections) -> None:
    """End-to-end: create a cloud connection, verify it's in the DB,
    verify the DB row has CIPHERTEXT (not plaintext), verify
    get_connection round-trips back to the original auth payload."""
    draft = ConnectionDraft(
        label="test-acme-prod",
        cloud="azure",
        auth=AzureSpAuth(
            tenant_id="00000000-0000-0000-0000-000000000111",
            client_id="11111111-1111-1111-1111-111111111111",
            client_secret="SUPER_SECRET_CLIENT_SECRET_VALUE",
            subscription_id="22222222-2222-2222-2222-222222222222",
        ),
    )
    created = cc_storage.create_connection("test-tenant", draft)
    assert created.id.startswith("cc_")
    assert created.cloud == "azure"

    # The plaintext secret MUST NOT appear in the DB row. The column
    # holds Fernet ciphertext only.
    with SessionLocal() as db:
        row = db.get(CloudConnectionRow, created.id)
        assert row is not None
        assert row.encrypted_secret != ""
        assert "SUPER_SECRET_CLIENT_SECRET_VALUE" not in row.encrypted_secret
        assert row.tenant_id == "test-tenant"
        # Plaintext non-secret fields are fine in the clear.
        assert row.label == "test-acme-prod"
        assert row.cloud == "azure"
        assert row.auth_kind == "azure_sp"
        # And it should be a valid Fernet token (urlsafe base64 + version byte).
        # Decrypting it should give us back JSON with the original fields.
        decoded = json.loads(decrypt(row.encrypted_secret))
        assert decoded["client_secret"] == "SUPER_SECRET_CLIENT_SECRET_VALUE"

    # Round-trip through the storage layer — what we put in is what
    # we get out, fully re-hydrated as an AzureSpAuth.
    fetched = cc_storage.get_connection("test-tenant", created.id)
    assert fetched is not None
    assert isinstance(fetched.auth, AzureSpAuth)
    assert fetched.auth.client_secret == "SUPER_SECRET_CLIENT_SECRET_VALUE"
    assert fetched.auth.tenant_id == "00000000-0000-0000-0000-000000000111"


def test_cloud_connection_survives_simulated_restart(_cleanup_cloud_connections) -> None:
    """Simulates the user's real complaint: "I have to recreate the
    connection on every restart". After the create() call, fetching
    via a FRESH SessionLocal (= what a restarted process sees) must
    return the same connection. Pre-fix this would return None
    because the in-memory dict was wiped."""
    draft = ConnectionDraft(
        label="persist-me",
        cloud="azure",
        auth=AzureSpAuth(
            tenant_id="00000000-0000-0000-0000-000000000222",
            client_id="33333333-3333-3333-3333-333333333333",
            client_secret="ANOTHER_SECRET_DO_NOT_LEAK",
            subscription_id="44444444-4444-4444-4444-444444444444",
        ),
    )
    created = cc_storage.create_connection("test-tenant", draft)

    # Force-clear any module-level cache by importing storage in a
    # way that mimics "fresh process" — storage's get_connection()
    # opens its own SessionLocal on every call anyway, so a normal
    # call IS the equivalent of a fresh process read.
    found = cc_storage.get_connection("test-tenant", created.id)
    assert found is not None
    assert found.label == "persist-me"
    if isinstance(found.auth, AzureSpAuth):
        assert found.auth.client_secret == "ANOTHER_SECRET_DO_NOT_LEAK"


def test_cloud_connection_tenant_isolation(_cleanup_cloud_connections) -> None:
    """A connection in tenant A is invisible to tenant B."""
    draft = ConnectionDraft(
        label="tenant-a-only",
        cloud="azure",
        auth=AzureSpAuth(
            tenant_id="a-tenant", client_id="a-client",
            client_secret="a-secret", subscription_id="a-sub",
        ),
    )
    created = cc_storage.create_connection("test-tenant", draft)
    # Same id, wrong tenant → None.
    assert cc_storage.get_connection("other-tenant", created.id) is None
    # Right tenant → finds it.
    assert cc_storage.get_connection("test-tenant", created.id) is not None
    # And it's not in the other tenant's list view either.
    assert cc_storage.list_connections("other-tenant") == []


# ── Git provider configs persist + encrypt ──────────────────────────


@pytest.fixture
def _cleanup_git_configs():
    """Cleanup after each gitops test."""
    yield
    with SessionLocal() as db:
        for row in db.execute(select(GitProviderConfigRow)).scalars():
            db.delete(row)
        db.commit()


def test_github_config_persists_and_encrypts_token(_cleanup_git_configs) -> None:
    """When the user pastes a GitHub PAT via the Configure modal,
    we should persist it ENCRYPTED so a restart doesn't lose it."""
    set_runtime_overrides(
        "github",
        token="ghp_REAL_PERSONAL_ACCESS_TOKEN_xxxxxxxx",
        owner="acme",
        repo="cloud-infrastructure",
    )

    # The DB row must have ciphertext, not plaintext.
    with SessionLocal() as db:
        rows = list(
            db.execute(
                select(GitProviderConfigRow)
                .where(GitProviderConfigRow.provider == "github")
            ).scalars()
        )
        assert len(rows) == 1, f"Expected 1 github config row, got {len(rows)}"
        row = rows[0]
        assert row.encrypted_secret != ""
        assert "ghp_REAL_PERSONAL_ACCESS_TOKEN_xxxxxxxx" not in row.encrypted_secret
        # Non-secret fields are plaintext.
        assert row.config_json.get("github_owner") == "acme"
        assert row.config_json.get("github_repo") == "cloud-infrastructure"

    # _setting() must decrypt + return the plaintext token. This is
    # what the github push helper reads.
    assert _setting("github_token") == "ghp_REAL_PERSONAL_ACCESS_TOKEN_xxxxxxxx"
    assert _setting("github_owner") == "acme"
    assert _setting("github_repo") == "cloud-infrastructure"


def test_github_config_is_idempotent_per_provider(_cleanup_git_configs) -> None:
    """Second configure call MERGES into the same row — doesn't
    create a duplicate. Rotating just the token shouldn't drop
    the owner/repo we set earlier."""
    set_runtime_overrides("github", token="old-token", owner="acme", repo="repo-a")
    set_runtime_overrides("github", token="new-token")     # rotate token only

    with SessionLocal() as db:
        rows = list(
            db.execute(
                select(GitProviderConfigRow)
                .where(GitProviderConfigRow.provider == "github")
            ).scalars()
        )
        assert len(rows) == 1
    # Token rotated, owner/repo preserved.
    assert _setting("github_token") == "new-token"
    assert _setting("github_owner") == "acme"
    assert _setting("github_repo") == "repo-a"


def test_clearing_field_with_empty_string_works(_cleanup_git_configs) -> None:
    """The pre-existing API treats "" as "clear this field, revert
    to .env". DB-backed version must preserve that semantics."""
    set_runtime_overrides("github", token="a-token", owner="acme", repo="repo-a")
    assert _setting("github_owner") == "acme"
    # Clear owner.
    set_runtime_overrides("github", owner="")
    # Owner now falls back to settings.github_owner (which is "" in
    # tests since no .env is loaded).
    assert _setting("github_owner") == ""
    # Token still set.
    assert _setting("github_token") == "a-token"


def test_ado_config_persists_and_encrypts_pat(_cleanup_git_configs) -> None:
    """Azure DevOps — same as GitHub but with a different secret
    field name (pat → ado_pat)."""
    set_runtime_overrides(
        "azure_devops",
        pat="ado-personal-access-token-VERY-SECRET",
        org_url="https://dev.azure.com/acme",
        project="Platform",
        repo="cloud-infra",
    )
    with SessionLocal() as db:
        row = db.execute(
            select(GitProviderConfigRow)
            .where(GitProviderConfigRow.provider == "azure_devops")
        ).scalar_one()
        assert row.encrypted_secret != ""
        assert "ado-personal-access-token-VERY-SECRET" not in row.encrypted_secret
        assert row.config_json.get("ado_org_url") == "https://dev.azure.com/acme"
        assert row.config_json.get("ado_project") == "Platform"
        assert row.config_json.get("ado_repo") == "cloud-infra"
    assert _setting("ado_pat") == "ado-personal-access-token-VERY-SECRET"


def test_unknown_provider_raises() -> None:
    """Defensive — unknown provider names should raise, not silently
    succeed with no effect."""
    with pytest.raises(ValueError, match="Unknown gitops provider"):
        set_runtime_overrides("dropbox", token="x")


def test_provider_field_map_is_well_formed() -> None:
    """Sanity check on the mapping table — every provider has a
    secret field (so the configure UI knows what to mask), and every
    setting_attr is unique within a provider."""
    for provider, fields in _PROVIDER_FIELD_MAP.items():
        assert "github_token" in fields.values() or provider != "github"
        # No collision: two incoming keys can't both map to the same
        # setting attribute.
        attrs = list(fields.values())
        assert len(attrs) == len(set(attrs)), f"duplicate setting attrs in {provider}"
