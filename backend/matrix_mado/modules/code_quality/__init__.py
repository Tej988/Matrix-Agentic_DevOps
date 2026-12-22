"""Code Quality module — extensible quality + security gates for IaC and CI/CD.

Deterministic (no LLM): a rule is a pure predicate over a normalized context
derived from a NetworkArchitecture (+ a representative pipeline). Mirrors the
frontend rule engine (ui/features/code-quality) so the UI can either compute
locally or call the backend for the authoritative result.
"""
