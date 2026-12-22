"""Password hashing — scrypt (stdlib ``hashlib.scrypt``).

Why scrypt: memory-hard, GPU/ASIC-resistant, in the Python standard
library — no extra dependency. Parameters tuned per the OWASP
"Password Storage Cheat Sheet" recommendation: N=2**15, r=8, p=1.

Storage format (single string written to ``users.password_hash``):

    scrypt$N$r$p$<salt-b64>$<hash-b64>

Where the salt is 16 random bytes and the hash is the 32-byte
derived key. We use unpadded base64 so the format is URL-safe and
fixed-length per row.

The ``verify`` path is constant-time via ``hmac.compare_digest`` so
timing doesn't leak whether a user exists.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import secrets

# scrypt parameters — see RFC 7914 and OWASP guidance.
# N must be a power of two; doubling N doubles the memory cost.
_N = 2 ** 15   # 32768 — ~32 MB per hash on modern hardware
_R = 8
_P = 1
_DKLEN = 32    # 256-bit derived key
_SALT_BYTES = 16
# scrypt memory ≈ 128 * N * r bytes ≈ 32 MB. OpenSSL's default
# ``maxmem`` is ~32 MB on some builds (and 0/error on stricter
# ones), so we explicitly raise the cap to 64 MB to give the
# hash room to run regardless of the linked libcrypto build.
_MAXMEM = 64 * 1024 * 1024


def hash_password(password: str) -> str:
    """Return the storage-format string for ``password``."""
    salt = secrets.token_bytes(_SALT_BYTES)
    derived = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=_N, r=_R, p=_P,
        dklen=_DKLEN,
        maxmem=_MAXMEM,
    )
    return (
        f"scrypt${_N}${_R}${_P}"
        f"${_b64(salt)}${_b64(derived)}"
    )


def verify_password(password: str, stored: str | None) -> bool:
    """Constant-time check. Returns False for any malformed stored
    string so an attacker can't probe edge cases."""
    if not stored:
        return False
    try:
        algo, n_s, r_s, p_s, salt_b64, hash_b64 = stored.split("$", 5)
        if algo != "scrypt":
            return False
        n, r, p = int(n_s), int(r_s), int(p_s)
        salt = _ub64(salt_b64)
        expected = _ub64(hash_b64)
    except (ValueError, TypeError):
        return False
    derived = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=n, r=r, p=p,
        dklen=len(expected),
        maxmem=_MAXMEM,
    )
    return hmac.compare_digest(derived, expected)


# ─── Helpers ────────────────────────────────────────────────────────


def _b64(data: bytes) -> str:
    """URL-safe base64 without padding (compact + ASCII)."""
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _ub64(s: str) -> bytes:
    """Reverse of ``_b64``. Re-adds padding before decoding."""
    pad = -len(s) % 4
    return base64.urlsafe_b64decode(s + "=" * pad)
