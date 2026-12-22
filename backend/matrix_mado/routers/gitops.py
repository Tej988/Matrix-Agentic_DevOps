"""Git connector HTTP surface — mounted under /api/gitops.

    GET  /api/gitops/providers   → which providers are configured (server-side tokens)
    POST /api/gitops/push        → commit generated files to a new branch + open a PR/MR
    POST /api/gitops/configure   → paste provider creds without restarting uvicorn

The push is intended to run AFTER the Code Quality checks pass (the UI gates on
the scan; `force` bypasses). Tokens never leave the server. A provider that
isn't configured returns ok=false + configured=false with a setup hint, never a 500.

The `configure` endpoint writes to an in-memory override layer so the
operator can paste a GitHub token from the Architecture Studio "Push to
Repo" modal — no restart required. Overrides live until the process
recycles; .env stays authoritative for prod.
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException

from ..modules.gitops.providers import list_branches, provider_status, set_runtime_overrides
from ..modules.gitops.providers import push as do_push
from ..modules.gitops.schemas import (
    BranchList,
    ConfigureProviderRequest,
    ProviderStatus,
    PushRequest,
    PushResult,
)

router = APIRouter(prefix="/api/gitops", tags=["gitops"])


@router.get("/providers", response_model=list[ProviderStatus])
def get_providers() -> list[ProviderStatus]:
    return provider_status()


@router.post("/push", response_model=PushResult)
def post_push(req: PushRequest) -> PushResult:
    return do_push(req)


@router.get("/branches", response_model=BranchList)
def get_branches(provider: str) -> BranchList:
    """List existing branch names on the configured repo for `provider`.

    Powers Infra Studio's BranchPickerModal — operators see a real
    dropdown of branches (default branch starred) instead of typing
    blindly. When the provider isn't configured (or the live fetch
    fails), returns ok=False with an empty list so the UI can fall
    back to free-text entry. Provider must be one of github |
    azure_devops; others return 400.
    """
    p = (provider or "").strip().lower()
    if p not in {"github", "azure_devops"}:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported provider {provider!r}. Valid: github, azure_devops.",
        )
    # Surface "not configured" as a friendly empty list so the UI can
    # render a "Connect provider first" CTA without a 500.
    status = next((s for s in provider_status() if s.provider == p), None)
    if status is None or not status.configured:
        return BranchList(
            ok=False, provider=p, branches=[], default_branch="main",
            detail=f"{p} isn't configured — paste creds via the Connect modal first.",
        )
    ok, branches, default = list_branches(p)
    return BranchList(
        ok=ok, provider=p, branches=branches, default_branch=default,
        detail="" if ok else "Couldn't fetch branches — check the PAT scopes (Code: read).",
    )


@router.post("/configure", response_model=list[ProviderStatus])
def post_configure(req: ConfigureProviderRequest) -> list[ProviderStatus]:
    """Paste provider creds into the runtime override layer.

    Returns the refreshed provider_status list so the UI can render
    the new configured/not-configured state without a second
    round-trip. Empty-string fields *clear* the override (revert to
    .env). At least one non-empty field is required; an all-null
    body is a 400.
    """
    # Convert "None" to absent — set_runtime_overrides treats "" as
    # "clear this key", so we can't conflate the two.
    payload = req.model_dump(exclude_none=True, exclude={"provider"})
    if not payload:
        raise HTTPException(
            status_code=400,
            detail="At least one credential field must be set (token, owner, repo, ...).",
        )
    try:
        set_runtime_overrides(req.provider, **payload)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    return provider_status()
