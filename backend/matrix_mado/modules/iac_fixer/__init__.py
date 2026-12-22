"""IaC fixer — LLM-driven auto-repair of failed `terraform validate` runs.

When the sandbox validator catches a real schema bug (missing required
arg, wrong attribute name, undeclared reference, etc.), the fixer reads
the validate stderr + the rendered .tf files and proposes a structured
patch. The patch is applied to the file in-memory and validate runs
again — up to N loops or until clean.

Two patch kinds the LLM picks between:

  • runtime   — minimal-diff edits to THIS deploy's .tf files. Fast,
                always-on. Doesn't change the generator code.

  • structural — the LLM detected a repeatable bug pattern (e.g.
                "azurerm_application_gateway always needs these 7
                required blocks"). Returned as a hint the operator can
                review + apply as a schema override (Phase 2).

Today (Phase 1) only `runtime` patches are applied automatically;
`structural` is logged for human review.
"""
from __future__ import annotations

from .agent import propose_fix
from .loop import validate_with_autofix
from .schemas import FixEdit, FixerPatch, FixerResult, StructuralHint

__all__ = [
    "FixEdit", "FixerPatch", "FixerResult", "StructuralHint",
    "propose_fix", "validate_with_autofix",
]
