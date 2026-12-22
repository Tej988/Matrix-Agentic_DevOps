"""Infra Agent request / response schemas."""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from ..agents.schemas import IaCBundle, NetworkArchitecture, StructuredSpec
from .sandbox.tier_map import SandboxTier


class IacFile(BaseModel):
    """One pre-rendered TF file the UI deterministic renderer emitted.

    When the caller supplies these, the Infra Agent skips the LLM-driven
    `generate_iac_bundle` round-trip and packages the files into the
    approval directly. This is the *correct* path whenever the user
    designed the architecture in the Studio — the Studio's
    `generateTerraformFiles()` is the source of truth, not an LLM
    re-derivation from a thin spec.
    """

    path: str
    content: str


class InfraAgentRequest(BaseModel):
    """Trigger an Infra Agent run.

    The caller supplies either:
      - a `spec` (StructuredSpec from the intent agent), and we derive
        a fresh NetworkArchitecture inside the agent, OR
      - an `architecture` (NetworkArchitecture from the Studio), and we
        skip the assess step's architecture-generation phase.

    At least one of `spec` / `architecture` is required.
    """

    spec: StructuredSpec | None = None
    architecture: NetworkArchitecture | None = None
    # Tag for the agent run — used as the approval's `agent_run_id`.
    agent_run_id: str | None = None
    # Toggle: skip the sandbox entirely (escape hatch for dev / dry-run).
    skip_sandbox: bool = False
    # Cloud-Connect connection id — when set, the TerraformExecutor
    # picks up SP credentials from this connection instead of the
    # backend's default sandbox subscription. Required for any deploy
    # that should hit a customer's real Azure tenant.
    cloud_connection_id: str | None = None
    # Deployment cross-refs — let the resulting approval link back to
    # the architecture + project that triggered it so the Deployments
    # view + Project deploy timeline can show "this came from X". The
    # backend doesn't enforce existence; it only stamps these onto the
    # approval row for the UI to use.
    architecture_id: str | None = None
    project_id: str | None = None
    # Trigger actor — typically the user's email when the deploy was
    # fired from the UI. Falls back to "agent:infra" when absent.
    triggered_by: str | None = None
    # Pre-rendered Terraform files from the UI's deterministic renderer
    # (Studio → `generateTerraformFiles`). When supplied, the agent
    # skips the LLM-driven IaC composition path — the Studio is the
    # source of truth for what the user actually designed, including
    # public-mode (no VNet) architectures the LLM would otherwise
    # default away from. Optional for backward compatibility with
    # demo callers that don't have a Studio session.
    iac_files: list[IacFile] | None = None


class SandboxResult(BaseModel):
    """Outcome of the Verify stage."""

    tier: SandboxTier
    status: Literal["passed", "failed", "skipped"]
    plan_output: str | None = None
    apply_output: str | None = None
    destroy_output: str | None = None
    duration_ms: int = Field(default=0, ge=0)
    cost_estimate_usd: float | None = None


class InfraAgentResponse(BaseModel):
    """What the router hands back to the UI.

    The caller's next step is usually to navigate to
    `/approvals?focus=<approval_id>` so the user can review.
    """

    approval_id: str
    iac_bundle: IaCBundle
    sandbox: SandboxResult
    summary: str


class PushToGitRequest(BaseModel):
    """Trigger a PR_DEPLOY flow — render an IaCBundle to TF files,
    push them to a configured Git provider on a fresh branch, and
    open a PR. The route creates an approval with action_type
    `push to git`; the executor only runs after the operator
    Approves in the Inbox.

    The bundle source is either (a) the in-progress architecture
    sent inline (same shape as the Infra Agent /run endpoint), or
    (b) a project-relative pointer that lets the backend rebuild
    the bundle from saved state. (b) is future work; (a) ships now.
    """

    spec: StructuredSpec | None = None
    architecture: NetworkArchitecture | None = None
    # Same cross-refs as InfraAgentRequest so the resulting approval
    # appears in the Deployments view linked to a project + arch.
    architecture_id: str | None = None
    project_id: str | None = None
    triggered_by: str | None = None
    agent_run_id: str | None = None

    # Git push options. Provider must match a configured connector
    # under /api/gitops/providers (github / gitlab / bitbucket /
    # azure_devops). Branch defaults to `matrix/generated-<id>` keyed
    # off the approval id; base defaults to `main`.
    provider: Literal["github", "gitlab", "bitbucket", "azure_devops"] = "github"
    repo: str = ""              # leave empty to use the env-configured repo
    base_branch: str = "main"
    branch: str = ""            # leave empty for auto matrix/generated-<id>
    path_prefix: str = "infra"
    commit_message: str = "chore(matrix): generated infrastructure"
    create_pr: bool = True
    # Pre-rendered TF files from the Studio. Same semantics as
    # InfraAgentRequest.iac_files — when supplied, skip the LLM round-
    # trip and push exactly what the user designed.
    iac_files: list[IacFile] | None = None


class PushToGitResponse(BaseModel):
    """What the router returns after creating a PR_DEPLOY approval.

    The actual push runs only after the operator approves the row in
    the Inbox. The UI's next step is to navigate to
    `/approvals?focus=<approval_id>`.
    """

    approval_id: str
    provider: str
    branch: str
    summary: str
