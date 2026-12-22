"""Wire models for the Git connector API."""
from __future__ import annotations

from pydantic import BaseModel, Field


class GitFile(BaseModel):
    path: str
    content: str


class PushRequest(BaseModel):
    provider: str = Field(..., description="github | gitlab | bitbucket | azure_devops")
    files: list[GitFile] = Field(..., min_length=1)
    repo: str = Field(default="", description="Override the configured repo (optional)")
    branch: str = Field(default="", description="Target branch (default: auto matrix/generated-<ts>)")
    base_branch: str = Field(default="main", description="Branch to fork from / PR into")
    path_prefix: str = Field(default="infra", description="Folder the files are committed under")
    commit_message: str = Field(default="chore(matrix): generated infrastructure")
    create_pr: bool = Field(default=True)
    force: bool = Field(default=False, description="Bypass the quality gate (not recommended)")


class PushResult(BaseModel):
    ok: bool
    provider: str
    configured: bool
    branch: str = ""
    commit_url: str = ""
    pr_url: str = ""
    detail: str = ""


class ProviderStatus(BaseModel):
    provider: str
    label: str
    configured: bool
    target: str = ""


class BranchList(BaseModel):
    """Response for GET /api/gitops/branches?provider=…

    ``ok=False`` means the configured creds couldn't fetch branches
    (most commonly: provider not configured, PAT expired, repo gone).
    The caller surfaces ``detail`` so the operator knows why and the
    UI can fall back to free-text entry without breaking.
    """

    ok: bool
    provider: str
    branches: list[str] = Field(default_factory=list)
    default_branch: str = "main"
    detail: str = ""


class ConfigureProviderRequest(BaseModel):
    """Body for POST /api/gitops/configure.

    Pastes the provider's creds into the runtime override layer so the
    operator can push to a repo without restarting uvicorn. Empty
    strings clear an existing override (reverts to .env). At least one
    field must be set; the route refuses an empty body.

    Field names match the kwargs that ``set_runtime_overrides`` accepts
    for that provider (token/owner/repo for github, etc.).
    """

    provider: str = Field(..., description="github | gitlab | bitbucket | azure_devops")
    # GitHub
    token: str | None = None
    owner: str | None = None
    repo: str | None = None
    # GitLab (shares token/repo above for the token + project)
    project: str | None = None
    url: str | None = None
    # Bitbucket
    user: str | None = None
    app_password: str | None = None
    workspace: str | None = None
    # Azure DevOps
    org_url: str | None = None
    pat: str | None = None
