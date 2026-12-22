"""Quick CLI to inspect what's actually stored in `mado.db`.

Two modes:
  • default — prints connection rows with the encrypted_secret as a
    short fingerprint (length + first 30 chars). Safe to share.
  • --decrypt — also prints the plaintext auth payload. Use only on
    your own dev machine; never paste this output anywhere.

Usage:
    cd backend
    python -m scripts.show_connections                   # safe
    python -m scripts.show_connections --decrypt         # full secret
    python -m scripts.show_connections --git             # show git_provider_configs too
"""
from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from pathlib import Path

DB_PATH = Path(__file__).resolve().parents[1] / "mado.db"


def show_cloud(conn: sqlite3.Connection, *, decrypt: bool) -> None:
    print(f"\n── cloud_connections ({DB_PATH}) " + "─" * 30)
    rows = list(conn.execute(
        "SELECT id, label, cloud, status, encrypted_secret, "
        "       scope_summary, last_tested_at, detail "
        "FROM cloud_connections ORDER BY created_at"
    ))
    if not rows:
        print("  (no rows)")
        return
    for r in rows:
        d = dict(r)
        secret = d.pop("encrypted_secret") or ""
        print(f"\n  {d['label']!r}  ({d['cloud']})  status={d['status']}")
        print(f"    id           {d['id']}")
        print(f"    scope        {d['scope_summary'] or '-'}")
        print(f"    last_tested  {d['last_tested_at'] or 'never'}")
        print(f"    detail       {(d['detail'] or '-')[:160]}")
        print(f"    enc_len      {len(secret)} chars")
        print(f"    enc_head     {secret[:30]}…")
        if decrypt and secret:
            try:
                from matrix_mado.core.secrets import decrypt as fernet_decrypt
                plain = fernet_decrypt(secret)
                payload = json.loads(plain)
                # Mask the actual secret in the print so a screenshot
                # doesn't leak it — show first/last 4 chars only.
                for k, v in payload.items():
                    if k in ("client_secret", "secret_access_key", "password"):
                        masked = f"{v[:4]}...{v[-4:]}" if len(v) > 8 else "***"
                        print(f"    {k:13s}{masked}    (length={len(v)})")
                    else:
                        print(f"    {k:13s}{v}")
            except Exception as e:
                print(f"    DECRYPT FAILED: {e}")


def show_git(conn: sqlite3.Connection, *, decrypt: bool) -> None:
    print(f"\n── git_provider_configs ({DB_PATH}) " + "─" * 25)
    rows = list(conn.execute(
        "SELECT provider, encrypted_secret, config_json "
        "FROM git_provider_configs ORDER BY created_at"
    ))
    if not rows:
        print("  (no rows)")
        return
    for r in rows:
        d = dict(r)
        secret = d.pop("encrypted_secret") or ""
        cfg = json.loads(d.get("config_json") or "{}")
        print(f"\n  provider={d['provider']}")
        for k, v in cfg.items():
            print(f"    {k:18s}{v}")
        print(f"    enc_len           {len(secret)} chars")
        print(f"    enc_head          {secret[:30]}…")
        if decrypt and secret:
            try:
                from matrix_mado.core.secrets import decrypt as fernet_decrypt
                plain = fernet_decrypt(secret)
                masked = f"{plain[:4]}...{plain[-4:]}" if len(plain) > 8 else "***"
                print(f"    SECRET            {masked}  (length={len(plain)})")
            except Exception as e:
                print(f"    DECRYPT FAILED: {e}")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--decrypt", action="store_true",
                    help="Also show the decrypted secret (masked, first/last 4 chars only).")
    ap.add_argument("--git", action="store_true", help="Also show git_provider_configs.")
    args = ap.parse_args()

    if not DB_PATH.exists():
        print(f"ERROR: {DB_PATH} not found. Did the backend create it yet?")
        return 1

    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    try:
        show_cloud(conn, decrypt=args.decrypt)
        if args.git:
            show_git(conn, decrypt=args.decrypt)
    finally:
        conn.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
