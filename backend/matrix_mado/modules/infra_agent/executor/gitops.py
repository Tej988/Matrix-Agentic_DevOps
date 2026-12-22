"""GitOpsExecutor — the PR_DEPLOY action_type's executor.

Drives a "push to git" approval from `approved` → `applying` →
`applied` (or `failed`) by:

  1. Validating the configured Git provider is connected.
  2. Rendering the IaCBundle to plain TF files (same renderer the
     TerraformExecutor uses).
  3. Calling the existing `gitops.providers.push()` to create a new
     branch + commit + (optionally) open a PR.
  4. Streaming a structured "what happened" log into the approval's
     execution panel so the operator sees the commit URL + PR URL
     without leaving the inbox.

Why a separate executor instead of inlining into the TerraformExecutor:
the two are mutually exclusive deploy paths (real cloud apply
vs. GitOps PR-and-wait), the routing decision is the action_type
on the approval row, and the failure modes / fix actions are
totally different (network/auth vs. quota/SP).

The push itself is read-only from the cloud's perspective — even
on success no real Azure resource was touched. The promoted commit
fires a downstream CI pipeline that runs the actual apply. That
pipeline trigger is out of scope for this slice; today the operator
clicks the PR link to merge + drive promotion manually.
"""
from __future__ import annotations

import time
from datetime import UTC, datetime
from typing import Any

from ...agents.schemas import IaCBundle
from ...gitops.ci_templates import CITemplateContext, files_for_provider
from ...gitops.providers import provider_status, push as gitops_push
from ...gitops.schemas import GitFile, PushRequest
from .base import (
    Executor,
    read_approval_args,
    record_failure,
    update_execution_log,
)
from .renderer import render_bundle


class GitOpsExecutor(Executor):
    """Push the approval's iac_bundle to a configured Git provider."""

    name = "gitops"

    def execute(self, approval_id: str) -> None:
        args = read_approval_args(approval_id)
        if args is None:
            return
        ui = args.get("ui", {}) if isinstance(args, dict) else {}
        raw_args = args.get("raw_args", {}) if isinstance(args, dict) else {}
        target = ui.get("target", "(target)") if isinstance(ui, dict) else "(target)"

        # ── Pick up the push config that came in via the approval row ──
        git_config: dict[str, Any] = raw_args.get("git_push", {}) if isinstance(raw_args, dict) else {}
        provider = (git_config.get("provider") or "github").strip().lower()
        base_branch = (git_config.get("base_branch") or "main").strip()
        path_prefix = (git_config.get("path_prefix") or "infra").strip("/")
        repo_override = (git_config.get("repo") or "").strip()
        commit_message = (git_config.get("commit_message") or
                          f"chore(matrix): generated infrastructure for {target}").strip()
        # Branch name follows the spec: `matrix/generated-{id}` keyed off
        # the approval id so reruns don't collide.
        branch = (git_config.get("branch") or f"matrix/generated-{approval_id[:8]}").strip()
        create_pr = bool(git_config.get("create_pr", True))

        # ── Preflight: is the provider configured? ──
        configured = next((s for s in provider_status() if s.provider == provider), None)
        if configured is None or not configured.configured:
            preflight_lines = [
                f"[matrix] FATAL: Git provider {provider!r} isn't configured on the backend.",
                f"[matrix] Set the provider's token / repo env vars in backend/.env and restart uvicorn.",
            ]
            self._fail(
                approval_id,
                preflight_lines,
                error_kind="preflight",
                error_reason=f"Git provider {provider!r} is not configured",
                error_fix=(
                    f"Open backend/.env and set the {provider.upper()}_TOKEN + repo settings, "
                    f"then restart the API. Re-run after the provider shows as configured."
                ),
                retryable=True,
            )
            return

        # ── Read the IaCBundle ──
        bundle_dict = raw_args.get("iac_bundle") if isinstance(raw_args, dict) else None
        if not bundle_dict:
            self._fail(
                approval_id,
                ["[matrix] No IaCBundle on this approval — cannot push."],
                error_kind="runtime",
                error_reason="Approval row missing iac_bundle in raw_args",
                error_fix="Re-fire the infra agent run; this approval is malformed.",
                retryable=False,
            )
            return
        try:
            bundle = IaCBundle.model_validate(bundle_dict)
        except Exception as e:
            self._fail(
                approval_id,
                [f"[matrix] Failed to parse IaCBundle: {e}"],
                error_kind="runtime",
                error_reason=f"IaCBundle parse error: {e}"[:240],
                error_fix="Re-run the infra agent to regenerate the bundle and try again.",
                retryable=False,
            )
            return

        # ── Move row to applying ──
        started_at = datetime.now(UTC)
        started_mono = time.monotonic()
        update_execution_log(
            approval_id,
            new_lines=[
                f"$ executor=gitops · provider={provider} · target={target}",
                f"$ branch={branch}",
                f"$ base={base_branch} · path_prefix={path_prefix} · create_pr={create_pr}",
                f"$ repo={repo_override or configured.target}",
                "",
                f"[matrix] Provider {provider!r} configured. Rendering IaC...",
            ],
            started_at=started_at,
            status="applying",
        )

        # ── Prefer the UI's pre-rendered files when supplied ──
        # The Studio's deterministic renderer is the source of truth
        # for what the operator designed; render_bundle() builds from
        # the IaCBundle's representative_hcl which is necessarily
        # lossy. Fall through to render_bundle only when no files
        # rode in on the approval.
        ui_files = raw_args.get("iac_files") if isinstance(raw_args, dict) else None
        if isinstance(ui_files, list) and ui_files:
            git_files = [
                GitFile(path=str(f.get("path", "")), content=str(f.get("content", "")))
                for f in ui_files
                if isinstance(f, dict) and f.get("path")
            ]
        else:
            files = render_bundle(
                bundle,
                approval_id=approval_id,
                rg_prefix="matrix",
                location="eastus",
            )
            git_files = [GitFile(path=name, content=content) for name, content in files.items()]

        # ── Inject CI workflow + README (ADR 006) ──
        # The .tf files alone don't deploy anything — the customer's CI
        # has to run `terraform apply`. We ship the pipeline file for
        # their provider so the merge-PR-and-deploy loop closes without
        # any extra manual wiring from us.
        ci_ctx = CITemplateContext(
            path_prefix=path_prefix or "infra",
            target_label=str(target),
            protected_branch=base_branch,
        )
        ci_files = files_for_provider(provider, ci_ctx)
        # Don't clobber a CI file the renderer already produced (lets
        # the UI override if it ships its own .github/workflows/...).
        existing_paths = {gf.path for gf in git_files}
        for ci_path, ci_content in ci_files.items():
            if ci_path in existing_paths:
                continue
            git_files.append(GitFile(path=ci_path, content=ci_content))

        update_execution_log(
            approval_id,
            new_lines=[
                f"[matrix] {len(git_files)} files ready to push "
                f"({len(ci_files)} CI + README, rest is TF).",
                "",
                f"[matrix] Pushing to {provider}...",
            ],
        )

        # ── Push ──
        push_req = PushRequest(
            provider=provider,
            files=git_files,
            repo=repo_override,
            branch=branch,
            base_branch=base_branch,
            path_prefix=path_prefix,
            commit_message=commit_message,
            create_pr=create_pr,
        )
        result = gitops_push(push_req)
        succeeded = result.ok

        # ── Log the result ──
        result_lines: list[str] = []
        if succeeded:
            result_lines.append(f"[matrix] ✓ Push succeeded. Branch: {result.branch}")
            if result.commit_url:
                result_lines.append(f"[matrix] commit: {result.commit_url}")
            if result.pr_url:
                result_lines.append(f"[matrix] PR:     {result.pr_url}")
            else:
                result_lines.append("[matrix] No PR created (create_pr=false).")
        else:
            result_lines.append(f"[matrix] ✗ Push failed: {result.detail}")
        update_execution_log(approval_id, new_lines=result_lines)

        # ── Record git refs on the approval so the inbox UI can link
        #    out to the PR + commit without re-parsing the log. ──
        self._stamp_git_refs(approval_id, result.commit_url, result.pr_url, branch)

        # ── Failure path: stamp error info before flipping status ──
        if not succeeded:
            record_failure(
                approval_id,
                kind="git",
                reason=result.detail[:240] or "Push failed",
                fix_action=_git_fix_action(provider, result.detail),
                retryable=True,
            )

        # ── Final status ──
        duration_ms = int((time.monotonic() - started_mono) * 1000)
        final_status = "applied" if succeeded else "failed"
        update_execution_log(
            approval_id,
            new_lines=["", f"[matrix] Final status: {final_status} · {duration_ms / 1000:.1f}s"],
            completed_at=datetime.now(UTC),
            duration_ms=duration_ms,
            status=final_status,
        )

    def _fail(
        self,
        approval_id: str,
        lines: list[str],
        *,
        error_kind: str,
        error_reason: str,
        error_fix: str,
        retryable: bool,
    ) -> None:
        record_failure(
            approval_id,
            kind=error_kind,
            reason=error_reason,
            fix_action=error_fix,
            retryable=retryable,
        )
        update_execution_log(
            approval_id,
            new_lines=lines,
            started_at=datetime.now(UTC),
            completed_at=datetime.now(UTC),
            duration_ms=0,
            status="failed",
        )

    def _stamp_git_refs(
        self,
        approval_id: str,
        commit_url: str,
        pr_url: str,
        branch: str,
    ) -> None:
        """Write the resulting URLs onto the approval row so the UI can
        deep-link without re-parsing the apply log. Stored under
        ``args_json["ui"]["git"]``."""
        from ....db import SessionLocal
        from ....db.models import Approval as ApprovalRow

        with SessionLocal() as db:
            row = db.get(ApprovalRow, approval_id)
            if row is None:
                return
            args_json = dict(row.args_json or {})
            ui = dict(args_json.get("ui", {}))
            ui["git"] = {
                "branch": branch,
                "commit_url": commit_url,
                "pr_url": pr_url,
            }
            args_json["ui"] = ui
            row.args_json = args_json
            db.commit()


def _git_fix_action(provider: str, detail: str) -> str:
    """Translate a gitops push failure into a one-line next step."""
    d = (detail or "").lower()
    if "not found" in d or "401" in d or "unauthorized" in d:
        return (
            f"The {provider} token is missing or doesn't have repo:write scope. "
            f"Rotate the token in backend/.env, restart, and Retry."
        )
    if "branch" in d and "exists" in d:
        return (
            "Branch name collided. Click Retry — the next run uses a fresh "
            "matrix/generated-<id> branch keyed off the approval id."
        )
    if "base branch" in d:
        return "Set base_branch in the push request to a branch that exists on the remote. Retry once fixed."
    return (
        f"Check the {provider} side of the push (rate limits, repo permissions, "
        f"branch protection) and Retry."
    )
