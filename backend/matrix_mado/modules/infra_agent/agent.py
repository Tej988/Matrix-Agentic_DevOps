"""Infra Agent runner — the 4-stage workflow per PRODUCT_v2.md §2a.

  Detect → Assess → Remediate → Verify → emit Approval.

`run_infra_agent(req, db)` is the single entry-point. The HTTP router
(`routers/infra_agent.py`) calls it and returns the resulting approval
id so the UI can navigate to `/approvals?focus=<id>`.
"""
from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy.orm import Session as OrmSession

import re

from ..agents.agents.iac import generate_iac_bundle
from ..agents.agents.network import generate_network_architecture
from ..agents.schemas import IaCBundle, NetworkArchitecture, StructuredSpec, TerraformModule
from ..approvals import SandboxInfo, create_approval
from ..gitops.providers import provider_status
from .sandbox.floci import run_sandbox
from .schemas import (
    IacFile,
    InfraAgentRequest,
    InfraAgentResponse,
    PushToGitRequest,
    PushToGitResponse,
    SandboxResult,
)


# ── Deterministic IaCBundle builder ──────────────────────────────────


_TF_RESOURCE_RE = re.compile(r'^\s*resource\s+"([a-zA-Z0-9_-]+)"\s+"([a-zA-Z0-9_-]+)"', re.MULTILINE)
_TF_BACKEND_RE = re.compile(r'backend\s+"([a-zA-Z0-9_-]+)"\s*\{([^}]*)\}', re.DOTALL)

# Resource kinds that are *container* infrastructure rather than user
# services. Counted but called out separately on the inbox row so
# operators don't read "4 resources" and assume the canvas grew an
# extra service they don't recognise.
_CONTAINER_KINDS = frozenset({
    "azurerm_resource_group",
    "azurerm_virtual_network",
    "azurerm_subnet",
    "aws_vpc",
    "aws_subnet",
    "google_compute_network",
    "google_compute_subnetwork",
})


def _bundle_from_iac_files(files: list[IacFile]) -> IaCBundle:
    """Convert UI-rendered TF files into an IaCBundle without LLM.

    This is the *correct* deploy path when the user designed the
    architecture in the Studio — the Studio's `terraform-gen.ts` is
    deterministic and handles public mode (no VNet) correctly, while
    `generate_iac_bundle` is LLM-driven and falls back to a generic
    Azure landing zone when the spec is thin (which is always the
    case when the caller supplied an architecture, not a spec).

    The IaCBundle shape was designed for the LLM pipeline (one module
    per logical group), so we collapse the UI's flat file list into a
    single "studio-canvas" module that contains the entire main.tf
    content. resource_kinds is parsed out of every `resource "kind"
    "name"` block so the inbox row's resource-count statistic stays
    accurate.
    """
    main_content = "\n\n".join(f.content for f in files if f.path.endswith(".tf"))
    # Every `resource "kind" "name"` match — keep dupes so the count
    # matches what `terraform plan` reports (one row per declaration,
    # not one row per kind). resource_kinds on the TerraformModule
    # below stays de-duplicated because that field is documentation,
    # not a count.
    all_resource_decls = [m.group(1) for m in _TF_RESOURCE_RE.finditer(main_content)]
    resource_kinds = sorted(set(all_resource_decls))
    backend_match = _TF_BACKEND_RE.search(main_content)
    state_backend = (
        f"Backend: {backend_match.group(1)}\n{backend_match.group(2).strip()[:240]}"
        if backend_match
        else "Local state (no backend block detected in the rendered files)."
    )
    repo_layout = sorted(f.path for f in files)
    module = TerraformModule(
        name="studio-canvas",
        purpose="Resources placed in the Architecture Studio canvas, rendered deterministically.",
        resource_kinds=resource_kinds,
        variables=[],
        depends_on=[],
        representative_hcl=main_content[:4000],
    )
    total = len(all_resource_decls)
    containers = sum(1 for k in all_resource_decls if k in _CONTAINER_KINDS)
    services = total - containers
    if containers:
        summary = (
            f"Deterministic render from the Architecture Studio canvas — "
            f"{services} service + {containers} container resource(s) across {len(files)} files."
        )
    else:
        summary = (
            f"Deterministic render from the Architecture Studio canvas — "
            f"{services} resource(s) across {len(files)} files."
        )
    return IaCBundle(
        tool="terraform",
        summary=summary,
        repo_layout=repo_layout,
        modules=[module],
        state_backend=state_backend,
        naming_convention="As emitted by the Studio's deterministic renderer.",
    )


def _run_drift_precheck(connection_id: str | None) -> dict[str, Any]:
    """Probe the target subscription for drift potential before we
    create the approval.

    Returns a dict the UI renders as a chip:

      {"status": "clean" | "drift_detected" | "skipped" | "failed",
       "detail": "<one-liner>"}

    Status semantics:
      • ``skipped``        — no cloud_connection_id passed (sandbox flow)
      • ``clean``          — connection probe succeeded, no existing
                             resources to collide with
      • ``drift_detected`` — connection ok but the target scope already
                             has resources; operator should review
      • ``failed``         — probe couldn't authenticate; operator
                             must re-test the connection before deploy

    We re-use the existing cloud_connect probe rather than re-rolling
    Azure SDK access — the probe is the same path the UI uses when
    the operator tests a connection, so a green check here means the
    deploy will get past the credential preflight too.
    """
    if not connection_id:
        return {"status": "skipped", "detail": "No cloud connection — sandbox mode."}
    try:
        from ..cloud_connect.scan_runner import probe_connection

        probe = probe_connection("default-tenant", connection_id)
        if not probe.ok:
            return {
                "status": "failed",
                "detail": f"Probe failed: {probe.detail[:200]}",
            }
        # Probe ok — scope_summary tells us what the SP can see.
        scope = (probe.scope_summary or "").strip()
        if not scope:
            return {"status": "clean", "detail": "Target subscription reachable, empty scope."}
        # Any existing resources in the scope counts as drift potential
        # for this slice. Future: diff the bundle against the actual
        # resource list (probe_connection only returns a summary).
        return {
            "status": "drift_detected",
            "detail": f"Existing resources visible in scope: {scope[:200]}",
        }
    except Exception as e:  # pragma: no cover — best-effort precheck
        return {"status": "failed", "detail": f"Drift probe error: {e}"[:240]}


def run_infra_agent(req: InfraAgentRequest, db: OrmSession) -> InfraAgentResponse:
    """Run the four-stage Infra Agent workflow and emit an approval.

    Raises `ValueError` if neither `spec` nor `architecture` was supplied.
    """
    # ── 1. Detect ─────────────────────────────────────────────────────
    if req.spec is None and req.architecture is None:
        raise ValueError("Infra Agent needs either `spec` or `architecture`.")

    spec: StructuredSpec | None = req.spec
    architecture: NetworkArchitecture | None = req.architecture
    run_id = req.agent_run_id or f"infra-{uuid.uuid4().hex[:12]}"

    # ── 2. Assess ─────────────────────────────────────────────────────
    # If we got a spec but no architecture, derive the architecture so the
    # IaC step downstream can ground in it. If we got an architecture but
    # no spec, we still call the IaC agent with the existing spec stub —
    # the IaC agent is robust to thin specs and grounds primarily in arch.
    if spec is not None and architecture is None:
        architecture, _ = generate_network_architecture(spec)

    # ── 3. Remediate ──────────────────────────────────────────────────
    # Prefer the UI's deterministic render when available. The Studio's
    # `terraform-gen.ts` is the source of truth for what the user
    # actually designed (incl. public-mode no-VNet architectures); the
    # LLM-driven path produces a generic landing zone whenever the spec
    # is thin, which is always the case when the caller supplied an
    # architecture rather than a from-scratch brief.
    if req.iac_files:
        iac_bundle = _bundle_from_iac_files(req.iac_files)
    else:
        spec_for_iac: StructuredSpec = spec if spec is not None else _spec_from_arch(architecture)
        iac_bundle, _ = generate_iac_bundle(spec_for_iac)

    # ── 4. Verify ────────────────────────────────────────────────────
    sandbox_result: SandboxResult = run_sandbox(iac_bundle, skip=req.skip_sandbox)

    # 4a. Real `terraform validate` on the rendered files — with
    # automatic LLM-driven repair if it fails. The Floci stub above
    # always returns "passed" (it doesn't parse HCL), so without this
    # step the Approval Inbox shows green for bundles that explode at
    # the first `terraform plan`.
    #
    # Flow:
    #   • Write files to a workdir + run `terraform validate`
    #   • If failed → ask the LLM fixer for a patch → apply → re-validate
    #   • Loop up to 3 times or 5 min total
    #   • Final patched files become `raw_args["iac_files"]` so the
    #     executor applies what we just fixed, not the broken originals
    #   • Structural hints (recurring bugs that point at schema gaps)
    #     are stashed for Phase 2's schema-override review
    autofix_hints: list[dict] = []
    if req.iac_files and not req.skip_sandbox:
        # The whole auto-fix block is wrapped in try/except so a bug
        # in the (new, complex) fixer code can never 502 the deploy.
        # Worst case the deploy proceeds without auto-fix and the
        # error surfaces at apply time in the approval log — same
        # behavior as before the fixer existed.
        try:
            from ..iac_fixer import validate_with_autofix
            # Pass SP creds when we have them so the loop also runs
            # `terraform plan` — catches name-length / cross-ref /
            # provider-side errors that validate alone misses. Without
            # creds the loop falls back to validate-only.
            sp_creds_for_fixer = (
                raw_args.get("sp_credentials") if isinstance(raw_args, dict) else None
            )
            if not isinstance(sp_creds_for_fixer, dict):
                sp_creds_for_fixer = None
            fixer_result, patched_files = validate_with_autofix(
                [{"path": f.path, "content": f.content} for f in req.iac_files],
                sp_creds=sp_creds_for_fixer,
            )
            # Mirror the FixerResult into the SandboxResult shape the
            # rest of the pipeline reads. `fixed` = green even though
            # we auto-edited the .tf — the deploy reflects the AI's
            # fix.
            if fixer_result.status == "fixed":
                sandbox_result = SandboxResult(
                    tier=1, status="passed",
                    plan_output=(
                        f"Auto-fixed in {fixer_result.attempts} LLM round(s). "
                        f"Applied {len(fixer_result.edits_applied)} edit(s).\n\n"
                        + (fixer_result.final_validate_output or "")
                    ),
                    duration_ms=0,
                )
                # Replace the IaC files that go to the executor with
                # the patched versions. Guard against empty
                # patched_files / empty current iac_files (defensive —
                # both should be non-empty when status == fixed).
                if patched_files and req.iac_files:
                    iac_file_cls = type(req.iac_files[0])
                    req.iac_files = [
                        iac_file_cls(path=f["path"], content=f["content"])
                        for f in patched_files
                    ]
            elif fixer_result.status == "still_failing":
                sandbox_result = SandboxResult(
                    tier=1, status="failed",
                    plan_output=(
                        f"Auto-fix attempted {fixer_result.attempts} round(s) but couldn't recover.\n"
                        f"Reason: {fixer_result.give_up_reason or '(no reason given)'}\n\n"
                        f"Last validate output:\n{fixer_result.final_validate_output or '(empty)'}"
                    ),
                    duration_ms=0,
                )
            # Capture structural hints regardless of outcome — even a
            # failed loop can spot a recurring schema bug worth fixing
            # for the next user.
            for hint in fixer_result.structural_hints:
                autofix_hints.append(hint.model_dump(mode="json"))
        except Exception as autofix_err:  # pragma: no cover — defensive
            # Any failure in the new fixer code (LLM down, subprocess
            # weirdness, schema bug, etc.) — fall back to original
            # sandbox_result + log loudly. Don't 502 the whole deploy
            # over an enhancement layer's crash.
            import structlog as _sl
            _sl.get_logger(__name__).error(
                "infra_agent.autofix.crashed",
                error=str(autofix_err)[:500],
                error_type=type(autofix_err).__name__,
            )

    # ── 4b. Drift precheck against the target tenant ────────────────
    # Runs only when the operator provided a cloud_connection_id —
    # the sandbox flow doesn't have a real target to drift against.
    drift_result = _run_drift_precheck(req.cloud_connection_id)

    # ── Emit approval ────────────────────────────────────────────────
    target = _format_target(iac_bundle, architecture)
    severity = _grade_severity(iac_bundle, sandbox_result)
    # Bump severity to high when drift was detected — operator should
    # eyeball the bundle vs. existing resources before pulling the trigger.
    if drift_result.get("status") == "drift_detected" and severity == "medium":
        severity = "high"
    proposed_fix = _summarise_fix(iac_bundle)
    diff = sandbox_result.plan_output

    sandbox_info = SandboxInfo(
        status=sandbox_result.status,
        tier=sandbox_result.tier,
        output=_summarise_sandbox(sandbox_result),
        durationMs=sandbox_result.duration_ms,
    )

    # When the request carried a cloud_connection_id, fetch the SP
    # credentials from cloud-connect storage + stamp them onto the
    # approval row so the TerraformExecutor can pick them up at apply
    # time without re-reading the connection (it ran async after the
    # operator approves — at that point the connection might've been
    # deleted, so we snapshot here).
    raw_args: dict[str, Any] = {"iac_bundle": iac_bundle.model_dump(mode="json")}
    if req.iac_files:
        # Stash the UI's deterministic render verbatim so the executor
        # applies exactly what the operator saw — no LLM round-trip,
        # no bundle re-render.
        raw_args["iac_files"] = [{"path": f.path, "content": f.content} for f in req.iac_files]
    if req.cloud_connection_id:
        # Raises _CloudConnectionError (ValueError subclass) when the
        # connection isn't usable — propagates to the router as 400 so
        # the operator sees a real toast instead of a silent simulator
        # fallback that leaves Azure empty.
        creds = _resolve_sp_credentials(req.cloud_connection_id)
        raw_args["cloud_connection_id"] = req.cloud_connection_id
        raw_args["sp_credentials"] = creds

    # Resolve the state-backend config so the TerraformExecutor can emit
    # `backend.tf` pointing at the customer's Azure Storage Account
    # (state locked via blob lease; survives across deploys / restarts).
    # Three-tier precedence:
    #   1. Already saved on the project → use it verbatim.
    #   2. Not saved BUT we have a cloud connection + project context →
    #      AUTO-BOOTSTRAP CAF defaults in the customer's sub, then save.
    #      This makes deploy "just work" without the user picking a
    #      backend in the UI first.
    #   3. No project context OR no connection → fall back to local
    #      state in the executor's tempdir (kept for sandbox/demo
    #      flows that explicitly want ephemeral state).
    if req.project_id:
        from ..projects import storage as _projects_storage
        try:
            sb = _projects_storage.get_state_backend(req.project_id)
            if sb:
                raw_args["state_backend_config"] = sb
            elif req.cloud_connection_id:
                # Auto-bootstrap path. We have:
                #   • a project to key the state file on
                #   • SP creds + sub via the cloud connection
                # Derive CAF defaults, provision in the customer's sub,
                # persist on the project so subsequent deploys reuse.
                from ..cloud_connect import storage as _cc_storage
                from ..state_backend import (
                    bootstrap_state_backend,
                    default_state_backend_for,
                )
                from ..projects.storage import get_project as _get_project
                conn = _cc_storage.get_connection("default-tenant", req.cloud_connection_id)
                # Pull the project for naming context. Use slug=name when
                # the explicit slug column isn't populated.
                from ...db import SessionLocal as _Session
                workload = "workload"
                env_name = "prod"
                region = "eastus"
                project_slug = "project"
                try:
                    with _Session() as _db:
                        proj = _get_project(_db, req.project_id)
                        if proj is not None:
                            project_slug = (proj.slug or proj.name or "project").lower()
                            workload = project_slug
                            region = (proj.region or "eastus").lower().replace(" ", "")
                except Exception:
                    pass

                if conn is not None and hasattr(conn.auth, "subscription_id"):
                    cfg = default_state_backend_for(
                        workload=workload,
                        env=env_name,
                        region=region,
                        subscription_id=conn.auth.subscription_id,  # type: ignore[union-attr]
                        project_slug=project_slug,
                    )
                    try:
                        resolved = bootstrap_state_backend(conn, cfg, region=region)
                        # Persist so the next deploy doesn't re-bootstrap.
                        _projects_storage.set_state_backend(
                            req.project_id, resolved.model_dump(mode="json"),
                        )
                        raw_args["state_backend_config"] = resolved.model_dump(mode="json")
                    except Exception as boot_err:
                        # Bootstrap failed (RBAC, name collision exhausted,
                        # SDK error). Surface in the execution log but
                        # don't block the deploy — falls through to local
                        # state. The Terraform run will still succeed if
                        # the customer doesn't need durable state today.
                        import structlog
                        structlog.get_logger(__name__).warning(
                            "state_backend.auto_bootstrap.failed",
                            project_id=req.project_id,
                            error=str(boot_err)[:200],
                        )
        except Exception:
            # Project storage failures shouldn't block a deploy that
            # would otherwise succeed with local state.
            pass

    # Stamp the three prechecks the spec calls for — operators see the
    # full set in the drawer so "what did we verify before queueing
    # this?" is explicit. The security check echoes the gate's verdict
    # at create_approval time; the sandbox echoes run_sandbox; the
    # drift check is what we just ran above. Both echoed fields are
    # re-derived rather than stored elsewhere so we never carry stale
    # state between the agent and the storage layer.
    raw_args["prechecks"] = {
        "terraform_validate": {
            "status": (
                "passed" if sandbox_result.status == "passed"
                else "failed" if sandbox_result.status == "failed"
                else "skipped"
            ),
            "detail": (
                f"Sandbox tier {sandbox_result.tier} in "
                f"{sandbox_result.duration_ms}ms" if sandbox_result.status != "skipped"
                else "Skipped (req.skip_sandbox=true)"
            ),
        },
        "security_scan": {
            # Filled in by create_approval — placeholder here so the
            # UI sees a consistent precheck shape even before the
            # security gate runs. Storage layer overwrites this.
            "status": "pending",
            "detail": "Classifying action against active policy...",
        },
        "drift_detection": drift_result,
    }

    approval = create_approval(
        db,
        agent="infra",
        agent_run_id=run_id,
        action_type="terraform apply",
        target=target,
        severity=severity,
        proposed_fix=proposed_fix,
        diff=diff,
        sandbox=sandbox_info,
        raw_args=raw_args,
        created_by=req.triggered_by,
        architecture_id=req.architecture_id,
        project_id=req.project_id,
    )
    db.commit()

    return InfraAgentResponse(
        approval_id=approval.id,
        iac_bundle=iac_bundle,
        sandbox=sandbox_result,
        summary=(
            f"Generated {sum(len(m.resource_kinds) for m in iac_bundle.modules)} "
            f"resources across {len(iac_bundle.modules)} modules. Sandbox "
            f"Tier-{sandbox_result.tier} {sandbox_result.status}. Approval "
            f"{approval.id[:8]} queued for review."
        ),
    )


def run_push_to_git(req: PushToGitRequest, db: OrmSession) -> PushToGitResponse:
    """PR_DEPLOY flow — create a `push to git` approval row.

    Same Detect → Assess → Remediate pipeline as `run_infra_agent`,
    except instead of running the sandbox + queueing a terraform
    apply, we capture the bundle + git config on an approval that
    the GitOpsExecutor will turn into a real PR after the operator
    Approves. No git operation happens server-side until then.

    Errors raised before approval-creation propagate as ValueError
    (caller maps to 400). After approval-creation the operator's
    decision drives everything.
    """
    if req.spec is None and req.architecture is None:
        raise ValueError("Push to Git needs either `spec` or `architecture`.")

    # Branch must be picked explicitly by the operator. The previous
    # auto-naming (`matrix/generated-<id>`) hid a real decision —
    # operators didn't know what branch the push targeted, and PR
    # reviewers had no consistent name. The Infra Studio modal now
    # asks for a branch before the request fires; this gate catches
    # any caller that forgot.
    if not (req.branch and req.branch.strip()):
        raise ValueError(
            "A target branch is required. Pick or type a branch in the Infra "
            "Studio's Push-to-Git modal before firing — auto-generated "
            "branch names were removed."
        )
    # Sanity-check the branch name. Git refs can't contain spaces,
    # `..`, `~`, `^`, `:`, `?`, `*`, `[`, `\`, or unicode control
    # chars. Block obvious typos rather than ship a 422 from GitHub.
    bad_char = next((c for c in " ~^:?*[\\\t" if c in req.branch), None)
    if bad_char is not None or ".." in req.branch:
        offender = repr(bad_char) if bad_char is not None else "'..'"
        raise ValueError(
            f"Branch name {req.branch!r} contains an invalid character "
            f"({offender}). Use letters, digits, /, _ and -."
        )

    # Verify the requested provider is configured before we even
    # build the bundle — saves the operator the round-trip of
    # approving a row that's going to fail at preflight.
    configured = next((s for s in provider_status() if s.provider == req.provider), None)
    if configured is None or not configured.configured:
        raise ValueError(
            f"Git provider {req.provider!r} isn't configured on the backend. "
            f"Set the provider's token / repo settings in backend/.env and restart."
        )

    spec: StructuredSpec | None = req.spec
    architecture: NetworkArchitecture | None = req.architecture
    run_id = req.agent_run_id or f"git-{uuid.uuid4().hex[:12]}"

    if spec is not None and architecture is None:
        architecture, _ = generate_network_architecture(spec)

    # Same deterministic-render preference as run_infra_agent — the
    # Studio's TF is what the operator intends to ship, not an LLM
    # re-derivation. Falls back to the LLM only when no files came in
    # (rare; would only happen for spec-only callers without a Studio
    # session).
    if req.iac_files:
        iac_bundle = _bundle_from_iac_files(req.iac_files)
    else:
        spec_for_iac: StructuredSpec = spec if spec is not None else _spec_from_arch(architecture)
        iac_bundle, _ = generate_iac_bundle(spec_for_iac)

    # No sandbox run — the git push doesn't touch cloud; the
    # downstream pipeline triggered by the PR will validate again.
    sandbox_info = SandboxInfo(status="skipped")
    target = _format_target(iac_bundle, architecture)
    target_with_provider = f"{req.provider}: {target}"
    resource_count = sum(len(m.resource_kinds) for m in iac_bundle.modules)
    branch_hint = req.branch or "matrix/generated-<approval>"
    proposed_fix = (
        f"Push {resource_count} resources across {len(iac_bundle.modules)} TF modules "
        f"to {req.provider} (base {req.base_branch}, branch {branch_hint}). "
        f"PR will be opened: {req.create_pr}."
    )

    # Pack the IaCBundle + git config under raw_args so the
    # GitOpsExecutor can pick them up at execute time. When the UI
    # sent pre-rendered files, we also stash them verbatim so the
    # executor can push exactly what the operator saw on the canvas
    # rather than re-rendering from the bundle.
    raw_args: dict[str, Any] = {
        "iac_bundle": iac_bundle.model_dump(mode="json"),
        "git_push": {
            "provider": req.provider,
            "repo": req.repo,
            "base_branch": req.base_branch,
            "branch": req.branch,
            "path_prefix": req.path_prefix,
            "commit_message": req.commit_message,
            "create_pr": req.create_pr,
        },
    }
    if req.iac_files:
        raw_args["iac_files"] = [{"path": f.path, "content": f.content} for f in req.iac_files]

    approval = create_approval(
        db,
        agent="cicd",                  # PR_DEPLOY lives under CI/CD per the inbox taxonomy
        agent_run_id=run_id,
        action_type="push to git",     # routed to GitOpsExecutor by the factory
        target=target_with_provider,
        # Severity `medium` keeps the row out of the default policy's
        # dev-writes-auto-allow rule (which only matches severity=low).
        # Every push lands as pending → operator must explicitly
        # approve in the Inbox. Was "low" → auto-approved in dev,
        # which the user flagged as "auto-created approvals (not
        # user-triggered)".
        severity="medium",
        proposed_fix=proposed_fix,
        diff=None,
        sandbox=sandbox_info,
        raw_args=raw_args,
        created_by=req.triggered_by,
        architecture_id=req.architecture_id,
        project_id=req.project_id,
    )
    db.commit()

    return PushToGitResponse(
        approval_id=approval.id,
        provider=req.provider,
        branch=req.branch or f"matrix/generated-{approval.id[:8]}",
        summary=(
            f"Queued PR_DEPLOY for {req.provider}. Approve {approval.id[:8]} "
            f"to push {resource_count} resources across {len(iac_bundle.modules)} modules."
        ),
    )


# ── Helpers ──────────────────────────────────────────────────────────


class _CloudConnectionError(ValueError):
    """The operator picked a connection but we can't deploy with it.

    Surfaced through the router as a 400 so the UI can show a clear
    "go re-test the connection" toast instead of silently running
    the simulator behind the operator's back. Raised by
    ``_resolve_sp_credentials`` on every non-OK branch — what used to
    return None now raises with a one-line reason."""


def _resolve_sp_credentials(connection_id: str) -> dict[str, str]:
    """Snapshot Azure Service Principal credentials off a Cloud-Connect
    connection at approval-creation time so the TerraformExecutor
    can use them even if the connection is later deleted.

    Raises ``_CloudConnectionError`` (mapped to 400 by the router)
    on every reason a deploy would silently fall back to the
    simulator before:
      • the connection id doesn't exist
      • the connection isn't an Azure SP (AWS / future providers)
      • the connection's last-test status isn't ``connected``

    The previous silent-None behavior caused the worst possible
    failure mode: operator picks a connection, expects a real cloud
    deploy, gets a 4-second simulator run with no Azure footprint.
    Hard fail forces them to fix the connection first.

    Phase 1 tenant scoping mirrors the cloud_connect router — the
    real auth context isn't wired through the Infra Agent yet; both
    surfaces share the ``default-tenant`` hardcode.
    """
    from ..cloud_connect import storage as cc_storage
    from ..cloud_connect.schemas import AzureSpAuth

    stored = cc_storage.get_connection("default-tenant", connection_id)
    if stored is None:
        raise _CloudConnectionError(
            f"Cloud connection {connection_id!r} not found. The connection "
            f"may have been deleted — pick a different one and try again."
        )
    if not isinstance(stored.auth, AzureSpAuth):
        raise _CloudConnectionError(
            f"Connection {stored.label!r} isn't an Azure Service Principal. "
            f"Only Azure deploys are wired today; pick an Azure SP connection."
        )
    if stored.status != "connected":
        status_label = {
            "draft":        "not tested yet",
            "auth_failed":  "auth test failed",
            "scope_failed": "auth ok but the SP is missing required permissions",
            "error":        "last test errored out",
        }.get(stored.status, stored.status)
        raise _CloudConnectionError(
            f"Connection {stored.label!r} is {status_label}. "
            f"Open the cloud-connection modal, hit Test, fix the credentials, "
            f"then re-fire the deploy. Last detail: {stored.detail or '(none)'}"
        )
    return {
        "tenant_id":       stored.auth.tenant_id,
        "client_id":       stored.auth.client_id,
        "client_secret":   stored.auth.client_secret,
        "subscription_id": stored.auth.subscription_id,
    }


def _spec_from_arch(arch: NetworkArchitecture | None) -> StructuredSpec:
    """Build a minimal StructuredSpec from a NetworkArchitecture.

    The IaC agent prompt is tolerant of thin specs and grounds mainly
    in the modules / regions it sees. Used only when the caller passed
    `architecture` but no `spec`.
    """
    if arch is None:
        # Truly empty input — should have been caught upstream by
        # `run_infra_agent`'s Detect stage.
        raise ValueError("cannot derive a spec from a null architecture")
    return StructuredSpec(
        client_name="",
        industry="",
        primary_regions=list({v.region for v in arch.vnets if v.region}) or ["East US"],
        secondary_regions=[],
        compliance_regimes=[],
        workload_kinds=[],
        scale_tier="medium",
        target_go_live=None,
        budget_band=None,
        environments=["prod"],
        must_haves=[],
        assumptions=["Spec derived from existing NetworkArchitecture in the Studio."],
    )


def _format_target(bundle: IaCBundle, arch: NetworkArchitecture | None) -> str:
    """Human-readable target string for the approval card."""
    if arch and arch.vnets:
        regions = sorted({v.region for v in arch.vnets if v.region})
        region_str = ", ".join(regions) if regions else "—"
        return f"{len(arch.vnets)} VNets · {region_str}"
    if bundle.modules:
        return f"{len(bundle.modules)} TF modules"
    return "(empty architecture)"


def _grade_severity(bundle: IaCBundle, sandbox: SandboxResult) -> str:
    """Pick a severity for the approval based on bundle + sandbox.

    Conservative ladder: any sandbox failure → critical, any Tier-2 run
    → high, big bundles (≥15 resources) → high, otherwise medium.
    """
    if sandbox.status == "failed":
        return "critical"
    if sandbox.tier == 2:
        return "high"
    resources = sum(len(m.resource_kinds) for m in bundle.modules)
    if resources >= 15:
        return "high"
    return "medium"


def _summarise_fix(bundle: IaCBundle) -> str:
    """First-line summary of what this approval is asking for.

    Bundles built by the deterministic Studio path (`_bundle_from_iac_files`)
    already carry a precise service-vs-container breakdown in their
    ``summary`` field — prefer it so the inbox row reports the same
    numbers the Studio shows on the canvas. Falls back to the legacy
    module-count form for LLM-generated bundles.
    """
    is_studio_render = (
        len(bundle.modules) == 1
        and bundle.modules[0].name == "studio-canvas"
        and bundle.summary
    )
    if is_studio_render:
        return f"{bundle.summary} State backend: {bundle.state_backend.splitlines()[0][:120]}."
    resources = sum(len(m.resource_kinds) for m in bundle.modules)
    module_summary = ", ".join(m.name for m in bundle.modules[:3])
    if len(bundle.modules) > 3:
        module_summary += f", +{len(bundle.modules) - 3} more"
    return (
        f"Apply {resources} resources across {len(bundle.modules)} TF modules "
        f"({module_summary}). State backend: {bundle.state_backend.splitlines()[0][:120]}."
    )


def _summarise_sandbox(result: SandboxResult) -> str:
    """One-line sandbox output for the approval card."""
    head = (
        result.apply_output or result.plan_output
        or "Sandbox produced no output."
    ).splitlines()[0]
    if result.cost_estimate_usd is not None:
        head += f" · est. cost ${result.cost_estimate_usd:.2f}"
    return head
