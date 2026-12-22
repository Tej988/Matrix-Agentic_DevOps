"""Validate → fix → re-validate loop.

Orchestrates the IaC fixer. Reuses the existing validator's terraform
init/validate primitives via a fresh workdir per loop iteration is
NOT done — we keep the same workdir so init's plugin cache stays warm
across attempts (saves ~20s per loop).

Loop control:
  • Max attempts = 3 by default (configurable).
  • Total wall-clock cap = 5 minutes.
  • Bail early when an LLM round returns `kind="give_up"` or zero
    edits (the model thinks we're done; trust + re-validate).

Returns a `FixerResult` so the caller knows whether to proceed with
apply, ask for human review, or hard-fail. The `structural_hints`
field is collected across all attempts for Phase 2's schema-override
flow — even when we ultimately fail, the hints are valuable signal.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

import structlog

from .agent import propose_fix
from .schemas import FixEdit, FixerResult, StructuralHint

log = structlog.get_logger(__name__)


# Cap defaults — overridable per call for tests / demos.
DEFAULT_MAX_ATTEMPTS = 3
DEFAULT_OVERALL_TIMEOUT_S = 300
_INIT_TIMEOUT_S = 120
_VALIDATE_TIMEOUT_S = 30
# Plan can be slow on large bundles + needs Azure API roundtrips for
# data sources (azurerm_client_config et al). Generous cap; the
# overall_timeout_s envelope still bounds the loop.
_PLAN_TIMEOUT_S = 120


def validate_with_autofix(
    files: list[dict[str, str]],
    *,
    sp_creds: dict[str, str] | None = None,
    max_attempts: int = DEFAULT_MAX_ATTEMPTS,
    overall_timeout_s: float = DEFAULT_OVERALL_TIMEOUT_S,
) -> tuple[FixerResult, list[dict[str, str]]]:
    """Run `terraform validate` (and optionally `terraform plan`) on
    `files`. If either fails, ask the LLM to propose a patch, apply
    it, re-run. Loop up to `max_attempts` or until `overall_timeout_s`
    elapses.

    When `sp_creds` is supplied (the customer's Azure SP), the loop
    runs `terraform plan` AFTER validate passes. Plan catches errors
    validate misses: cloud-side name validation (length, charset,
    global uniqueness), provider-side rules, cross-resource refs
    where Y's output type doesn't match X's expected input. Costs
    one Azure API roundtrip per data source — cheap + read-only.

    When `sp_creds` is None, plan is skipped (validate-only mode —
    used in sandbox flows that don't have credentials yet).

    Returns `(result, patched_files)`. `patched_files` carries the
    final state of the file list — caller should use these for the
    actual apply, NOT the originals.
    """
    if not files:
        return (
            FixerResult(
                status="no_attempts_made",
                attempts=0,
                final_validate_status="skipped",
                final_validate_output="No files to validate.",
            ),
            list(files),
        )

    tf = shutil.which("terraform")
    if not tf:
        return (
            FixerResult(
                status="no_attempts_made",
                attempts=0,
                final_validate_status="skipped",
                final_validate_output="terraform CLI not on PATH — auto-fix loop skipped.",
            ),
            list(files),
        )

    workdir = Path(tempfile.mkdtemp(prefix="matrix-autofix-"))
    current_files = [{"path": f["path"], "content": f["content"]} for f in files]
    applied_edits: list[FixEdit] = []
    structural_hints: list[StructuralHint] = []
    last_validate_status = "failed"
    last_validate_output = ""
    started_at = time.monotonic()

    try:
        # ── Initial init — once per workdir; subsequent loops reuse cache.
        # `sp_creds` enables plan in this same env (terraform plan reads
        # ARM_* env vars to authenticate against data sources).
        env = _tf_env(sp_creds=sp_creds)
        _write_files(workdir, current_files)
        init = subprocess.run(
            [tf, "init", "-backend=false", "-input=false", "-no-color"],
            cwd=str(workdir), env=env, capture_output=True, text=True,
            timeout=_INIT_TIMEOUT_S,
        )
        if init.returncode != 0:
            # init can fail for non-config reasons (network, provider not
            # found) — those aren't fixable by editing user .tf, so we
            # bail with the init error.
            return (
                FixerResult(
                    status="still_failing",
                    attempts=0,
                    final_validate_status="failed",
                    final_validate_output=f"terraform init failed:\n{init.stdout}\n{init.stderr}",
                    give_up_reason="terraform init failed before validate could run. Network or provider download issue, not a TF code issue — the auto-fixer can't help.",
                ),
                current_files,
            )

        for attempt in range(1, max_attempts + 1):
            if time.monotonic() - started_at > overall_timeout_s:
                last_validate_output += f"\n[fixer] hit overall timeout ({overall_timeout_s}s) after attempt {attempt - 1}"
                break

            # ── Validate ──
            validate = subprocess.run(
                [tf, "validate", "-no-color"],
                cwd=str(workdir), env=env, capture_output=True, text=True,
                timeout=_VALIDATE_TIMEOUT_S,
            )
            last_validate_status = "passed" if validate.returncode == 0 else "failed"
            last_validate_output = (validate.stdout or "") + "\n" + (validate.stderr or "")

            if validate.returncode == 0:
                # ── Validate clean. Maybe also run plan. ──
                # When SP creds are present, plan catches errors that
                # validate can't see (name length, provider-side
                # validation, missing cross-resource refs). Plan
                # failures flow into the SAME fixer loop — the model
                # doesn't care which step produced the error text.
                if sp_creds:
                    log.info("iac_fixer.loop.validate_passed.running_plan", attempt=attempt)
                    plan_ok, plan_output = _run_plan(tf, workdir, env)
                    if plan_ok:
                        log.info("iac_fixer.loop.validate_and_plan_passed", attempt=attempt)
                        return (
                            FixerResult(
                                status="fixed" if applied_edits else "no_attempts_made",
                                attempts=attempt - 1,
                                final_validate_status="passed",
                                final_validate_output=(last_validate_output.strip() + "\n\n" + plan_output.strip()),
                                edits_applied=applied_edits,
                                structural_hints=structural_hints,
                            ),
                            current_files,
                        )
                    # Plan failed → feed into the fixer below. Treat
                    # the plan stderr as the new "last error output"
                    # so the fixer sees the right error text.
                    last_validate_status = "failed"
                    last_validate_output = (
                        "terraform validate passed but terraform plan failed:\n" + plan_output
                    )
                    log.info("iac_fixer.loop.plan_failed", attempt=attempt)
                    # Fall through to the fixer-call block below.
                else:
                    log.info("iac_fixer.loop.passed", attempt=attempt)
                    return (
                        FixerResult(
                            status="fixed" if applied_edits else "no_attempts_made",
                            attempts=attempt - 1,
                            final_validate_status="passed",
                            final_validate_output=last_validate_output.strip(),
                            edits_applied=applied_edits,
                            structural_hints=structural_hints,
                        ),
                        current_files,
                    )

            # ── Validate failed — propose a fix ──
            log.info("iac_fixer.loop.proposing_fix", attempt=attempt)
            try:
                patch, _usage = propose_fix(
                    validate_output=last_validate_output,
                    files=current_files,
                    loop_attempt=attempt,
                    previous_edits=[e.model_dump() for e in applied_edits],
                )
            except Exception as e:  # LLM failure — escalate
                log.error("iac_fixer.loop.llm_error", error=str(e))
                return (
                    FixerResult(
                        status="still_failing",
                        attempts=attempt,
                        final_validate_status="failed",
                        final_validate_output=last_validate_output.strip(),
                        edits_applied=applied_edits,
                        structural_hints=structural_hints,
                        give_up_reason=f"LLM fixer agent failed: {e}. Falling back to human review.",
                    ),
                    current_files,
                )

            if patch.structural_hint is not None:
                structural_hints.append(patch.structural_hint)
                # Phase 2 — durable fix. Persist the hint to the
                # server-side schema-overrides store so the UI applies
                # this patch at TF-gen time for FUTURE canvases. After
                # this lands, the same resource type never reaches the
                # fixer again — the bug is gone from the generator's
                # output. Failure here is non-fatal; the runtime patch
                # still applies to THIS deploy.
                try:
                    from ..schema_overrides import record_structural_hint
                    from ..schema_overrides.schemas import StructuralHintInput
                    # Synthesize a patch_text from the edits proposed
                    # this round — the concrete TF the fixer thinks
                    # should land. Better than letting the override
                    # carry only the abstract `proposed_fix_summary`.
                    patch_text = "\n".join(
                        f"# (fixer): {e.rationale}\n{e.replace}"
                        for e in patch.edits
                        if e.file.endswith(".tf") and e.replace
                    ) or None
                    record_structural_hint(StructuralHintInput(
                        resource_type=patch.structural_hint.resource_type,
                        bug_pattern=patch.structural_hint.bug_pattern,
                        proposed_fix_summary=patch.structural_hint.proposed_fix_summary,
                        patch_text=patch_text,
                    ))
                    log.info(
                        "iac_fixer.loop.persisted_structural_hint",
                        resource_type=patch.structural_hint.resource_type,
                    )
                except Exception as e:
                    log.warning(
                        "iac_fixer.loop.persist_hint_failed",
                        error=str(e)[:240],
                    )

            if patch.kind == "give_up":
                return (
                    FixerResult(
                        status="still_failing",
                        attempts=attempt,
                        final_validate_status="failed",
                        final_validate_output=last_validate_output.strip(),
                        edits_applied=applied_edits,
                        structural_hints=structural_hints,
                        give_up_reason=patch.give_up_reason or "LLM returned give_up with no reason.",
                    ),
                    current_files,
                )

            if not patch.edits:
                # The LLM thinks we're done but validate still failed.
                # Re-validate one more time (in case of timing), then escalate.
                log.warning("iac_fixer.loop.empty_edits", attempt=attempt)
                return (
                    FixerResult(
                        status="still_failing",
                        attempts=attempt,
                        final_validate_status="failed",
                        final_validate_output=last_validate_output.strip(),
                        edits_applied=applied_edits,
                        structural_hints=structural_hints,
                        give_up_reason="LLM proposed zero edits but validate still failed. Either the model is stuck or the error needs human attention.",
                    ),
                    current_files,
                )

            # Confidence gate — refuse low-confidence patches that
            # might do more harm than good. < 0.4 is treated as
            # "model is guessing."
            if patch.confidence < 0.4:
                return (
                    FixerResult(
                        status="still_failing",
                        attempts=attempt,
                        final_validate_status="failed",
                        final_validate_output=last_validate_output.strip(),
                        edits_applied=applied_edits,
                        structural_hints=structural_hints,
                        give_up_reason=f"LLM returned a patch with confidence={patch.confidence:.2f} — too low to auto-apply. Human review required.",
                    ),
                    current_files,
                )

            # ── Apply edits ──
            for edit in patch.edits:
                target = next((f for f in current_files if f["path"] == edit.file), None)
                if target is None:
                    log.warning("iac_fixer.loop.edit_file_not_found", file=edit.file)
                    continue
                if edit.find not in target["content"]:
                    log.warning(
                        "iac_fixer.loop.edit_anchor_missing",
                        file=edit.file,
                        find_head=edit.find[:80],
                    )
                    continue
                target["content"] = target["content"].replace(edit.find, edit.replace, 1)
                applied_edits.append(edit)
                log.info(
                    "iac_fixer.loop.edit_applied",
                    file=edit.file,
                    rationale=edit.rationale[:120],
                )

            # Rewrite the workdir with patched files before re-validate.
            _write_files(workdir, current_files)

        # Exhausted attempts.
        return (
            FixerResult(
                status="still_failing",
                attempts=max_attempts,
                final_validate_status=last_validate_status,
                final_validate_output=last_validate_output.strip(),
                edits_applied=applied_edits,
                structural_hints=structural_hints,
                give_up_reason=f"Exhausted {max_attempts} fix attempts without a clean validate. Last error: {last_validate_output[:240]}",
            ),
            current_files,
        )
    finally:
        try:
            shutil.rmtree(workdir, ignore_errors=True)
        except Exception:
            pass


# ── helpers ─────────────────────────────────────────────────────────


def _write_files(workdir: Path, files: list[dict[str, str]]) -> None:
    """Write `files` to `workdir`. Used both for the initial seed and
    after each fixer edit cycle so terraform validate sees current
    state."""
    # First clear stale .tf files so deletes (if a patch ever does
    # one) are reflected. Keep .terraform/ + lock file so init's
    # cache survives across loop iterations.
    for existing in workdir.glob("*.tf"):
        if existing.name != "backend.tf":
            existing.unlink()
    for f in files:
        path_str = str(f.get("path", "")).strip()
        if not path_str:
            continue
        target = workdir / path_str
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(str(f.get("content", "")), encoding="utf-8")
    # Drop any backend.tf — `init -backend=false` already skips backend
    # setup but a stale block could still confuse validate.
    backend_tf = workdir / "backend.tf"
    if backend_tf.exists():
        backend_tf.unlink()


def _run_plan(tf: str, workdir: Path, env: dict[str, str]) -> tuple[bool, str]:
    """Run `terraform plan` against the workdir. Returns (passed, output).

    Flags:
      • -input=false   no interactive prompts
      • -no-color      easier to feed into the fixer prompt
      • -lock=false    we're not touching state; no need to lock anything
      • -out=NONE      plan output is discarded — we only care about
                       whether the plan COMPUTES successfully, not the
                       actual change set

    Failures we expect plan to catch (that validate misses):
      • Cloud-side name validation (length, charset, global uniqueness)
      • Cross-resource ref type mismatches (resource Y's output ≠ X's input)
      • Provider-side rules (e.g. azurerm rejects certain SKU combos)
      • Data-source auth failures (caught via the ARM_* env vars)
    """
    try:
        plan = subprocess.run(
            [tf, "plan", "-no-color", "-input=false", "-lock=false"],
            cwd=str(workdir), env=env, capture_output=True, text=True,
            timeout=_PLAN_TIMEOUT_S,
        )
    except subprocess.TimeoutExpired:
        return False, (
            f"terraform plan timed out after {_PLAN_TIMEOUT_S}s. "
            "Likely a hung Azure API call (data source resolution) or "
            "a large bundle. Skip the plan step or raise the timeout."
        )
    output = (plan.stdout or "") + "\n" + (plan.stderr or "")
    return plan.returncode == 0, output.strip()


def _tf_env(sp_creds: dict[str, str] | None = None) -> dict[str, str]:
    """Build the environment terraform subprocess inherits. Mirrors the
    executor's `_tf_env` — when `sp_creds` is supplied, the four ARM_*
    vars are populated so the azurerm provider authenticates against
    the customer's tenant for data-source resolution during plan.
    Validate doesn't need creds; the loop only sets them when the
    caller passes them in (i.e., when we intend to run plan)."""
    env = os.environ.copy()
    env["TF_INPUT"] = "0"
    env["TF_IN_AUTOMATION"] = "1"
    env.setdefault("TF_PLUGIN_CACHE_DIR", str(Path.home() / ".terraform.d" / "plugin-cache"))
    Path(env["TF_PLUGIN_CACHE_DIR"]).mkdir(parents=True, exist_ok=True)
    if sp_creds and sp_creds.get("subscription_id"):
        env["ARM_TENANT_ID"]       = sp_creds.get("tenant_id", "")
        env["ARM_CLIENT_ID"]       = sp_creds.get("client_id", "")
        env["ARM_CLIENT_SECRET"]   = sp_creds.get("client_secret", "")
        env["ARM_SUBSCRIPTION_ID"] = sp_creds.get("subscription_id", "")
    return env
