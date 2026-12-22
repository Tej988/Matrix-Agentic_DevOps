"""L1 Operations agents package.

Four LLM agents (wrap ``core.run_structured_agent``) + two operation
dispatchers (Python registries — STUB in BE C2, real boto3/azure-mgmt
in BE C4).
"""
from __future__ import annotations

from . import aws_ops, azure_ops
from .escalation_drafter import draft_escalation
from .l1_triage import triage_ticket
from .runbook_executor import plan_runbook_step
from .shift_reporter import write_shift_report

__all__ = [
    "aws_ops",
    "azure_ops",
    "draft_escalation",
    "plan_runbook_step",
    "triage_ticket",
    "write_shift_report",
]
