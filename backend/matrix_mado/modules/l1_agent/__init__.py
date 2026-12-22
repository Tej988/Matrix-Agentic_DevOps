"""L1 Ops Agent runner — wraps the existing l1_ops.l1_triage agent and
bridges its output into the unified Approval Inbox.

The existing `modules/l1_ops/` package has the full triage + runbook
catalog + ServiceNow ticket model. This new module is the *agent
runner* that ties triage → unified-inbox emission together so the
"L1 Ops" tile in the inbox is end-to-end demo-able.

Slice-2 follow-up: replace the synthesised ticket in `run_l1_agent`
with a real ServiceNow webhook receiver.
"""
from .agent import run_l1_agent
from .schemas import L1AgentRequest, L1AgentResponse

__all__ = ["run_l1_agent", "L1AgentRequest", "L1AgentResponse"]
