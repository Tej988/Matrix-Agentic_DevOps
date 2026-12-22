"""Pull each cloud connection from `mado.db`, decrypt the stored
secret, and run the live Azure probe against it. This is the
"prove the stored credentials actually work" sanity-check that
bypasses every other layer (UI, mock mode, etc.) and just calls
the cloud SDK directly with the bytes we have at rest.

Usage:
    cd backend
    python scripts/test_connections.py             # all azure connections
    python scripts/test_connections.py --label X   # one specific row
"""
from __future__ import annotations

import argparse
import json
import sqlite3
import sys
import traceback
from pathlib import Path

# Make `matrix_mado.*` importable even when this script runs directly
# (without `pip install -e .`). The backend dir is the parent of
# scripts/ — add it to sys.path BEFORE we touch any matrix_mado.*.
_BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

DB_PATH = _BACKEND_DIR / "mado.db"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--label", help="Only test the connection with this label.")
    args = ap.parse_args()

    if not DB_PATH.exists():
        print(f"ERROR: {DB_PATH} not found.")
        return 1

    # Lazy imports so this script can give a clear error if the
    # azure SDK or our secrets module isn't installed yet.
    try:
        from matrix_mado.core.secrets import decrypt as fernet_decrypt
    except Exception as e:
        print(f"ERROR: cannot import matrix_mado.core.secrets — {e}")
        print("Are you in the backend venv? `source .venv/bin/activate`")
        return 1

    try:
        from azure.identity import ClientSecretCredential
        from azure.mgmt.subscription import SubscriptionClient
    except ImportError:
        print("ERROR: azure-identity / azure-mgmt-subscription not installed.")
        print("Run: pip install -r requirements.txt")
        return 1

    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    rows = list(conn.execute(
        "SELECT label, cloud, status, encrypted_secret, scope_summary "
        "FROM cloud_connections WHERE cloud='azure' ORDER BY created_at"
    ))
    conn.close()
    if args.label:
        rows = [r for r in rows if r["label"] == args.label]

    if not rows:
        print("No azure connections to test.")
        return 1

    print(f"Testing {len(rows)} connection(s) against real Azure...\n")
    any_failed = False

    for r in rows:
        label = r["label"]
        prev_status = r["status"]
        print(f"── {label!r}  (was: {prev_status}) " + "─" * (60 - len(label)))

        # Decrypt
        try:
            payload = json.loads(fernet_decrypt(r["encrypted_secret"]))
        except Exception as e:
            print(f"   ✗ DECRYPT FAILED: {e}")
            print("     The .matrix-dev.key may have changed since this row was written.")
            any_failed = True
            continue

        # Sanity print of the bytes (masked)
        tid = payload.get("tenant_id", "")
        cid = payload.get("client_id", "")
        secret = payload.get("client_secret", "")
        sub = payload.get("subscription_id", "")
        secret_repr = f"{secret[:4]}...{secret[-4:]}" if len(secret) > 8 else "***"
        looks_like_id = (len(secret) == 36 and secret.count("-") == 4)
        print(f"   tenant_id        {tid}")
        print(f"   client_id        {cid}")
        print(f"   client_secret    {secret_repr}  (length={len(secret)})"
              + ("  ⚠ LOOKS LIKE A GUID — likely the secret *ID*, not the *value*"
                 if looks_like_id else ""))
        print(f"   subscription_id  {sub}")

        # Real Azure call
        try:
            cred = ClientSecretCredential(
                tenant_id=tid, client_id=cid, client_secret=secret,
            )
            client = SubscriptionClient(cred)
            sub_obj = client.subscriptions.get(sub)
            name = getattr(sub_obj, "display_name", sub) or sub
            state = getattr(sub_obj, "state", "Unknown")
            print(f"   ✓ AZURE OK · subscription '{name}' · state {state}")
        except Exception as e:
            any_failed = True
            print(f"   ✗ AZURE REJECTED")
            # AADSTS errors carry the diagnostic in the message body.
            msg = str(e)
            # Try to extract just the AADSTS line for readability.
            for line in msg.split("\n"):
                if "AADSTS" in line or "error_description" in line:
                    print(f"     {line.strip()[:200]}")
                    break
            else:
                print(f"     {msg[:300]}")
            if "--verbose" in sys.argv:
                traceback.print_exc()
        print()

    return 0 if not any_failed else 2


if __name__ == "__main__":
    sys.exit(main())
