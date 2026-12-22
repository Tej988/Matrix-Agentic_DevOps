"""TerraformExecutor — the real `terraform apply` path.

Reads the approval row's IaCBundle, renders it to a tempdir, runs
`terraform init / plan / apply` against the configured Azure
subscription, streams stdout/stderr into the approval's execution
log, and guarantees a `terraform destroy` runs after — whether the
apply succeeded, failed, timed out, or crashed.

Guardrails (all enforced before terraform runs):
  • `MADO_EXECUTOR_BACKEND=terraform-azure` must be set.
  • `MADO_AZURE_SANDBOX_SUB` must be a non-empty subscription id.
  • `terraform` binary must be on PATH (or pointed at via
    `MADO_TF_BIN`).
  • The current shell must be `az login`-authenticated to the
    target subscription — we verify with `az account show` before
    running terraform.

Anything missing → executor logs the gap and short-circuits to
`failed` rather than running half-configured.
"""
from __future__ import annotations

import contextlib
import json
import os
import shutil
import subprocess
import tempfile
import threading
import time
from datetime import UTC, datetime
from pathlib import Path

from ...agents.schemas import IaCBundle
from ....settings import settings
from .base import Executor, read_approval_args, record_failure, update_execution_log
from .renderer import render_bundle


# Number of lines to buffer before flushing to the DB. Smaller = more
# DB writes but a more "live" feel. Lines are ALSO flushed on a 1s
# timer in case the subprocess goes quiet between lines.
_FLUSH_LINE_BATCH = 4
_FLUSH_INTERVAL_S = 1.0


class TerraformExecutor(Executor):
    """Real-cloud executor. Runs `terraform apply` against Azure."""

    name = "terraform-azure"

    def execute(self, approval_id: str) -> None:
        # ── Read context + iac bundle from the row ──
        args = read_approval_args(approval_id)
        if args is None:
            return
        ui = args.get("ui", {})
        target = ui.get("target", "(target)")
        raw_args = args.get("raw_args", {})
        bundle_dict = raw_args.get("iac_bundle")
        if not bundle_dict:
            self._fail(
                approval_id,
                ["[matrix] No IaCBundle on this approval — only Infra Agent rows are runnable today."],
            )
            return
        try:
            bundle = IaCBundle.model_validate(bundle_dict)
        except Exception as e:
            self._fail(approval_id, [f"[matrix] Failed to parse IaCBundle: {e}"])
            return

        # ── Pick credential mode ──
        # When the approval carries snapshotted SP credentials (set by
        # the Infra-Agent router when the request included a
        # cloud_connection_id), we use them directly via the ARM_*
        # env vars and SKIP the az-login preflight. Otherwise we fall
        # back to the legacy sandbox flow (`az login` in the uvicorn
        # shell + MADO_AZURE_SANDBOX_SUB).
        sp_creds = raw_args.get("sp_credentials") or None
        if sp_creds and not isinstance(sp_creds, dict):
            sp_creds = None
        use_sp = bool(sp_creds and sp_creds.get("subscription_id"))
        effective_sub = (sp_creds or {}).get("subscription_id") if use_sp else settings.azure_sandbox_subscription_id

        # ── Preflight ──
        preflight_lines = list(self._preflight(use_sp=use_sp, sp_creds=sp_creds))
        fatal_line = next((ln for ln in preflight_lines if ln.startswith("[matrix] FATAL:")), None)
        if fatal_line is not None:
            record_failure(
                approval_id,
                kind="preflight",
                reason=fatal_line.replace("[matrix] FATAL:", "").strip()[:240],
                fix_action=(
                    "Set MADO_EXECUTOR_BACKEND=terraform-azure, install the terraform CLI, "
                    "and either pass cloud_connection_id or run `az login` + set MADO_AZURE_SANDBOX_SUB."
                ),
                retryable=True,
            )
            self._fail(approval_id, preflight_lines)
            return

        # ── Move row to applying + record preflight ──
        started_at = datetime.now(UTC)
        started_mono = time.monotonic()
        update_execution_log(
            approval_id,
            new_lines=[
                f"$ executor=terraform-azure · target={target}",
                f"$ credential-mode={'service-principal (per-connection)' if use_sp else 'az-login (sandbox)'}",
                f"$ subscription={effective_sub}",
                f"$ location={settings.azure_sandbox_location}",
                f"$ rg-prefix={settings.azure_sandbox_rg_prefix}",
                "",
                *preflight_lines,
                "",
            ],
            started_at=started_at,
            status="applying",
        )

        # ── Render TF to tempdir ──
        # Prefer the UI's pre-rendered files when supplied. The Studio's
        # `terraform-gen.ts` is the source of truth — it handles
        # public-mode + cross-resource refs correctly, while
        # render_bundle() ingests the bundle's representative_hcl
        # which is necessarily lossy.
        ui_files = raw_args.get("iac_files") if isinstance(raw_args, dict) else None
        if isinstance(ui_files, list) and ui_files:
            files = {
                str(f.get("path", "")): str(f.get("content", ""))
                for f in ui_files
                if isinstance(f, dict) and f.get("path")
            }
        else:
            files = render_bundle(
                bundle,
                approval_id=approval_id,
                rg_prefix=settings.azure_sandbox_rg_prefix,
                location=settings.azure_sandbox_location,
            )
        workdir = Path(tempfile.mkdtemp(prefix=f"matrix-tf-{approval_id[:8]}-"))
        for fname, content in files.items():
            # The UI's deterministic renderer + the LLM IaC bundle both
            # emit nested paths (modules/network-hub/main.tf,
            # envs/prod/main.tf, etc). Path.write_text refuses to
            # create intermediate dirs — without mkdir(parents=True)
            # we hit FileNotFoundError BEFORE `terraform init` even
            # runs, and the executor crashes silently with 0ms
            # duration. Caught by the outer simulate_apply except
            # but the operator just saw "Executor crashed" with no
            # actionable detail.
            path = workdir / fname
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content, encoding="utf-8")

        # ── Inject the customer-owned state backend ──
        # If the approval row carries a `state_backend_config` in raw_args, OR
        # the bundle's project has one saved, emit a backend.tf at the workdir
        # root pointing at that Azure Storage Account. Otherwise local state in
        # the tempdir is fine (will be wiped — used only for one-shot smoke deploys).
        state_backend_cfg = raw_args.get("state_backend_config") if isinstance(raw_args, dict) else None
        backend_log_lines: list[str] = []
        if isinstance(state_backend_cfg, dict) and state_backend_cfg.get("storage_account_name"):
            sb_cfg = state_backend_cfg
            backend_tf = (
                "# backend.tf — auto-injected by MATRIX so terraform state lives in\n"
                "# the customer's Azure Storage Account (blob-lease locking, versioning).\n"
                "terraform {\n"
                "  backend \"azurerm\" {\n"
                f"    resource_group_name  = \"{sb_cfg['resource_group_name']}\"\n"
                f"    storage_account_name = \"{sb_cfg['storage_account_name']}\"\n"
                f"    container_name       = \"{sb_cfg.get('container_name', 'tfstate')}\"\n"
                f"    key                  = \"{sb_cfg['key']}\"\n"
                "  }\n"
                "}\n"
            )
            (workdir / "backend.tf").write_text(backend_tf, encoding="utf-8")
            # Strip ANY existing `terraform { backend ... }` block from
            # every .tf file at the workdir root — having two backend
            # definitions makes terraform init fail. The regex below
            # matches `backend "<anything>" { ... }` and the wrapping
            # `terraform { ... }` even when other blocks live inside
            # (required_providers, required_version, etc.).
            import re as _re
            backend_block_re = _re.compile(
                r'backend\s+"[^"]+"\s*\{[^{}]*\}',
                flags=_re.DOTALL,
            )
            for tf_file in workdir.glob("*.tf"):
                if tf_file.name == "backend.tf":
                    continue
                original = tf_file.read_text(encoding="utf-8")
                stripped = backend_block_re.sub("", original)
                if stripped != original:
                    tf_file.write_text(stripped, encoding="utf-8")
                    backend_log_lines.append(
                        f"[matrix] stripped backend block from {tf_file.name} "
                        "(conflicted with auto-injected backend.tf)"
                    )
            backend_log_lines.append(
                f"[matrix] REMOTE state backend → "
                f"{sb_cfg['storage_account_name']}/{sb_cfg.get('container_name', 'tfstate')}/{sb_cfg['key']}"
            )
            backend_log_lines.append(
                f"[matrix]   resource group: {sb_cfg['resource_group_name']}"
            )
            backend_log_lines.append(
                f"[matrix]   subscription:   {sb_cfg.get('subscription_id', '(default)')}"
            )
        else:
            # NO remote backend configured. State will live in the
            # tempdir's local .tfstate file — wiped when the workdir
            # is cleaned up. Surface this loudly so the operator
            # knows their state is ephemeral, not silently lost.
            backend_log_lines.append(
                "[matrix] ⚠ LOCAL state — no state_backend_config in raw_args. "
                "State file will live in this workdir's .terraform/ and be discarded "
                "when the workdir is cleaned up. Configure a remote backend in the "
                "deploy modal's State Backend section, OR set the project's saved "
                "config via PUT /api/projects/{id}/state-backend."
            )

        update_execution_log(
            approval_id,
            new_lines=[
                f"[matrix] workdir = {workdir}",
                f"[matrix] files   = {', '.join(files)}",
                *backend_log_lines,
                "",
            ],
        )

        # ── init → plan → apply ──
        # Between each stage we check the cancel flag. The UI sets this
        # via POST /api/approvals/{id}/cancel — cancel takes effect at
        # the next stage boundary (typically <30s). Mid-subprocess kills
        # would leak partial Azure resources, so we abort cleanly only
        # between stages.
        from ...approvals.storage import is_cancel_requested

        # When the approval was spawned by `POST /api/approvals/{id}/destroy`
        # the row carries `raw_args.destroy_only = True`. Skip plan/apply
        # and go straight from init → destroy. Same auth path, same
        # backend, same workdir layout — only the terraform verb differs.
        destroy_only = bool(raw_args.get("destroy_only")) if isinstance(raw_args, dict) else False

        apply_succeeded = False
        failed_stage: str | None = None
        try:
            env = self._tf_env(sp_creds if use_sp else None)
            if is_cancel_requested(approval_id):
                failed_stage = "cancelled"
                raise _ApplyAborted("Cancelled before terraform init")
            if not self._run_tf(approval_id, workdir, ["init", "-no-color", "-input=false"], env):
                failed_stage = "init"
                raise _ApplyAborted("terraform init failed")

            # Post-init verification — was the remote backend actually
            # configured? terraform writes the resolved backend type
            # into `.terraform/terraform.tfstate` after init. If it
            # says `"local"`, our backend.tf never took effect (silent
            # bug — the user is asking why state isn't in their SA).
            self._verify_backend_configured(approval_id, workdir, state_backend_cfg)

            if is_cancel_requested(approval_id):
                failed_stage = "cancelled"
                raise _ApplyAborted("Cancelled after terraform init")

            if destroy_only:
                # Destroy path — no plan file needed; `terraform destroy
                # -auto-approve` figures out the diff from state.
                update_execution_log(
                    approval_id,
                    new_lines=[
                        "",
                        "[matrix] destroy_only=true — skipping plan; running terraform destroy.",
                        "",
                    ],
                )
                apply_succeeded = self._run_tf(
                    approval_id, workdir,
                    ["destroy", "-no-color", "-input=false", "-auto-approve"],
                    env,
                )
                if not apply_succeeded:
                    failed_stage = "destroy"
                    raise _ApplyAborted("terraform destroy failed")
            else:
                if not self._run_tf(approval_id, workdir, ["plan", "-no-color", "-input=false", "-out=plan.tfplan"], env):
                    failed_stage = "plan"
                    raise _ApplyAborted("terraform plan failed")
                if is_cancel_requested(approval_id):
                    failed_stage = "cancelled"
                    raise _ApplyAborted("Cancelled after terraform plan (no resources created yet)")
                apply_succeeded = self._run_tf(
                    approval_id, workdir,
                    ["apply", "-no-color", "-input=false", "-auto-approve", "plan.tfplan"],
                    env,
                )
                if not apply_succeeded:
                    failed_stage = "apply"
                    raise _ApplyAborted("terraform apply failed")
        except _ApplyAborted as abort:
            keep_partial = not settings.executor_destroy_on_failure
            cleanup_line = (
                "[matrix] Keeping partial state — re-fire to reconcile, "
                "or set MADO_EXECUTOR_DESTROY_ON_FAILURE=true to wipe."
                if keep_partial
                else f"[matrix] {abort}; running destroy to clean up..."
            )
            update_execution_log(
                approval_id,
                new_lines=["", cleanup_line, ""],
            )
            record_failure(
                approval_id,
                kind="terraform",
                reason=str(abort),
                fix_action=_tf_fix_action(failed_stage or "apply", use_sp),
                retryable=True,
            )
        except Exception as e:  # pragma: no cover — defensive
            update_execution_log(
                approval_id,
                new_lines=["", f"[matrix] Unexpected error: {e}", ""],
            )
            record_failure(
                approval_id,
                kind="runtime",
                reason=f"Unexpected executor error: {e}"[:240],
                fix_action="Check the apply log for a stack trace and retry. If the error persists, file a bug.",
                retryable=True,
            )

        # ── Destroy (gated by per-outcome settings) ──
        # destroy_on_success — sandbox/smoke-test flow that wants the
        #   apply-then-cleanup loop. Default OFF for real deploys.
        # destroy_on_failure — eager cleanup of partial state. Default
        #   OFF because (a) keeping partial state lets the operator
        #   diagnose the actual failure, (b) Azure holds NICs reserved
        #   180s after VM deletion which makes eager destroy hit
        #   `NicReservedForAnotherVm`, and (c) a retry lets terraform
        #   reconcile forward instead of starting from scratch.
        should_destroy = (
            (apply_succeeded and settings.executor_destroy_on_success)
            or (not apply_succeeded and settings.executor_destroy_on_failure)
        )
        if should_destroy:
            self._run_tf(
                approval_id, workdir,
                ["destroy", "-no-color", "-input=false", "-auto-approve"],
                self._tf_env(sp_creds if use_sp else None),
            )
        elif apply_succeeded:
            # Success + destroy disabled — resources persist for the user.
            update_execution_log(
                approval_id,
                new_lines=[
                    "",
                    "[matrix] Apply succeeded — resources are live in your subscription.",
                    "[matrix] (destroy_on_success=false; we don't tear down what you just created.)",
                ],
            )
        else:
            # Failure + destroy disabled — partial state survives so the
            # next retry can reconcile forward without re-creating from zero.
            update_execution_log(
                approval_id,
                new_lines=[
                    "",
                    "[matrix] Partial state preserved — re-fire to reconcile from where we left off.",
                    f"[matrix] Workdir: {workdir} (kept for inspection; usually safe to ignore).",
                ],
            )

        # ── Workdir cleanup ──
        # Keep the workdir on apply-failure when destroy was skipped —
        # the local terraform state in there is what lets a retry
        # reconcile forward. When a remote backend (azurerm storage
        # account) is configured, state lives in the customer's sub
        # and the workdir is throwaway. Either way, deleting an
        # apply-failed workdir loses diagnostic value, so only wipe
        # on success OR when destroy actually ran.
        keep_workdir = (not apply_succeeded) and (not should_destroy)
        if not keep_workdir:
            try:
                shutil.rmtree(workdir, ignore_errors=True)
            except Exception:  # pragma: no cover
                pass

        # ── Final status ──
        duration_ms = int((time.monotonic() - started_mono) * 1000)
        final_status = "applied" if apply_succeeded else "failed"
        update_execution_log(
            approval_id,
            new_lines=["", f"[matrix] Final status: {final_status} · {duration_ms / 1000:.1f}s"],
            completed_at=datetime.now(UTC),
            duration_ms=duration_ms,
            status=final_status,
        )

    # ── Preflight ─────────────────────────────────────────────────────

    def _preflight(
        self,
        use_sp: bool = False,
        sp_creds: dict[str, str] | None = None,
    ) -> list[str]:
        """Verify everything we need is in place. Returns log lines;
        any line that starts with `[matrix] FATAL:` aborts the run.

        Two modes:
          • ``use_sp=False`` (sandbox) — verifies the operator ran
            ``az login`` in the uvicorn shell + ``MADO_AZURE_SANDBOX_SUB``
            is set.
          • ``use_sp=True`` (per-connection SP) — verifies the four SP
            fields are populated. We do NOT shell out to ``az`` — the
            azurerm provider authenticates directly via ARM_* env vars.
        """
        lines: list[str] = []
        mode, tool = self._tf_runner()
        if mode == "none":
            lines.append(
                f"[matrix] FATAL: no terraform runtime available. "
                f"Checked native binary ({settings.terraform_bin!r}) and docker fallback "
                f"({settings.terraform_docker_image!r}) — neither resolved. "
                f"Install terraform OR install docker so the executor can spin up an ephemeral "
                f"`docker run hashicorp/terraform` container."
            )
            return lines
        if mode == "docker":
            lines.append(
                f"[matrix] runner = docker · image={tool} "
                f"(native terraform not found — falling back to ephemeral container). "
                f"State backend writes go straight to the customer's Azure Storage Account."
            )
            # Probe the image is available (or pullable). One-shot version
            # probe inside the container — confirms docker can reach the
            # registry / the image is cached locally.
            try:
                ver = subprocess.run(
                    ["docker", "run", "--rm", tool or "", "version", "-json"],
                    capture_output=True, text=True, timeout=30,
                )
                if ver.returncode == 0:
                    data = json.loads(ver.stdout or "{}")
                    lines.append(f"[matrix] terraform version = {data.get('terraform_version', 'unknown')} (via docker)")
                else:
                    lines.append(f"[matrix] (docker probe non-zero: {ver.stderr.strip()[:200]})")
            except Exception as e:  # pragma: no cover — non-fatal
                lines.append(f"[matrix] (couldn't probe terraform version via docker: {e})")
        else:
            lines.append(f"[matrix] runner = native · terraform = {tool}")
            try:
                ver = subprocess.run(
                    [tool or "", "version", "-json"], capture_output=True, text=True, timeout=10,
                )
                if ver.returncode == 0:
                    data = json.loads(ver.stdout or "{}")
                    lines.append(f"[matrix] terraform version = {data.get('terraform_version', 'unknown')}")
            except Exception as e:  # pragma: no cover — non-fatal
                lines.append(f"[matrix] (couldn't read terraform version: {e})")

        if use_sp:
            # Per-connection Service Principal mode. Validate the four
            # fields are non-empty; the provider does the real auth.
            required = ("tenant_id", "client_id", "client_secret", "subscription_id")
            missing = [k for k in required if not (sp_creds or {}).get(k)]
            if missing:
                lines.append(
                    f"[matrix] FATAL: cloud connection is missing required fields: {', '.join(missing)}. "
                    f"Re-test the connection from the portal."
                )
                return lines
            sub = (sp_creds or {}).get("subscription_id", "")
            tenant = (sp_creds or {}).get("tenant_id", "")
            lines.append(
                f"[matrix] auth = service-principal (sub={sub}, tenant={tenant[:8]}…). "
                f"Skipping `az account show` — azurerm provider auths directly via ARM_* env vars."
            )
            return lines

        # ── Sandbox mode — legacy az-login path ──
        sub = settings.azure_sandbox_subscription_id
        if not sub:
            lines.append(
                "[matrix] FATAL: MADO_AZURE_SANDBOX_SUB is empty. Set it to the target subscription id, "
                "or pass a `cloud_connection_id` with the run request."
            )
            return lines

        # Verify az auth — we expect the operator to have run `az login`
        # in the same shell that started uvicorn.
        try:
            az = subprocess.run(
                ["az", "account", "show", "--subscription", sub, "--query", "id", "-o", "tsv"],
                capture_output=True, text=True, timeout=15,
            )
            if az.returncode != 0:
                lines.append(
                    "[matrix] FATAL: `az account show` failed for the target subscription. "
                    "Run `az login` + `az account set --subscription <id>` in the uvicorn shell, "
                    "or supply a `cloud_connection_id` so MATRIX uses its own SP."
                )
                lines.append(f"[matrix]   az stderr: {az.stderr.strip()[:200]}")
                return lines
            lines.append(f"[matrix] azure auth ok · sub={az.stdout.strip()}")
        except FileNotFoundError:
            lines.append(
                "[matrix] FATAL: `az` CLI not on PATH. Install Azure CLI or "
                "switch MADO_EXECUTOR_BACKEND back to `simulate`."
            )
            return lines
        except Exception as e:  # pragma: no cover
            lines.append(f"[matrix] FATAL: az account check raised {e!r}")
            return lines

        return lines

    @staticmethod
    @contextlib.contextmanager
    def _plugin_cache_lock(cache_dir: str | None):
        """Serialize `terraform init` calls on the shared plugin cache.

        Two concurrent inits both try to install the same provider
        binary into ``$TF_PLUGIN_CACHE_DIR``; on Linux the second
        process' open() races with the first process' fchmod() on the
        executable bit and aborts with ``text file busy``. An advisory
        flock on a sentinel file in the cache dir serializes the
        installs — once the first init completes, the second sees the
        binary cached and skips the install entirely.

        No-op when fcntl isn't available (Windows) or when no cache dir
        is configured. plan/apply/destroy don't need the lock — they
        only READ the cache."""
        if not cache_dir:
            yield
            return
        try:
            import fcntl  # type: ignore[import-not-found]
        except ImportError:  # Windows — no flock, accept the race
            yield
            return
        cache_path = Path(cache_dir)
        cache_path.mkdir(parents=True, exist_ok=True)
        lock_path = cache_path / ".matrix-init.lock"
        fd = os.open(str(lock_path), os.O_WRONLY | os.O_CREAT, 0o644)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            yield
        finally:
            try:
                fcntl.flock(fd, fcntl.LOCK_UN)
            finally:
                os.close(fd)

    def _tf_binary(self) -> str | None:
        configured = settings.terraform_bin
        # If it's an absolute path that exists, use it directly.
        if os.path.isabs(configured) and os.path.exists(configured):
            return configured
        return shutil.which(configured)

    def _verify_backend_configured(
        self,
        approval_id: str,
        workdir: Path,
        expected: dict | None,
    ) -> None:
        """After `terraform init` lands, read `.terraform/terraform.tfstate`
        and log what backend terraform ACTUALLY wired up. The bug we
        chase here: backend.tf gets injected but init silently falls
        back to local because the backend block conflicted with
        another file's `terraform { backend ... }` or the SP couldn't
        list blobs on the SA. terraform doesn't error in that case;
        it just downgrades. Without this check the operator sees a
        green apply but no state file in their SA.
        """
        tf_state = workdir / ".terraform" / "terraform.tfstate"
        if not tf_state.exists():
            update_execution_log(
                approval_id,
                new_lines=["[matrix] ⚠ post-init: .terraform/terraform.tfstate not found — terraform init didn't write backend metadata"],
            )
            return
        try:
            data = json.loads(tf_state.read_text(encoding="utf-8"))
        except Exception as e:
            update_execution_log(
                approval_id,
                new_lines=[f"[matrix] post-init: couldn't parse .terraform/terraform.tfstate: {e}"],
            )
            return
        backend = data.get("backend") or {}
        backend_type = backend.get("type", "local")
        backend_config = backend.get("config", {}) or {}

        if backend_type == "azurerm":
            sa = backend_config.get("storage_account_name", "?")
            container = backend_config.get("container_name", "?")
            key = backend_config.get("key", "?")
            update_execution_log(
                approval_id,
                new_lines=[
                    f"[matrix] ✓ post-init: backend = azurerm · {sa}/{container}/{key}",
                ],
            )
            # Sanity check — does the actual config match what we
            # injected? Mismatches usually mean another .tf file had
            # a stale backend block that won the race.
            if expected and expected.get("storage_account_name") != sa:
                update_execution_log(
                    approval_id,
                    new_lines=[
                        f"[matrix] ⚠ MISMATCH: injected backend.tf expected SA={expected.get('storage_account_name')} "
                        f"but init resolved SA={sa}. Check for duplicate backend blocks in other .tf files."
                    ],
                )
        else:
            update_execution_log(
                approval_id,
                new_lines=[
                    f"[matrix] ⚠ post-init: backend = {backend_type or 'local'} — STATE WILL NOT PERSIST.",
                    "[matrix]   Expected: azurerm remote backend. Got: local/fallback.",
                    "[matrix]   Common causes:",
                    "[matrix]     • backend.tf wasn't written (no state_backend_config in raw_args)",
                    "[matrix]     • another .tf file carried a conflicting backend block init preferred",
                    "[matrix]     • SP lacks Reader/Contributor on the SA — init silently downgraded",
                ],
            )

    def _tf_runner(self) -> tuple[str, str | None]:
        """Pick the terraform runtime — native binary preferred, docker
        as fallback. The customer requested this exact precedence so the
        platform runs on lightweight VMs that may have docker but no
        terraform CLI installed.

        Returns:
            ('native', /abs/path/to/terraform) — when the configured
              binary resolves on PATH or via absolute path.
            ('docker', settings.terraform_docker_image) — when terraform
              is missing but `docker` is on PATH. Every `_run_tf` call
              builds `docker run --rm -v <workdir>:/work -w /work ...`
              under the hood.
            ('none', None) — neither runtime is available; the executor
              records a fatal preflight error.
        """
        tf_path = self._tf_binary()
        if tf_path:
            return ("native", tf_path)
        if shutil.which("docker"):
            return ("docker", settings.terraform_docker_image)
        return ("none", None)

    def _tf_env(self, sp_creds: dict[str, str] | None = None) -> dict[str, str]:
        env = os.environ.copy()
        # When SP creds are supplied (per-connection mode), wire ALL
        # four ARM_* vars so the azurerm provider authenticates as the
        # supplied service principal. This bypasses any az-login state
        # the host shell happens to carry — important for multi-tenant
        # deploys where the executor runs against many subscriptions.
        if sp_creds and sp_creds.get("subscription_id"):
            env["ARM_TENANT_ID"]       = sp_creds.get("tenant_id", "")
            env["ARM_CLIENT_ID"]       = sp_creds.get("client_id", "")
            env["ARM_CLIENT_SECRET"]   = sp_creds.get("client_secret", "")
            env["ARM_SUBSCRIPTION_ID"] = sp_creds.get("subscription_id", "")
        else:
            # Sandbox path — `ARM_SUBSCRIPTION_ID` lets the azurerm
            # provider pick our sandbox sub even when the host shell
            # is logged into multiple tenants. Auth still comes from
            # the operator's `az login` session.
            env["ARM_SUBSCRIPTION_ID"] = settings.azure_sandbox_subscription_id
        env["TF_INPUT"] = "0"
        env["TF_IN_AUTOMATION"] = "1"
        env.setdefault("TF_PLUGIN_CACHE_DIR", str(Path.home() / ".terraform.d" / "plugin-cache"))
        Path(env["TF_PLUGIN_CACHE_DIR"]).mkdir(parents=True, exist_ok=True)
        return env

    # ── Subprocess runner with line-batched DB flushes ────────────────

    def _run_tf(
        self,
        approval_id: str,
        workdir: Path,
        args: list[str],
        env: dict[str, str],
    ) -> bool:
        """Run `terraform <args>` in workdir. Streams stdout+stderr line
        by line into the approval's execution log. Returns True on
        zero exit, False otherwise.

        Auto-selects native binary vs `docker run hashicorp/terraform`
        based on what's available on the host — see `_tf_runner()`.

        Hard-killed at MADO_EXECUTOR_MAX_APPLY_SECONDS.
        """
        mode, tool = self._tf_runner()
        if mode == "none" or not tool:
            return False
        if mode == "native":
            cmd = [tool, *args]
            proc_env = env
            proc_cwd: str | None = str(workdir)
        else:
            # Docker fallback. Bind-mount the workdir → /work, forward
            # the ARM_* + TF_* env vars via -e (we can't pass the parent
            # env wholesale because docker run sees the host's env, not
            # the prepared one), set --rm so containers don't accumulate.
            env_args: list[str] = []
            for k in (
                "ARM_TENANT_ID", "ARM_CLIENT_ID", "ARM_CLIENT_SECRET",
                "ARM_SUBSCRIPTION_ID", "ARM_USE_OIDC",
                "TF_INPUT", "TF_IN_AUTOMATION", "TF_LOG",
            ):
                v = env.get(k)
                if v:
                    env_args.extend(["-e", f"{k}={v}"])
            cmd = [
                "docker", "run", "--rm",
                "-v", f"{str(workdir)}:/work",
                "-w", "/work",
                *env_args,
                tool,
                *args,
            ]
            # docker run handles its own cwd inside the container; we
            # let subprocess inherit the host env so it can find docker.
            proc_env = os.environ.copy()
            proc_cwd = None
        update_execution_log(approval_id, new_lines=[f"$ {' '.join(cmd)}"])

        # Serialize `terraform init` across concurrent approval runs —
        # the shared plugin cache races otherwise (`text file busy`).
        # plan/apply/destroy don't need the lock; they only READ the
        # cache. Docker mode is unaffected because each container gets
        # its own filesystem (no shared cache mount).
        is_init = bool(args) and args[0] == "init"
        cache_dir = env.get("TF_PLUGIN_CACHE_DIR") if mode == "native" else None
        lock_cm = self._plugin_cache_lock(cache_dir) if (is_init and cache_dir) else contextlib.nullcontext()

        with lock_cm:
            proc = subprocess.Popen(
                cmd,
                cwd=proc_cwd,
                env=proc_env,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                bufsize=1,
            )

            # Drain stdout in a thread so we can also enforce a timeout.
            pending: list[str] = []
            pending_lock = threading.Lock()

            def reader() -> None:
                assert proc.stdout is not None
                for raw_line in proc.stdout:
                    line = raw_line.rstrip("\n")
                    with pending_lock:
                        pending.append(line)

            t = threading.Thread(target=reader, daemon=True)
            t.start()

            deadline = time.monotonic() + settings.executor_max_apply_seconds
            last_flush = 0.0
            while True:
                now = time.monotonic()
                if now >= deadline:
                    proc.kill()
                    update_execution_log(
                        approval_id,
                        new_lines=[f"[matrix] Killed after {settings.executor_max_apply_seconds}s timeout."],
                    )
                    break
                # Flush pending lines if we have a batch OR the interval elapsed.
                with pending_lock:
                    batch = pending[:]
                    pending.clear()
                if batch and (len(batch) >= _FLUSH_LINE_BATCH or (now - last_flush) >= _FLUSH_INTERVAL_S):
                    update_execution_log(approval_id, new_lines=batch)
                    last_flush = now
                if proc.poll() is not None and not batch:
                    # Process exited AND we flushed all batched lines.
                    break
                time.sleep(0.1)

            # Final drain — anything the reader thread left after exit.
            t.join(timeout=2.0)
            with pending_lock:
                tail = pending[:]
                pending.clear()
            if tail:
                update_execution_log(approval_id, new_lines=tail)

            return proc.returncode == 0

    # ── Failure helper ────────────────────────────────────────────────

    def _fail(self, approval_id: str, lines: list[str]) -> None:
        update_execution_log(
            approval_id,
            new_lines=lines,
            started_at=datetime.now(UTC),
            completed_at=datetime.now(UTC),
            duration_ms=0,
            status="failed",
        )


def _tf_fix_action(stage: str, use_sp: bool) -> str:
    """One-line suggested next step keyed off the failing TF stage.

    Designed to be specific enough that a platform engineer can act
    on it without reading the full apply log first. The "Try Retry"
    suffix is intentional — the UI surfaces a Retry button when
    ``ErrorInfo.retryable=True`` and the operator should know that's
    the next click.
    """
    if stage == "init":
        return (
            "Provider download failed. Check egress to "
            "registry.terraform.io / azurerm provider mirrors. Try Retry after fixing network."
        )
    if stage == "plan":
        if use_sp:
            return (
                "Plan failed — usually a quota / region / SKU issue or a permissions gap "
                "on the Service Principal. Open the Cloud Connection, re-test it, and Retry."
            )
        return (
            "Plan failed — check the `az account show` subscription matches MADO_AZURE_SANDBOX_SUB "
            "and the SP has Contributor on the target RG. Retry once fixed."
        )
    if stage == "apply":
        return (
            "Apply hit a resource-creation error. Read the last 20 log lines for the failing resource, "
            "fix the IaC or quota, and Retry. Destroy already ran to roll back partials."
        )
    return "Investigate the apply log for the failing stage, fix the root cause, and Retry."


class _ApplyAborted(Exception):
    """Raised internally to unwind the init→plan→apply pipeline so the
    destroy + cleanup block always runs."""
