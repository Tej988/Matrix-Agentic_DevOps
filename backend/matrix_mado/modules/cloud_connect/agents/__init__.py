"""Cloud Connect agents — gpt-4.1 wrappers (≤20 lines each) around
`core.run_structured_agent`.

Phase 6 v1 ships `summarize`, which turns an AssessmentReport into a
one-paragraph executive headline ("Found 412 resources, 18 high-risk,
$4.2k/mo cost optimisation potential, 3 PCI gaps. Top recommendation:
…"). The deterministic engine already produces a basic summary
(`AssessmentReport.executive_summary`); this agent upgrades it to the
voice a CTO can hand to a board without further editing.
"""
