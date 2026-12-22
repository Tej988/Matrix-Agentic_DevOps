"""CI pipeline templates shipped alongside the .tf files on push.

These tests cover the contract from ADR 006: when MATRIX pushes to a
customer's repo, every supported provider gets a working CI file +
a README that documents exactly which secrets to wire up.

We don't lint the YAML against the GitHub Actions / ADO / GitLab /
Bitbucket schema — those are stable APIs and the templates are
generated from fixed strings. The tests focus on the *contract*
between the template and the gitops push:

  * Every supported provider returns at least one CI file + README.
  * The path_prefix from the approval row appears in the workflow's
    working-directory so terraform runs from the right subdir.
  * The protected_branch is honored (no hardcoded "main" leaking
    in when the customer chose "production" or "release").
  * The README names every secret the customer needs to add.
  * The dispatcher doesn't crash on unknown providers — it falls
    back to a README-only response so the customer at least sees
    the wiring instructions.
"""
from __future__ import annotations

import pytest

from matrix_mado.modules.gitops.ci_templates import (
    CITemplateContext,
    azure_pipelines_yaml,
    bitbucket_pipelines_yaml,
    files_for_provider,
    github_actions_workflow,
    gitlab_ci_yaml,
    readme,
)


# ── Fixtures ────────────────────────────────────────────────────────


@pytest.fixture
def ctx() -> CITemplateContext:
    return CITemplateContext(
        path_prefix="infra/acme-prod",
        target_label="3 VNets · West Europe",
        terraform_version="1.9.8",
        protected_branch="main",
    )


@pytest.fixture
def custom_branch_ctx() -> CITemplateContext:
    """A context that uses a non-default protected branch — exercises
    the branch propagation through every template."""
    return CITemplateContext(
        path_prefix="terraform",
        target_label="ACME prod stack",
        protected_branch="release",
    )


# ── Per-provider templates ──────────────────────────────────────────


def test_github_workflow_uses_path_prefix(ctx: CITemplateContext) -> None:
    yaml = github_actions_workflow(ctx)
    # Terraform must run from the subdir Matrix wrote the .tf files to,
    # not the repo root. The `defaults: run: working-directory:` block
    # carries the path_prefix from the approval row.
    assert "working-directory: infra/acme-prod" in yaml
    # And the PR-trigger path filter scopes plan to changes in that
    # subdir so unrelated edits don't kick off a no-op plan.
    assert "'infra/acme-prod/**'" in yaml


def test_github_workflow_honors_protected_branch(custom_branch_ctx: CITemplateContext) -> None:
    yaml = github_actions_workflow(custom_branch_ctx)
    assert "branches: [release]" in yaml
    assert "refs/heads/release" in yaml
    # No accidental "main" leakage from a hardcoded default.
    assert "branches: [main]" not in yaml
    assert "refs/heads/main" not in yaml


def test_github_workflow_documents_required_secrets(ctx: CITemplateContext) -> None:
    yaml = github_actions_workflow(ctx)
    for secret in ("ARM_TENANT_ID", "ARM_CLIENT_ID", "ARM_CLIENT_SECRET", "ARM_SUBSCRIPTION_ID"):
        assert secret in yaml, f"workflow missing {secret}"
    # Secret reference syntax for GHA (rendered '${{ secrets.X }}').
    assert "secrets.ARM_TENANT_ID" in yaml


def test_github_workflow_gates_apply_on_environment(ctx: CITemplateContext) -> None:
    """The whole point of shipping a pipeline is that apply is gated.
    The `environment: production` line is what surfaces the approval
    in the GitHub UI."""
    yaml = github_actions_workflow(ctx)
    assert "environment: production" in yaml
    # plan runs on PR, apply runs only on push to protected branch.
    assert "pull_request:" in yaml
    assert "push:" in yaml


def test_github_workflow_pins_terraform_version(ctx: CITemplateContext) -> None:
    yaml = github_actions_workflow(ctx)
    # Pinned, not 'latest'.
    assert "1.9.8" in yaml
    assert "latest" not in yaml.lower() or "ubuntu-latest" in yaml.lower()  # only runs-on


def test_azure_pipelines_uses_service_connection(ctx: CITemplateContext) -> None:
    yaml = azure_pipelines_yaml(ctx)
    assert "azureSubscription: 'matrix-azure-sp'" in yaml
    # Manual SP envs derived from the Service Connection.
    assert "addSpnToEnvironment: true" in yaml
    # Plan + apply stages.
    assert "stage: Plan" in yaml
    assert "stage: Apply" in yaml


def test_azure_pipelines_honors_protected_branch(custom_branch_ctx: CITemplateContext) -> None:
    yaml = azure_pipelines_yaml(custom_branch_ctx)
    assert "refs/heads/release" in yaml
    assert "release" in yaml
    assert "refs/heads/main" not in yaml


def test_azure_pipelines_gates_apply_on_environment(ctx: CITemplateContext) -> None:
    yaml = azure_pipelines_yaml(ctx)
    assert "environment: 'production'" in yaml
    # Deployment job (not regular job) is what enables the env gate.
    assert "deployment:" in yaml


def test_gitlab_ci_uses_manual_apply(ctx: CITemplateContext) -> None:
    yaml = gitlab_ci_yaml(ctx)
    # The apply step must be manually triggered — no auto-deploy.
    assert "when: manual" in yaml
    # Plan runs on MR and on protected branch.
    assert "merge_request_event" in yaml
    assert "$CI_COMMIT_BRANCH == 'main'" in yaml


def test_gitlab_ci_pins_terraform_image(ctx: CITemplateContext) -> None:
    yaml = gitlab_ci_yaml(ctx)
    assert "hashicorp/terraform:1.9.8" in yaml


def test_bitbucket_pipelines_uses_manual_deploy(ctx: CITemplateContext) -> None:
    yaml = bitbucket_pipelines_yaml(ctx)
    assert "trigger: manual" in yaml
    assert "deployment: production" in yaml


# ── README ──────────────────────────────────────────────────────────


def test_readme_for_github_lists_secrets(ctx: CITemplateContext) -> None:
    text = readme(ctx, "github")
    for secret in ("ARM_TENANT_ID", "ARM_CLIENT_ID", "ARM_CLIENT_SECRET", "ARM_SUBSCRIPTION_ID"):
        assert secret in text
    # Customer-facing path to wire it up.
    assert "Settings → Secrets" in text or "Settings" in text
    # The target label appears as the title (so customers can tell
    # which deploy this PR is for).
    assert "3 VNets · West Europe" in text


def test_readme_for_ado_mentions_service_connection(ctx: CITemplateContext) -> None:
    text = readme(ctx, "azure_devops")
    assert "Service connection" in text or "service connection" in text.lower()
    assert "matrix-azure-sp" in text


def test_readme_includes_apply_flow_steps(ctx: CITemplateContext) -> None:
    """The README is what a first-time customer reads. It must
    explain the merge → approve → apply loop end-to-end."""
    text = readme(ctx, "github")
    assert "Merge" in text or "merge" in text
    assert "approval" in text.lower() or "approve" in text.lower()
    assert "main" in text  # the protected branch they merge into


# ── Dispatcher ──────────────────────────────────────────────────────


def test_files_for_github_returns_workflow_and_readme(ctx: CITemplateContext) -> None:
    files = files_for_provider("github", ctx)
    assert ".github/workflows/terraform.yml" in files
    assert "README.md" in files
    # Sanity-check: it's actual GHA YAML, not an empty string.
    assert "uses: hashicorp/setup-terraform" in files[".github/workflows/terraform.yml"]


def test_files_for_ado_returns_pipeline_at_repo_root(ctx: CITemplateContext) -> None:
    """ADO expects the pipeline file at the repo root by default — it
    must NOT be nested under .github or similar."""
    files = files_for_provider("azure_devops", ctx)
    assert "azure-pipelines.yml" in files
    assert "README.md" in files
    # Common typo: should be the 'ado' alias too.
    assert files_for_provider("ado", ctx) == files


def test_files_for_gitlab_returns_dotfile(ctx: CITemplateContext) -> None:
    files = files_for_provider("gitlab", ctx)
    assert ".gitlab-ci.yml" in files
    assert "README.md" in files


def test_files_for_bitbucket_returns_pipeline_file(ctx: CITemplateContext) -> None:
    files = files_for_provider("bitbucket", ctx)
    assert "bitbucket-pipelines.yml" in files
    assert "README.md" in files


def test_files_for_unknown_provider_ships_readme_only(ctx: CITemplateContext) -> None:
    """Unknown provider name shouldn't crash the push — it should
    still leave a README so the customer knows what was generated."""
    files = files_for_provider("dropbox", ctx)
    assert "README.md" in files
    # No CI file (we don't know which one).
    assert all(not p.endswith(".yml") for p in files)


def test_dispatcher_normalizes_provider_case(ctx: CITemplateContext) -> None:
    """Provider strings come from the approval row's git_push.provider
    which could be 'GitHub' / 'GITHUB' / 'github'. All three must
    produce the same files."""
    a = files_for_provider("github", ctx)
    b = files_for_provider("GitHub", ctx)
    c = files_for_provider("  GITHUB  ", ctx)
    assert a == b == c
