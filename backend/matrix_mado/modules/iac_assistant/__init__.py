"""IaC Assistant — gpt-4.1-powered chat agent that improves the Infra
Composer's active Terraform / ARM / CloudFormation / Deployment Manager
scripts.

The agent receives the user's chat history + the full IaC bundle as context
and returns a textual response plus zero-or-more concrete edit suggestions
(file + rationale + optional replacement content). The Composer renders the
chat panel; v1 surfaces edits as text the user can apply manually. v2 will
add one-click apply via the existing IaC bundle store.

MCP-server bridge (per the approved plan) is P1 — it'll re-use this same
agent behind an MCP resource/tool surface so external Claude Code clients
can connect to MATRIX and edit the staged scripts.
"""
