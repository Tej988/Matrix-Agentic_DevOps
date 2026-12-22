"""L1 Operations module — agentic AWS/Azure ops for a 200-engineer team.

The module that powers the L1 Operations Console:
  • Persistence layer (Ticket, Runbook, WorkflowRun, Approval, Shift,
    IntegrationCredential ORM models live in ``matrix_mado.db.models``;
    this package provides typed repository functions in ``storage``).
  • L1 agents (``agents/`` subpackage):
        l1_triage         — classifies ticket + matches runbook
        runbook_executor  — walks a runbook with approval gates on writes
        escalation_drafter — composes the L2/L3 hand-off note
        shift_reporter    — generates end-of-shift summary
        aws_ops / azure_ops — wrap modules/cloud_ops for the real SDK calls
  • Seeded runbook library (``runbook_library``) — 12 starter runbooks
    loaded on first boot so the UI is non-empty out of the gate.

Each agent is a thin wrapper around ``core.run_structured_agent`` per the
DRY-foundation rule. The storage layer is a thin wrapper around
SQLAlchemy ORM session calls — typed inputs, typed outputs, no leaky
DB types in router signatures.
"""
from __future__ import annotations

from . import agents, runbook_library, schemas, storage
from .runbook_library import boot_seed_runbooks

__all__ = ["agents", "boot_seed_runbooks", "runbook_library", "schemas", "storage"]
