"""Assessment — pluggable rule engine over the discovered inventory.

Same pluggable-rule pattern Code Quality (`modules/code_quality/`) and
the project-creation validator (`features/ai-workspace/project-rules.ts`)
use elsewhere. A `Rule` is a predicate + label + severity + remediation
hint; new rules drop into `rules/` and the engine picks them up via
explicit registration in `engine.py` — keeps imports surgical and
makes the rule catalog easy to grok.

Three domains (see `schemas.FindingDomain`):

  risk        — public/unencrypted storage, open security groups, IAM
                wildcards, missing tags, etc.
  cost        — idle / over-provisioned resources, missing reservations.
  compliance  — CAF (Azure) + Well-Architected (AWS) + PCI / SOC2 / HIPAA.

Phase-4 v1 ships ~9 cross-cloud rules; the schema is ready for the next
20 to land one-file-at-a-time.
"""
