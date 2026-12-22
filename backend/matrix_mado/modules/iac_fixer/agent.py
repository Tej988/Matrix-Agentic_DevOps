"""IaC fixer LLM agent.

One LLM round-trip. Given a validate failure log + the .tf files
that produced it, return a structured patch (or a structured
"give up" with a human-readable reason). The caller applies the
patch, re-validates, and loops if still failing.

Keep the prompt focused on the THREE rules that matter for safety:
  1. Don't invent provider fields (must match azurerm/aws/google docs)
  2. Don't change cloud topology — patches are surgical, not redesigns
  3. Prefer minimum-diff fixes anchored to existing lines

The agent reads its model alias from `settings.agent_iac_assistant_model`
since the fixer is conceptually a sibling of the IaC assistant — same
model class (heavy / structured).
"""
from __future__ import annotations

import structlog

from ...core.agent_runner import LLMUsage, run_structured_agent
from ...settings import settings
from .schemas import FixerPatch

log = structlog.get_logger(__name__)


_SYSTEM_PROMPT = """\
You are Matrix's IaC Fixer Agent. Your job: read a failing
`terraform validate` log and propose the smallest possible edits to
the rendered .tf files so the next validate passes.

# Rules — read carefully, the loop trusts your output blindly

1. **Don't invent fields.** Every attribute / block you add must
   exist in the actual provider schema (azurerm / aws / google). If
   you're not sure a field exists, use `give_up` instead of
   guessing — a hallucinated fix breaks the customer's deploy.

2. **Don't change topology.** The user picked the VNets / subnets /
   resources on the canvas. Your job is to make their picks deploy,
   not to redesign their architecture. Adding a missing
   `backend_address_pool` block = fine. Adding a new VNet = NOT
   fine; that goes back to the human.

3. **Minimum diff.** One edit per error when possible. Anchor every
   `find` to a real existing line so you can't blindly clobber.
   Don't rewrite whole files.

4. **Structural patterns.** If you see the same error class for
   several resources of the same type (e.g. EVERY
   azurerm_application_gateway is missing the same 7 blocks),
   ALSO populate `structural_hint` — the operator can promote it
   to a schema override later. Still do the runtime edits; the
   hint is bonus.

5. **Confidence**: be honest. If you're guessing, set confidence
   <0.5 — the loop will treat that as `give_up` material.

# Output format

Return a single `FixerPatch`:

  {
    "kind": "runtime" | "give_up",
    "edits": [{ "file", "find", "replace", "rationale" }, ...],
    "structural_hint": { "resource_type", "bug_pattern", "proposed_fix_summary" } | null,
    "give_up_reason": "string" | null,
    "confidence": 0.0..1.0
  }

# Examples of good fixes

Error: "argument 'kind' is required" on azurerm_cognitive_account
→ edit: find the `resource "azurerm_cognitive_account" "x" {` line,
   replace with that line + a new line `kind = "OpenAI"` indented 2
   spaces. rationale: "Adds required 'kind' arg per provider docs."

Error: "data resource 'azurerm_client_config' 'current' not declared"
→ edit: find the providers.tf provider block, append
   `data "azurerm_client_config" "current" {}` after it. rationale:
   "Declares the data source key_vault references."

# Examples of WRONG fixes (do not do these)

✗ Add a VNet because subnet_id is missing — wrong, user picked the
  arch. Either find the subnet they did pick, or `give_up`.
✗ Change a resource type from azurerm_mssql_database to
  azurerm_cognitive_account — that's a different resource.
✗ Rewrite the whole file because one line is wrong.
"""


def propose_fix(
    *,
    validate_output: str,
    files: list[dict[str, str]],
    loop_attempt: int,
    previous_edits: list[dict[str, str]] | None = None,
) -> tuple[FixerPatch, LLMUsage]:
    """Single LLM call. `files` is the list of {path, content} for
    every .tf file currently in the workdir. `previous_edits` is the
    list of edits already applied in earlier loop iterations so the
    model doesn't propose the same fix twice."""
    previous_edits_text = (
        "\n".join(
            f"  attempt {i + 1}: {e.get('file')} — {e.get('rationale', '')}"
            for i, e in enumerate(previous_edits or [])
        )
        if previous_edits else "  (none — this is the first attempt)"
    )
    files_text = "\n\n".join(
        f"### FILE: {f['path']}\n```hcl\n{f['content']}\n```"
        for f in files
    )
    user_message = f"""\
Loop attempt: {loop_attempt}

# Previous edits already applied
{previous_edits_text}

# `terraform validate` output (the failures to fix)
```
{validate_output}
```

# Current .tf files in the workdir
{files_text}

Propose the next patch. Return a `FixerPatch` JSON. If the previous
edits already addressed all the visible errors, return `kind=runtime`
with an empty `edits` array AND set `structural_hint=null` — the
caller will re-validate and exit if the next validate is clean.
"""

    patch, usage = run_structured_agent(
        model=settings.agent_iac_assistant_model,
        system_prompt=_SYSTEM_PROMPT,
        user_message=user_message,
        response_model=FixerPatch,
        schema_name="iac_fixer",
        max_tokens=4096,
        temperature=0.1,  # nearly deterministic — fixes shouldn't be creative
    )
    log.info(
        "iac_fixer.propose.done",
        kind=patch.kind,
        edits=len(patch.edits),
        confidence=patch.confidence,
        has_structural_hint=patch.structural_hint is not None,
        loop_attempt=loop_attempt,
    )
    return patch, usage
