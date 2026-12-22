"""Unified Approval Inbox HTTP surface.

Backs the frontend `/approvals` route. Reads / writes against the
shared `approvals` table via the `modules.approvals` storage layer
(which packs UI-extension fields into the existing `args_json` blob,
so no migration is needed to ship slice 1).

Endpoints:

    GET  /api/approvals               list with optional filters
    GET  /api/approvals/{id}          single by id
    POST /api/approvals/{id}/approve  mark approved
    POST /api/approvals/{id}/deny     mark denied (reason required)
    POST /api/approvals/{id}/retry    re-run a failed/timed-out row

The L1 Ops orchestrator's existing approve/reject endpoints under
`/api/orchestration/approvals/*` keep working — this router is a
new, broader surface, not a replacement.
"""
from __future__ import annotations

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Query
from sqlalchemy.orm import Session as OrmSession

from ..db import get_db
from ..modules.approvals import (
    ApprovalOut,
    AgentId,
    Severity,
    ApprovalStatus,
    ApproveRequest,
    DenyRequest,
    RetryRequest,
    decide_approval,
    delete_approval,
    get_approval,
    list_approvals,
    reset_for_retry,
    simulate_apply,
)
from ..modules.approvals.storage import is_cancel_requested, request_cancel, to_out

router = APIRouter(prefix="/api/approvals", tags=["approvals"])

# Approver identity comes from the X-User-Email header when present
# (real auth carrier today; SSO-issued JWT in P0). When absent we fall
# back to a sentinel so the audit trail is non-empty for demos. This
# matches the pattern in routers/projects.py without forcing the
# header on every approval call — the inbox is sometimes used by
# automation that doesn't have a logged-in user.
_PROVISIONAL_APPROVER = "system:matrix-agent"


def optional_user_email(
    x_user_email: str | None = Header(default=None, alias="X-User-Email"),
) -> str:
    """Like `routers.orgs.current_user_email` but optional.

    Returns the lowercased header value or the provisional sentinel
    when missing. Used for approvals so a CI bot can decide without
    the UI's identity header, but real human decisions still record
    the operator's email.
    """
    if not x_user_email or not x_user_email.strip():
        return _PROVISIONAL_APPROVER
    return x_user_email.strip().lower()


@router.get("", response_model=list[ApprovalOut])
def get_approvals(
    status: ApprovalStatus | None = Query(default=None),
    agent: AgentId | None = Query(default=None),
    severity: Severity | None = Query(default=None),
    db: OrmSession = Depends(get_db),
) -> list[ApprovalOut]:
    rows = list_approvals(db, status=status, agent=agent, severity=severity)
    return [to_out(r) for r in rows]


@router.get("/{approval_id}", response_model=ApprovalOut)
def get_one(
    approval_id: str,
    db: OrmSession = Depends(get_db),
) -> ApprovalOut:
    row = get_approval(db, approval_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Approval not found")
    return to_out(row)


@router.post("/{approval_id}/approve", response_model=ApprovalOut)
def post_approve(
    approval_id: str,
    req: ApproveRequest,
    background_tasks: BackgroundTasks,
    db: OrmSession = Depends(get_db),
    approver: str = Depends(optional_user_email),
) -> ApprovalOut:
    """Approve a pending row + kick off the (simulated) apply.

    Idempotent — re-approving a decided row returns its current
    state without restarting the apply. After the HTTP response is
    sent, FastAPI runs `simulate_apply` as a background task that:

      1. Flips status to `applying` after a ~500ms primer delay.
      2. Sleeps for a duration that scales with the bundle size.
      3. Synthesizes a believable audit log + flips status to `applied`.

    Real cloud apply will replace the simulator with a `terraform
    apply` subprocess (slice 2). The persisted shape (ExecutionLog
    inside args_json["ui"]["execution"]) is stable across both, so
    the UI doesn't change between today's stub and tomorrow's real.
    """
    row = get_approval(db, approval_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Approval not found")
    was_pending = row.status == "pending"
    updated = decide_approval(
        db, approval_id, decision="approved",
        decided_by=approver, note=req.comment,
    )
    db.commit()
    # Only kick off the apply when we actually moved this row out of
    # pending; otherwise we'd double-fire on idempotent re-approves.
    if was_pending:
        background_tasks.add_task(simulate_apply, approval_id)
    return to_out(updated or row)


@router.post("/{approval_id}/deny", response_model=ApprovalOut)
def post_deny(
    approval_id: str,
    req: DenyRequest,
    db: OrmSession = Depends(get_db),
    approver: str = Depends(optional_user_email),
) -> ApprovalOut:
    """Deny a pending row. Reason is required — feeds the audit trail
    and (per ADR-004) gives the requesting agent a signal about *why*
    so future runs can avoid the same mistake."""
    row = get_approval(db, approval_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Approval not found")
    updated = decide_approval(
        db, approval_id, decision="denied",
        decided_by=approver, note=req.reason,
    )
    db.commit()
    return to_out(updated or row)


@router.post("/{approval_id}/retry", response_model=ApprovalOut)
def post_retry(
    approval_id: str,
    req: RetryRequest,
    background_tasks: BackgroundTasks,
    db: OrmSession = Depends(get_db),
    approver: str = Depends(optional_user_email),
) -> ApprovalOut:
    """Re-fire the executor on a failed / timed-out approval.

    Resets the execution log + clears the error chip on the row,
    preserves the original raw_args (iac_bundle + sp_credentials +
    git config), and re-queues the same executor as the original
    approve. The previous run's logs are stashed under
    args_json["ui"]["retry_history"] so the audit trail keeps every
    attempt.

    Idempotent on rows that aren't in a retryable state — re-running
    a row that's already `applying` returns its current state without
    starting a duplicate run.
    """
    row = get_approval(db, approval_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Approval not found")
    if row.status not in {"failed", "timeout", "expired"}:
        # Not in a retry-eligible state. Return current; UI won't
        # surface a Retry button in this state anyway.
        return to_out(row)
    error_blob = (row.args_json or {}).get("ui", {}).get("error") if isinstance(row.args_json, dict) else None
    if isinstance(error_blob, dict) and error_blob.get("retryable") is False:
        raise HTTPException(
            status_code=409,
            detail=(
                f"This approval failed with a non-retryable error: "
                f"{error_blob.get('reason')!r}. Decline it and create a fresh approval instead."
            ),
        )
    # `req` body is reserved for future overrides (e.g.
    # override_cloud_connection_id) — accepting it now keeps the route
    # signature stable.
    del req
    updated = reset_for_retry(db, approval_id, retried_by=approver)
    db.commit()
    if updated is not None:
        background_tasks.add_task(simulate_apply, approval_id)
    return to_out(updated or row)


@router.post("/{approval_id}/auto-fix", response_model=dict)
def post_auto_fix(
    approval_id: str,
    db: OrmSession = Depends(get_db),
) -> dict:
    """Run the LLM auto-fixer against a failed approval's .tf files.

    Reads:
      • `args_json.raw_args.iac_files` — the rendered Terraform that failed
      • `args_json.execution.lines` — the apply log (last 200 lines so we
        catch the actual terraform error without flooding the prompt)
      • `args_json.raw_args.sp_credentials` — needed if the fixer wants to
        run terraform plan during the loop

    Calls `validate_with_autofix` with all of the above. On success,
    writes the patched files back into `raw_args.iac_files` so the next
    `/retry` re-applies the FIXED .tf, not the broken ones that failed.

    Returns a JSON summary the UI can render (status, edits applied,
    diff hint, give-up reason on failure).
    """
    row = get_approval(db, approval_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Approval not found")
    if row.status not in {"failed", "timeout"}:
        raise HTTPException(
            status_code=409,
            detail=f"Auto-fix only applies to failed/timed-out rows. This row is {row.status!r}.",
        )

    args = row.args_json or {}
    raw_args = args.get("raw_args", {}) if isinstance(args, dict) else {}
    iac_files = raw_args.get("iac_files") if isinstance(raw_args, dict) else None
    if not isinstance(iac_files, list) or not iac_files:
        raise HTTPException(
            status_code=400,
            detail="No iac_files in raw_args — can't auto-fix without the rendered Terraform.",
        )

    # Pull the LAST N lines of the apply log so the LLM sees the actual
    # terraform error without the prompt drowning in init noise.
    # The executor writes to args_json["ui"]["execution"]["lines"] (see
    # modules/infra_agent/executor/base.py:update_execution_log). The
    # previous read path (args_json["execution"]) is always empty —
    # the LLM then sees "(no execution log captured)" and honestly
    # refuses to invent a fix.
    ui_bag = args.get("ui", {}) if isinstance(args, dict) else {}
    execution = ui_bag.get("execution", {}) if isinstance(ui_bag, dict) else {}
    log_lines = execution.get("lines", []) if isinstance(execution, dict) else []
    tail_log = "\n".join(log_lines[-200:]) if log_lines else "(no execution log captured)"

    # ── Call the fixer agent directly with the apply log ──
    # We can't go through `validate_with_autofix` here because the
    # apply may have failed AFTER validate+plan passed (e.g. quota
    # error, cloud-side rule, name collision). validate alone won't
    # surface those — the LLM needs to see the actual apply log.
    from ..modules.iac_fixer import propose_fix
    files_for_fixer = [
        {"path": str(f.get("path", "")), "content": str(f.get("content", ""))}
        for f in iac_files
        if isinstance(f, dict)
    ]
    try:
        patch, _usage = propose_fix(
            validate_output=(
                "terraform apply failed. Read the tail of the apply log below for the "
                "actual error and propose minimal edits to the .tf files.\n\n"
                + tail_log
            ),
            files=files_for_fixer,
            loop_attempt=1,
            previous_edits=None,
        )
    except Exception as e:
        raise HTTPException(
            status_code=502,
            detail=f"LLM fixer call failed: {e}",
        ) from e

    # ── Apply edits to in-memory files ──
    patched_files = [
        {"path": f["path"], "content": f["content"]} for f in files_for_fixer
    ]
    applied_edits: list[dict] = []
    skipped_edits: list[dict] = []
    if patch.kind == "runtime" and patch.edits:
        for edit in patch.edits:
            target = next((f for f in patched_files if f["path"] == edit.file), None)
            if target is None or edit.find not in target["content"]:
                skipped_edits.append({
                    "file": edit.file,
                    "reason": "anchor not found" if target else "file missing",
                    "rationale": edit.rationale,
                })
                continue
            target["content"] = target["content"].replace(edit.find, edit.replace, 1)
            applied_edits.append({
                "file": edit.file,
                "rationale": edit.rationale,
            })

    # ── Persist patched files when we applied real edits ──
    fix_applied = False
    if applied_edits:
        raw_args["iac_files"] = patched_files
        args["raw_args"] = raw_args
        ui_bag = args.get("ui", {}) if isinstance(args, dict) else {}
        ui_bag["last_auto_fix"] = {
            "edits": applied_edits,
            "skipped": skipped_edits,
            "structural_hint": (
                patch.structural_hint.model_dump(mode="json") if patch.structural_hint else None
            ),
            "confidence": patch.confidence,
        }
        args["ui"] = ui_bag
        row.args_json = args
        # SQLAlchemy doesn't track in-place mutations of JSON columns
        # by default — flag the column dirty so the commit persists.
        from sqlalchemy.orm.attributes import flag_modified
        flag_modified(row, "args_json")
        db.commit()
        fix_applied = True

    return {
        "status": patch.kind,
        "fix_applied": fix_applied,
        "confidence": patch.confidence,
        "edits": applied_edits,
        "skipped": skipped_edits,
        "structural_hint": (
            patch.structural_hint.model_dump(mode="json") if patch.structural_hint else None
        ),
        "give_up_reason": patch.give_up_reason,
        "next_step": (
            "Click Retry — the deploy will re-run with the patched files."
            if fix_applied
            else (
                "Manual review needed — the AI couldn't construct a confident fix. "
                + (patch.give_up_reason or "No specific reason given.")
            )
        ),
    }


@router.post("/{approval_id}/cancel", response_model=ApprovalOut)
def post_cancel(
    approval_id: str,
    x_user_email: str | None = Header(default=None, alias="X-User-Email"),
    db: OrmSession = Depends(get_db),
) -> ApprovalOut:
    """Flag an in-flight approval for cancellation.

    The TerraformExecutor checks the flag between stages (init → plan
    → apply) and aborts cleanly. Mid-subprocess kills would leak
    partial Azure resources, so cancel takes effect at the next stage
    boundary — typically within 30s. Cancel on a row that's already
    terminal is a no-op (returns the row unchanged).

    Returns the (possibly updated) approval row so the UI can re-render.
    """
    row = get_approval(db, approval_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Approval not found")
    ok = request_cancel(approval_id, by=x_user_email or "system:cancel")
    if not ok and is_cancel_requested(approval_id):
        # Already flagged — idempotent, just return the row.
        pass
    elif not ok:
        raise HTTPException(
            status_code=409,
            detail=f"Cannot cancel an approval in status={row.status}. Only `approved` / `applying` rows are cancellable.",
        )
    # Re-fetch so the response reflects the flag.
    db.refresh(row)
    return to_out(row)


@router.delete("/{approval_id}", status_code=204)
def post_delete(
    approval_id: str,
    db: OrmSession = Depends(get_db),
) -> None:
    """Hard-delete an approval row.

    Refuses to delete in-flight rows (``approved`` / ``applying``) —
    those would orphan the executor's BackgroundTask. Operators must
    wait for terminal state (applied / failed / denied / timeout)
    before deleting; the storage helper raises ValueError otherwise
    and we map it to 409.

    Used by the inbox's row-level Delete button to clear stale demo
    rows + auto-approved security-allow rows that operators don't
    want cluttering the queue.
    """
    row = get_approval(db, approval_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Approval not found")
    try:
        delete_approval(db, approval_id)
        db.commit()
    except ValueError as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    return None


# ── Destroy a deployed stack ──────────────────────────────────────────
#
# Clones a SUCCESSFUL (or partially-applied/failed) approval into a NEW
# approval row whose action_type is `terraform destroy`. The same
# Security-Agent gate + Approval Inbox flow runs over it — operator
# must Approve in the inbox before the executor actually runs
# `terraform destroy`. This is the "lifecycle in Matrix" path: every
# delete is gated, audited, and reversible until the operator clicks
# Approve.
#
# The executor (TerraformExecutor) checks `raw_args.destroy_only`
# and skips plan when True, going straight from init → destroy.

@router.post("/{approval_id}/destroy", response_model=ApprovalOut)
def post_destroy(
    approval_id: str,
    x_user_email: str | None = Header(default=None, alias="X-User-Email"),
    db: OrmSession = Depends(get_db),
) -> ApprovalOut:
    """Spawn a destroy-only approval cloning this row's IaC + SP creds.

    The new row inherits:
      • raw_args.iac_files / raw_args.iac_bundle (so `terraform init`
        sees the same TF that built the stack)
      • raw_args.sp_credentials (so destroy hits the same subscription)
      • raw_args.state_backend_config (so we reach the same remote state)
      • architecture_id + project_id (for audit-linkage in /governance
        + the deploy timeline)

    Returns the NEW approval row. Refuses to clone when the source row
    is itself a destroy (no recursive nukes) or carries no IaC payload.
    """
    from ..modules.approvals import create_approval, SandboxInfo

    src = get_approval(db, approval_id)
    if src is None:
        raise HTTPException(status_code=404, detail="Approval not found")

    src_action = (src.action_type or "").strip().lower()
    if "destroy" in src_action:
        raise HTTPException(
            status_code=409,
            detail="This row already represents a destroy — nothing to clone.",
        )

    src_args = src.args_json or {}
    src_raw = src_args.get("raw_args", {}) if isinstance(src_args, dict) else {}
    if not isinstance(src_raw, dict) or not (src_raw.get("iac_bundle") or src_raw.get("iac_files")):
        raise HTTPException(
            status_code=400,
            detail=(
                "Source approval carries no IaC payload — can't destroy without the "
                "same .tf files that built the stack. Try a row whose status is "
                "applied/failed/timeout."
            ),
        )

    # Build the destroy row's raw_args — same payload, flagged for destroy.
    destroy_raw: dict = dict(src_raw)
    destroy_raw["destroy_only"] = True
    destroy_raw["source_approval_id"] = src.id

    target = (src_args.get("ui", {}) or {}).get("target") if isinstance(src_args.get("ui"), dict) else None
    target = target or (src_raw.get("resource_group") or "(target)")

    # Severity = critical: destroy is irreversible past the apply
    # boundary. The Security Agent gate will probably classify this as
    # `escalate` (default for cloud-mutating actions) which means it
    # lands as `pending` in the inbox — exactly what we want.
    try:
        new_row = create_approval(
            db,
            agent="infra",
            agent_run_id=f"destroy-of-{src.id[:10]}",
            action_type="terraform destroy",
            target=str(target),
            severity="critical",
            proposed_fix=(
                f"Destroy the stack that deployed via approval {src.id[:8]}. "
                "Runs `terraform init` then `terraform destroy -auto-approve` "
                "against the same .tf bundle + service principal."
            ),
            diff=None,
            rca=None,
            sandbox=SandboxInfo(status="skipped"),
            raw_args=destroy_raw,
            created_by=x_user_email or "system:matrix-ui",
            architecture_id=getattr(src, "architecture_id", None),
            project_id=getattr(src, "project_id", None),
        )
        db.commit()
    except PermissionError as e:
        raise HTTPException(status_code=403, detail=str(e)) from e
    except Exception as e:  # pragma: no cover — defensive
        raise HTTPException(
            status_code=502,
            detail=f"Failed to spawn destroy approval: {e}",
        ) from e

    return to_out(new_row)
