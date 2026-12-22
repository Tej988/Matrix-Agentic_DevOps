"""Knowledge Intelligence Engine — the foundational RAG + GraphRAG layer.

Pillar #1 of the MATRIX vision. Every existing AI agent (SRE, Architect,
IaC Assistant, Modernization) currently grounds itself in the
architecture JSON only — it doesn't see the customer's runbooks,
commit history, prior incidents, or open Jira tickets. The Knowledge
Engine fixes that: it indexes external sources (GitHub, Confluence,
Jira to start) into a vector store, persists every architecture as a
queryable property graph, and feeds retrieved evidence into the agent
prompts.

Q1 sequencing (see the internal planning doc
for the approved 12-week plan):

  Phase 1 — Foundation         · weeks 1–2  · schemas + chunker +
                                              mock retriever + router stub.
  Phase 2 — GitHub + SRE wire  · weeks 3–5  · first real connector +
                                              evidence_citations[] in
                                              SREAnalysis.
  Phase 3 — Confluence + Jira  · weeks 6–9  · two more connectors +
                                              GraphRAG layer on top of
                                              every architecture.
  Phase 4 — Catalog + IaC wires· weeks 10–11· Sources tab on entities +
                                              repo-grounded IaC chat.
  Phase 5 — Eval + observ.     · week 12    · golden eval per agent +
                                              cost dashboard.

Reuse seams: `core.run_structured_agent` for any LLM agent;
`_helpers.call_agent` for router try/except; strict-mode Pydantic via
`_add_no_additional_properties()`; existing
`modules.agents.embedding.embed_texts` for the Azure embeddings call
(no duplicate vendor code).
"""
