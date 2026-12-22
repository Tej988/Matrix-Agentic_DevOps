"""SRE agent module — the Operations module's first concrete surface.

Three specialists run serially to analyze an incident:

  triage   →  Which components are impacted? What's the severity + blast radius?
  rca      →  Ranked root-cause hypotheses with evidence + the next probe.
  mitigate →  Immediate actions, durable runbook, SLO impact, escalation.

Each agent stays a ~15-line wrapper around `core.run_structured_agent`
(per the standing DRY-foundation convention) and reads its model alias
from `settings.agent_sre_<stage>_model`. The router runs them in order so
each downstream prompt can ground itself in the upstream output.

Future surfaces (post-P1, see E3 in the approved plan):
  • Postmortem generator
  • Continuous SRE (signal-driven, scheduled)
  • Drift remediation (pairs with gitops/providers.py)
  • SLO recommender
"""
