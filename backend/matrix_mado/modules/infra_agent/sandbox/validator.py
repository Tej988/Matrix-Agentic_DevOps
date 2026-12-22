"""Real `terraform validate` on rendered IaC files.

The stub Floci runner in ``floci.py`` synthesises "passes" based on
resource count alone — it never parses the HCL. That meant the
Approval Inbox could show "Sandbox T2 passed" for a bundle that would
fail at the first `terraform plan` (missing required args, wrong
attribute names, undefined references, etc.).

This module shells out to the real terraform CLI when it's on PATH.
Catches:
  • HCL syntax errors                  (unclosed braces, bad quotes)
  • Missing required arguments         (`mssql_database` without
                                        `server_id`)
  • Unsupported attribute              (`location` on a resource that
                                        doesn't accept it)
  • Undefined references               (`module.foo.bar` when `bar`
                                        isn't an output of `foo`)
  • Invalid resource types             (typos in `azurerm_*` names)

It does NOT catch:
  • Cloud-side rules (name length, global uniqueness) — those need
    a real `plan` against the provider. Captured at apply time
    by the executor.
  • Drift — separate precheck.

Two-step flow:
  1. `terraform init -backend=false` — downloads providers without
     touching state. ~10–25s depending on network + cache.
  2. `terraform validate -no-color` — fast (<1s once init's done).

When the terraform binary isn't on PATH, we return ``status=skipped``
rather than blocking the approval. The downstream executor's
preflight still surfaces missing-binary errors clearly.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
import time
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from ..schemas import SandboxResult


# Cap how long we'll wait for init + validate. init dominates; once
# providers are cached locally subsequent runs are ~5s total.
_INIT_TIMEOUT_S = 90
_VALIDATE_TIMEOUT_S = 30


def validate_iac_files(files: list[dict]) -> "SandboxResult":
    """Run real `terraform validate` on the rendered TF files.

    `files` is the same list shape the UI sends — each entry has
    ``path`` + ``content``. Returns a SandboxResult with status one of:
      • ``passed``   — init + validate both returned 0
      • ``failed``   — either step returned non-zero; output carries
                       the captured stdout/stderr
      • ``skipped``  — terraform binary not on PATH (we don't gate
                       approvals on local tool availability)
    """
    from ..schemas import SandboxResult

    if not files:
        return SandboxResult(
            tier=1, status="skipped", duration_ms=0,
            plan_output="No IaC files to validate.",
        )

    tf = shutil.which("terraform")
    if not tf:
        return SandboxResult(
            tier=1, status="skipped", duration_ms=0,
            plan_output="terraform CLI not on PATH — sandbox validate skipped.",
        )

    start = time.monotonic()
    workdir = Path(tempfile.mkdtemp(prefix="matrix-validate-"))
    try:
        # Write files to disk. Mkdir parents so module subdirs (modules/
        # network-spoke/main.tf etc.) land correctly.
        for f in files:
            path_str = str(f.get("path", "")).strip()
            if not path_str:
                continue
            target = workdir / path_str
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(str(f.get("content", "")), encoding="utf-8")

        # Strip any backend block — `init -backend=false` does this
        # for us at the init layer, but we ALSO drop the backend.tf
        # file because some renderers include a placeholder block
        # that confuses init even with -backend=false.
        backend_tf = workdir / "backend.tf"
        if backend_tf.exists():
            backend_tf.unlink()

        env = os.environ.copy()
        env["TF_INPUT"] = "0"
        env["TF_IN_AUTOMATION"] = "1"
        # Share the plugin cache with the executor so init's faster
        # after the first run on this host. Same cache path the
        # executor uses (~/.terraform.d/plugin-cache).
        env.setdefault("TF_PLUGIN_CACHE_DIR", str(Path.home() / ".terraform.d" / "plugin-cache"))
        Path(env["TF_PLUGIN_CACHE_DIR"]).mkdir(parents=True, exist_ok=True)

        init = subprocess.run(
            [tf, "init", "-backend=false", "-input=false", "-no-color"],
            cwd=str(workdir), env=env, capture_output=True, text=True,
            timeout=_INIT_TIMEOUT_S,
        )
        if init.returncode != 0:
            return SandboxResult(
                tier=1, status="failed",
                plan_output=(
                    "terraform init failed:\n"
                    + (init.stdout or "")
                    + "\n"
                    + (init.stderr or "")
                ).strip(),
                duration_ms=int((time.monotonic() - start) * 1000),
            )

        validate = subprocess.run(
            [tf, "validate", "-no-color"],
            cwd=str(workdir), env=env, capture_output=True, text=True,
            timeout=_VALIDATE_TIMEOUT_S,
        )
        duration_ms = int((time.monotonic() - start) * 1000)
        if validate.returncode != 0:
            return SandboxResult(
                tier=1, status="failed",
                plan_output=(
                    "terraform validate failed:\n"
                    + (validate.stdout or "")
                    + "\n"
                    + (validate.stderr or "")
                ).strip(),
                duration_ms=duration_ms,
            )

        return SandboxResult(
            tier=1, status="passed",
            plan_output=(validate.stdout or "Success! The configuration is valid.").strip(),
            duration_ms=duration_ms,
        )
    except subprocess.TimeoutExpired as e:
        return SandboxResult(
            tier=1, status="failed",
            plan_output=f"terraform validate timed out after {e.timeout}s — check provider download / network.",
            duration_ms=int((time.monotonic() - start) * 1000),
        )
    except Exception as e:  # pragma: no cover — defensive
        return SandboxResult(
            tier=1, status="failed",
            plan_output=f"validator crashed: {type(e).__name__}: {e}",
            duration_ms=int((time.monotonic() - start) * 1000),
        )
    finally:
        try:
            shutil.rmtree(workdir, ignore_errors=True)
        except Exception:
            pass
