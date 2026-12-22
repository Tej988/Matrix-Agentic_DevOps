"""Agentic orchestration — the MATRIX Supervisor layer.

MATRIX behaves like an AI engineering ORGANIZATION, not one model doing
everything: a Supervisor agent decomposes a user prompt into a plan of task
contracts and delegates each to a specialized worker agent (architecture,
terraform, pipeline, security/policy, branching). The workers are the existing,
Foundry-backed agents agents — this layer adds coordination, an explainable
execution plan, and a reasoning trace. LLM-backed where Foundry is up;
the plan/decomposition is deterministic so it always works.
"""
