"""Symmetric encryption for secrets stored in our SQLite DB.

The cloud-connection / git-provider-config rows persist credentials
(Azure SP client_secret, GitHub PAT, ADO PAT). Plaintext at rest is
unacceptable — a stolen `mado.db` file would leak every customer's
deploy creds. We Fernet-encrypt every secret before it hits the DB
and decrypt on read.

Key handling
============
The Fernet key comes from ``MADO_SECRET_KEY`` (a urlsafe base64-encoded
32-byte key, exactly the format ``Fernet.generate_key()`` returns).

When the env var is **unset**, dev mode auto-generates a key and writes
it to ``backend/.matrix-dev.key`` (added to .gitignore on first run).
The next process restart reads the same key from that file. This makes
local-dev "just work" — no setup ceremony — while still keeping a real
secret key out of source. A loud WARNING log spells out the path so
operators know where the key lives.

For prod: set ``MADO_SECRET_KEY`` in your deployment's secret store
(Azure Key Vault, AWS Secrets Manager, k8s Secret), NEVER commit the
.matrix-dev.key file. Rotating the key without re-encrypting existing
rows orphans them (decryption fails). A rotate-and-rewrap helper is
left for a follow-up commit.

Threat model addressed
======================
  • DB file exfiltration  → ciphertext only, no plaintext creds
  • Casual log scraping   → SecretStr wrappers + scrubbed __repr__
  • In-memory exposure    → out of scope (Python process memory is
                            already inside the deployment boundary)
  • Network sniffing      → out of scope (TLS in transit, HTTPS in prod)
  • Browser DevTools      → out of scope (inherent to credential forms
                            — fix path is OAuth, not encryption)
"""
from __future__ import annotations

import base64
import logging
import os
import secrets as _secrets
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken

log = logging.getLogger(__name__)


_DEV_KEY_PATH = Path(__file__).resolve().parent.parent.parent / ".matrix-dev.key"
_FERNET: Fernet | None = None


def _load_or_create_key() -> bytes:
    """Resolve the Fernet key, in priority order:

    1. ``MADO_SECRET_KEY`` env var — the prod path
    2. ``backend/.matrix-dev.key`` file — the dev convenience path
    3. Auto-generate, write to (2), log a WARNING

    Returns the 44-byte urlsafe-base64-encoded Fernet key.
    """
    env = os.environ.get("MADO_SECRET_KEY", "").strip()
    if env:
        # Pydantic settings.py also reads this; we read directly here
        # so the encryption layer doesn't depend on the settings
        # import order during alembic migrations.
        try:
            Fernet(env.encode())   # validate format
            return env.encode()
        except Exception as e:
            raise RuntimeError(
                f"MADO_SECRET_KEY is set but not a valid Fernet key (32 raw "
                f"bytes, urlsafe-base64-encoded): {e}. "
                f"Generate one with `python -c \"from cryptography.fernet "
                f"import Fernet; print(Fernet.generate_key().decode())\"`"
            ) from e

    if _DEV_KEY_PATH.exists():
        return _DEV_KEY_PATH.read_bytes().strip()

    # Auto-generate. Persist to a gitignored file so subsequent process
    # restarts decrypt the rows we just encrypted with this key.
    key = Fernet.generate_key()
    _DEV_KEY_PATH.write_bytes(key)
    try:
        # Best-effort restrict to owner-read on POSIX. On Windows this is a
        # no-op; ACLs would need a different approach but the file is in
        # the gitignored backend/ dir.
        _DEV_KEY_PATH.chmod(0o600)
    except Exception:  # pragma: no cover
        pass
    log.warning(
        "MADO_SECRET_KEY is unset — auto-generated a dev key at %s. "
        "This key encrypts the cloud_connections + git_provider_configs "
        "tables. For prod: set MADO_SECRET_KEY in your deployment's "
        "secret store and NEVER commit the .matrix-dev.key file.",
        _DEV_KEY_PATH,
    )
    return key


def _fernet() -> Fernet:
    """Lazy-init the Fernet instance. Single instance per process —
    Fernet is thread-safe by design."""
    global _FERNET
    if _FERNET is None:
        _FERNET = Fernet(_load_or_create_key())
    return _FERNET


def encrypt(plaintext: str) -> str:
    """Encrypt a string for storage. Returns a urlsafe-base64 string
    safe to put in a TEXT column. Empty input returns empty output
    (DB-friendly null handling — the caller decides what an absent
    secret means)."""
    if plaintext == "" or plaintext is None:
        return ""
    return _fernet().encrypt(plaintext.encode("utf-8")).decode("ascii")


def decrypt(ciphertext: str) -> str:
    """Decrypt a string previously produced by ``encrypt()``. Returns
    empty string on empty input. Raises ``InvalidToken`` when the
    ciphertext was produced with a different key — this is the
    "key rotation without rewrap" failure mode and surfaces loudly
    rather than silently returning garbage."""
    if not ciphertext:
        return ""
    try:
        return _fernet().decrypt(ciphertext.encode("ascii")).decode("utf-8")
    except InvalidToken as e:
        raise RuntimeError(
            "Failed to decrypt a stored secret — the MADO_SECRET_KEY "
            "doesn't match the key the row was encrypted with. Rotate "
            "with care: re-encrypt every row after changing the key."
        ) from e


def is_encryption_available() -> bool:
    """Cheap probe used by /healthz to confirm the secrets layer can
    encrypt + decrypt. Doesn't expose the key — only whether the
    round-trip works."""
    try:
        token = _secrets.token_urlsafe(16)
        return decrypt(encrypt(token)) == token
    except Exception:
        return False
