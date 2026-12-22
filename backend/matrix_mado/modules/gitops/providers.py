"""Git provider connectors — commit generated files to a new branch + open a PR.

Each provider implements `push()` against its REST API using only the stdlib
(urllib). Tokens come from settings (env) OR from a runtime override the
operator pastes via POST /api/gitops/configure. All four put files under a
folder prefix on a fresh branch off the base branch, so paths are new (clean
adds) and the base history is preserved for a reviewable PR/MR.

The runtime-override layer was added so users can paste a GitHub token from
the Architecture Studio's "Push to Repo" modal without restarting the
uvicorn process. Overrides live in-memory only (lost on restart) by design —
the .env path is still authoritative for prod deploys, the override is a
demo / single-user convenience.
"""
from __future__ import annotations

import base64
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass

import structlog

from ...settings import settings
from .schemas import GitFile, ProviderStatus, PushResult


log: structlog.stdlib.BoundLogger = structlog.get_logger()


# ── Provider field mappings ─────────────────────────────────────────
#
# Maps the public configure-request field name → the underlying
# settings attribute the provider helpers read from. Same shape as
# the old in-memory layer; just lifted out so set_runtime_overrides
# and the DB-row reader can both reference it.
_PROVIDER_FIELD_MAP: dict[str, dict[str, str]] = {
    "github": {
        "token": "github_token",
        "owner": "github_owner",
        "repo":  "github_repo",
    },
    "gitlab": {
        "token":   "gitlab_token",
        "project": "gitlab_project",
        "url":     "gitlab_url",
    },
    "bitbucket": {
        "user":         "bitbucket_user",
        "app_password": "bitbucket_app_password",
        "workspace":    "bitbucket_workspace",
        "repo":         "bitbucket_repo",
    },
    "azure_devops": {
        "org_url": "ado_org_url",
        "project": "ado_project",
        "repo":    "ado_repo",
        "pat":     "ado_pat",
    },
}
# Setting attrs that carry SECRETS (encrypted at rest). Everything
# else lives in the row's `config_json` as plaintext.
_SECRET_SETTING_ATTRS = frozenset({
    "github_token",
    "gitlab_token",
    "bitbucket_app_password",
    "ado_pat",
})
# Single-row scope per provider (no real auth yet). Mirrors the
# default-tenant hardcode used by cloud_connect.
_DEFAULT_TENANT = "default-tenant"


def _load_runtime_overrides() -> dict[str, str]:
    """Read every row from `git_provider_configs` and project them
    back to the {settings_attr → value} shape `_setting()` consumes.

    Decrypts the encrypted_secret column lazily (only when the row
    has a non-empty token field for that provider). Empty result =
    no overrides → settings.py / .env wins, preserving the pre-DB
    behavior.
    """
    from ...core.secrets import decrypt
    from ...db import SessionLocal
    from ...db.models import GitProviderConfig as GitProviderConfigRow
    from sqlalchemy import select

    out: dict[str, str] = {}
    try:
        with SessionLocal() as db:
            stmt = select(GitProviderConfigRow).where(GitProviderConfigRow.tenant_id == _DEFAULT_TENANT)
            for row in db.execute(stmt).scalars():
                field_map = _PROVIDER_FIELD_MAP.get(row.provider, {})
                cfg = row.config_json if isinstance(row.config_json, dict) else {}
                for incoming_key, setting_attr in field_map.items():
                    if setting_attr in _SECRET_SETTING_ATTRS:
                        # Secret lives in encrypted_secret, not config_json.
                        # All providers store exactly ONE secret per row, so
                        # if this is the secret field we decrypt the whole
                        # blob once.
                        if row.encrypted_secret:
                            decrypted = decrypt(row.encrypted_secret)
                            if decrypted:
                                out[setting_attr] = decrypted
                    else:
                        val = cfg.get(setting_attr) or cfg.get(incoming_key)
                        if isinstance(val, str) and val:
                            out[setting_attr] = val
    except Exception as e:
        # DB not migrated yet, or some other transient issue. Don't
        # break the provider helpers — fall through to .env config.
        log.warning("gitops.load_overrides.failed", error=str(e)[:200])
    return out


def _setting(name: str) -> str:
    """Read a gitops setting, preferring the DB-backed runtime override.

    Lookup order: DB row → settings attribute → empty string.
    Used by every provider helper instead of `settings.<name>` directly
    so the configure endpoint can pivot tokens without a restart.

    The DB lookup happens on every call (no caching). Costs are tiny
    (single PK fetch on a < 4-row table) and we avoid the cache-
    invalidation problem when set_runtime_overrides updates a row.
    """
    overrides = _load_runtime_overrides()
    if name in overrides:
        return overrides[name]
    return getattr(settings, name, "") or ""


def set_runtime_overrides(provider: str, **fields: str) -> None:
    """Persist operator-supplied creds to `git_provider_configs`.

    Provider → settings-attribute mapping mirrors `settings.py`.
    Secrets (PATs / app passwords) go into the encrypted_secret column
    via Fernet; everything else lands in `config_json` as plaintext.
    Empty string values clear the override (revert to the .env value).

    Idempotent per (tenant_id, provider): a second call merges into
    the existing row rather than creating duplicates.
    """
    from ...core.secrets import encrypt
    from ...db import SessionLocal
    from ...db.models import GitProviderConfig as GitProviderConfigRow
    from sqlalchemy import select

    setting_keys = _PROVIDER_FIELD_MAP.get(provider)
    if setting_keys is None:
        raise ValueError(f"Unknown gitops provider: {provider!r}")

    with SessionLocal() as db:
        stmt = (
            select(GitProviderConfigRow)
            .where(GitProviderConfigRow.tenant_id == _DEFAULT_TENANT)
            .where(GitProviderConfigRow.provider == provider)
        )
        row = db.execute(stmt).scalar_one_or_none()
        if row is None:
            row = GitProviderConfigRow(
                tenant_id=_DEFAULT_TENANT,
                provider=provider,
                encrypted_secret="",
                config_json={},
            )
            db.add(row)

        current_config = dict(row.config_json or {})
        new_secret: str | None = None        # None = leave unchanged
        for incoming_key, value in fields.items():
            setting_attr = setting_keys.get(incoming_key)
            if setting_attr is None:
                continue
            if setting_attr in _SECRET_SETTING_ATTRS:
                # Empty string = clear the secret. Otherwise re-encrypt.
                new_secret = "" if value == "" else encrypt(value)
            else:
                if value == "":
                    current_config.pop(setting_attr, None)
                else:
                    current_config[setting_attr] = value
        row.config_json = current_config
        if new_secret is not None:
            row.encrypted_secret = new_secret
        db.commit()
    log.info("gitops.runtime_overrides.updated", provider=provider, keys=sorted(fields.keys()))


@dataclass
class _Resp:
    status: int
    body: dict


def _http(method: str, url: str, headers: dict[str, str], payload: dict | None = None) -> _Resp:
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={"Accept": "application/json", **headers})
    if data is not None and "Content-Type" not in req.headers:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            raw = r.read().decode() or "{}"
            return _Resp(r.status, json.loads(raw) if raw.strip().startswith(("{", "[")) else {"raw": raw})
    except urllib.error.HTTPError as e:
        raw = e.read().decode(errors="replace")
        try:
            body = json.loads(raw)
        except Exception:
            body = {"message": raw[:300]}
        return _Resp(e.code, body)


def _branch_name(custom: str) -> str:
    return custom.strip() or f"matrix/generated-{int(time.time())}"


def _prefixed(files: list[GitFile], prefix: str) -> list[tuple[str, str]]:
    p = prefix.strip("/")
    return [((p + "/" + f.path) if p else f.path, f.content) for f in files]


# ── GitHub (Git Data API → single commit) ──────────────────────────────────
def _github_push(files, repo, branch, base, prefix, message, create_pr) -> PushResult:
    owner = _setting("github_owner")
    repo = repo or _setting("github_repo")
    tok = _setting("github_token")
    if not (owner and repo and tok):
        return PushResult(ok=False, provider="github", configured=False, detail="Set GITHUB_TOKEN, GITHUB_OWNER, GITHUB_REPO in backend/.env (or paste them via the in-product GitHub modal).")
    api = f"https://api.github.com/repos/{owner}/{repo}"
    h = {"Authorization": f"Bearer {tok}", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "matrix-mado"}

    base_ref = _http("GET", f"{api}/git/ref/heads/{base}", h)
    if base_ref.status >= 400:
        return PushResult(ok=False, provider="github", configured=True, detail=f"base branch '{base}' not found: {base_ref.body.get('message')}")
    base_sha = base_ref.body["object"]["sha"]
    base_commit = _http("GET", f"{api}/git/commits/{base_sha}", h)
    base_tree = base_commit.body["tree"]["sha"]

    tree_items = []
    for path, content in _prefixed(files, prefix):
        blob = _http("POST", f"{api}/git/blobs", h, {"content": content, "encoding": "utf-8"})
        if blob.status >= 400:
            return PushResult(ok=False, provider="github", configured=True, detail=f"blob create failed: {blob.body.get('message')}")
        tree_items.append({"path": path, "mode": "100644", "type": "blob", "sha": blob.body["sha"]})

    tree = _http("POST", f"{api}/git/trees", h, {"base_tree": base_tree, "tree": tree_items})
    commit = _http("POST", f"{api}/git/commits", h, {"message": message, "tree": tree.body["sha"], "parents": [base_sha]})
    if commit.status >= 400:
        return PushResult(ok=False, provider="github", configured=True, detail=f"commit failed: {commit.body.get('message')}")
    new_sha = commit.body["sha"]
    ref = _http("POST", f"{api}/git/refs", h, {"ref": f"refs/heads/{branch}", "sha": new_sha})
    if ref.status >= 400:
        return PushResult(ok=False, provider="github", configured=True, detail=f"branch create failed: {ref.body.get('message')}")

    pr_url = ""
    if create_pr:
        pr = _http("POST", f"{api}/pulls", h, {"title": message, "head": branch, "base": base, "body": "Generated by MATRIX after quality checks."})
        pr_url = pr.body.get("html_url", "") if pr.status < 400 else ""
    return PushResult(ok=True, provider="github", configured=True, branch=branch,
                      commit_url=f"https://github.com/{owner}/{repo}/commit/{new_sha}", pr_url=pr_url, detail="Pushed to GitHub.")


# ── GitLab (Commits API → single commit with actions) ───────────────────────
def _gitlab_push(files, repo, branch, base, prefix, message, create_pr) -> PushResult:
    tok = _setting("gitlab_token")
    project = repo or _setting("gitlab_project")
    if not (tok and project):
        return PushResult(ok=False, provider="gitlab", configured=False, detail="Set GITLAB_TOKEN and GITLAB_PROJECT in backend/.env")
    pid = urllib.parse.quote(project, safe="")
    api = f"{_setting('gitlab_url').rstrip('/')}/api/v4/projects/{pid}"
    h = {"PRIVATE-TOKEN": tok}
    actions = [{"action": "create", "file_path": path, "content": content} for path, content in _prefixed(files, prefix)]
    commit = _http("POST", f"{api}/repository/commits", h, {"branch": branch, "start_branch": base, "commit_message": message, "actions": actions})
    if commit.status >= 400:
        return PushResult(ok=False, provider="gitlab", configured=True, detail=f"commit failed: {commit.body.get('message')}")
    web = commit.body.get("web_url", "")
    pr_url = ""
    if create_pr:
        mr = _http("POST", f"{api}/merge_requests", h, {"source_branch": branch, "target_branch": base, "title": message})
        pr_url = mr.body.get("web_url", "") if mr.status < 400 else ""
    return PushResult(ok=True, provider="gitlab", configured=True, branch=branch, commit_url=web, pr_url=pr_url, detail="Pushed to GitLab.")


# ── Bitbucket (Source API → single commit) ──────────────────────────────────
def _bitbucket_push(files, repo, branch, base, prefix, message, create_pr) -> PushResult:
    user = _setting("bitbucket_user")
    pw = _setting("bitbucket_app_password")
    ws = _setting("bitbucket_workspace")
    repo = repo or _setting("bitbucket_repo")
    if not (user and pw and ws and repo):
        return PushResult(ok=False, provider="bitbucket", configured=False, detail="Set BITBUCKET_USER, BITBUCKET_APP_PASSWORD, BITBUCKET_WORKSPACE, BITBUCKET_REPO")
    api = f"https://api.bitbucket.org/2.0/repositories/{ws}/{repo}"
    auth = base64.b64encode(f"{user}:{pw}".encode()).decode()
    # Bitbucket's src endpoint takes form-encoded file fields + branch/message.
    form: list[tuple[str, str]] = [("branch", branch), ("message", message)]
    for path, content in _prefixed(files, prefix):
        form.append((path, content))
    data = urllib.parse.urlencode(form).encode()
    req = urllib.request.Request(f"{api}/src", data=data, method="POST",
                                 headers={"Authorization": f"Basic {auth}", "Content-Type": "application/x-www-form-urlencoded"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            _ = r.read()
    except urllib.error.HTTPError as e:
        return PushResult(ok=False, provider="bitbucket", configured=True, detail=f"commit failed: {e.read().decode(errors='replace')[:200]}")
    pr_url = ""
    if create_pr:
        pr = _http("POST", f"{api}/pullrequests", {"Authorization": f"Basic {auth}"},
                   {"title": message, "source": {"branch": {"name": branch}}, "destination": {"branch": {"name": base}}})
        pr_url = pr.body.get("links", {}).get("html", {}).get("href", "") if pr.status < 400 else ""
    return PushResult(ok=True, provider="bitbucket", configured=True, branch=branch,
                      commit_url=f"https://bitbucket.org/{ws}/{repo}/branch/{branch}", pr_url=pr_url, detail="Pushed to Bitbucket.")


# ── Azure DevOps (Pushes API) ───────────────────────────────────────────────
def _ado_push(files, repo, branch, base, prefix, message, create_pr) -> PushResult:
    org = _setting("ado_org_url").rstrip("/")
    project = _setting("ado_project")
    repo = repo or _setting("ado_repo")
    pat = _setting("ado_pat")
    if not (org and project and repo and pat):
        return PushResult(ok=False, provider="azure_devops", configured=False, detail="Set AZURE_DEVOPS_ORG_URL, AZURE_DEVOPS_PROJECT, AZURE_DEVOPS_REPO, AZURE_DEVOPS_PAT")
    api = f"{org}/{urllib.parse.quote(project)}/_apis/git/repositories/{urllib.parse.quote(repo)}"
    auth = base64.b64encode(f":{pat}".encode()).decode()
    h = {"Authorization": f"Basic {auth}"}
    refs = _http("GET", f"{api}/refs?filter=heads/{base}&api-version=7.1", h)
    items = refs.body.get("value", []) if refs.status < 400 else []
    old = items[0]["objectId"] if items else "0000000000000000000000000000000000000000"
    changes = [{"changeType": "add", "item": {"path": "/" + path}, "newContent": {"content": content, "contentType": "rawtext"}}
               for path, content in _prefixed(files, prefix)]
    body = {"refUpdates": [{"name": f"refs/heads/{branch}", "oldObjectId": old}],
            "commits": [{"comment": message, "changes": changes}]}
    push = _http("POST", f"{api}/pushes?api-version=7.1", h, body)
    if push.status >= 400:
        return PushResult(ok=False, provider="azure_devops", configured=True, detail=f"push failed: {push.body.get('message', push.body)}")
    commit_id = (push.body.get("commits") or [{}])[0].get("commitId", "")
    pr_url = ""
    if create_pr and items:
        pr = _http("POST", f"{api}/pullrequests?api-version=7.1", h,
                   {"sourceRefName": f"refs/heads/{branch}", "targetRefName": f"refs/heads/{base}", "title": message,
                    "description": "Generated by MATRIX after quality checks."})
        if pr.status < 400:
            pr_url = f"{org}/{urllib.parse.quote(project)}/_git/{urllib.parse.quote(repo)}/pullrequest/{pr.body.get('pullRequestId', '')}"
    return PushResult(ok=True, provider="azure_devops", configured=True, branch=branch,
                      commit_url=f"{org}/{urllib.parse.quote(project)}/_git/{urllib.parse.quote(repo)}/commit/{commit_id}",
                      pr_url=pr_url, detail="Pushed to Azure DevOps.")


_PROVIDERS = {
    "github": _github_push,
    "gitlab": _gitlab_push,
    "bitbucket": _bitbucket_push,
    "azure_devops": _ado_push,
}


def push(req) -> PushResult:
    fn = _PROVIDERS.get(req.provider)
    if fn is None:
        return PushResult(ok=False, provider=req.provider, configured=False, detail=f"Unknown provider. Valid: {sorted(_PROVIDERS)}")
    branch = _branch_name(req.branch)
    try:
        return fn(req.files, req.repo, branch, req.base_branch, req.path_prefix, req.commit_message, req.create_pr)
    except Exception as e:
        log.warning("gitops.push.failed", provider=req.provider, error=str(e)[:200])
        return PushResult(ok=False, provider=req.provider, configured=True, detail=f"push error: {str(e)[:200]}")


def list_branches(provider: str) -> tuple[bool, list[str], str]:
    """Fetch existing branch names from the configured provider's repo.

    Returns ``(ok, branches, default_branch)``. On any auth / HTTP
    failure returns ``(False, [], "main")`` and the caller surfaces the
    detail via a separate provider_status check.

    Powers the Infra Studio's BranchPickerModal — operators pick from
    real branches instead of typing a name blindly.
    """
    provider = (provider or "").lower()
    try:
        if provider == "github":
            owner, repo, tok = _setting("github_owner"), _setting("github_repo"), _setting("github_token")
            if not (owner and repo and tok):
                return (False, [], "main")
            api = f"https://api.github.com/repos/{owner}/{repo}"
            h = {"Authorization": f"Bearer {tok}", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "matrix-mado"}
            # Repo metadata first — gives us the default branch name.
            meta = _http("GET", api, h)
            default = "main"
            if meta.status < 400 and isinstance(meta.body, dict):
                default = meta.body.get("default_branch") or "main"
            # GitHub paginates branches at 30/page; for a demo a single
            # page is enough. Bump per_page to cap at 100.
            res = _http("GET", f"{api}/branches?per_page=100", h)
            if res.status >= 400:
                return (False, [], default)
            names: list[str] = []
            raw = res.body if isinstance(res.body, list) else res.body.get("raw", [])
            if isinstance(raw, list):
                for row in raw:
                    if isinstance(row, dict) and row.get("name"):
                        names.append(str(row["name"]))
            return (True, names, default)
        if provider == "azure_devops":
            org = _setting("ado_org_url").rstrip("/")
            project = _setting("ado_project")
            repo = _setting("ado_repo")
            pat = _setting("ado_pat")
            if not (org and project and repo and pat):
                return (False, [], "main")
            api = f"{org}/{urllib.parse.quote(project)}/_apis/git/repositories/{urllib.parse.quote(repo)}"
            auth = base64.b64encode(f":{pat}".encode()).decode()
            h = {"Authorization": f"Basic {auth}"}
            # Pull the repo's default branch from /repositories/{id}.
            meta = _http("GET", f"{api}?api-version=7.1", h)
            default = "main"
            if meta.status < 400 and isinstance(meta.body, dict):
                ref = meta.body.get("defaultBranch") or ""
                if isinstance(ref, str) and ref.startswith("refs/heads/"):
                    default = ref[len("refs/heads/"):]
            res = _http("GET", f"{api}/refs?filter=heads/&api-version=7.1", h)
            if res.status >= 400:
                return (False, [], default)
            value = res.body.get("value", []) if isinstance(res.body, dict) else []
            names = []
            for row in value:
                if not isinstance(row, dict):
                    continue
                name = row.get("name") or ""
                if isinstance(name, str) and name.startswith("refs/heads/"):
                    names.append(name[len("refs/heads/"):])
            return (True, names, default)
    except Exception as e:  # pragma: no cover — defensive
        log.warning("gitops.list_branches.failed", provider=provider, error=str(e)[:200])
    return (False, [], "main")


def provider_status() -> list[ProviderStatus]:
    gh_token, gh_owner, gh_repo = _setting("github_token"), _setting("github_owner"), _setting("github_repo")
    gl_token, gl_proj = _setting("gitlab_token"), _setting("gitlab_project")
    bb_pw, bb_ws, bb_repo = _setting("bitbucket_app_password"), _setting("bitbucket_workspace"), _setting("bitbucket_repo")
    ado_org, ado_proj, ado_repo, ado_pat = (
        _setting("ado_org_url"), _setting("ado_project"), _setting("ado_repo"), _setting("ado_pat"),
    )
    return [
        ProviderStatus(provider="github", label="GitHub",
                       configured=bool(gh_token and gh_owner and gh_repo),
                       target=f"{gh_owner}/{gh_repo}" if gh_owner else ""),
        ProviderStatus(provider="gitlab", label="GitLab",
                       configured=bool(gl_token and gl_proj), target=gl_proj),
        ProviderStatus(provider="bitbucket", label="Bitbucket",
                       configured=bool(bb_pw and bb_ws and bb_repo),
                       target=f"{bb_ws}/{bb_repo}" if bb_ws else ""),
        ProviderStatus(provider="azure_devops", label="Azure DevOps",
                       configured=bool(ado_org and ado_proj and ado_repo and ado_pat),
                       target=f"{ado_proj}/{ado_repo}" if ado_proj else ""),
    ]
