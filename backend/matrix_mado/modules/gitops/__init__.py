"""Git connectors — push generated code to a provider after final checks.

Extensible by design: each provider implements a single `push(...)` that commits
the generated files to a new branch and (optionally) opens a PR/MR. Supported:
GitHub, GitLab, Bitbucket, Azure DevOps. Tokens are read server-side from env —
never sent to the browser. Uses stdlib HTTP (no new deps).
"""
