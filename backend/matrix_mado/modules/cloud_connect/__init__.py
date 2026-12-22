"""Cloud Connect & Assess — Q1's new flagship surface.

Connects to a customer's Azure subscription + AWS account, scans the
live inventory, runs risk/cost/compliance assessment rules, and
generates `terraform import { to = …, id = … }` blocks + matching
resource stubs so clickops-managed infra can be codified with one PR.

Bounded context layout:

  schemas.py             — strict-mode Pydantic shapes for connections,
                           discovered resources, findings, imports.
  storage.py             — per-tenant connection store (in-process v1;
                           migrates to identity-bounded-context table
                           when that goes live in Q2).
  scanners/base.py       — Scanner protocol; cloud-specific impls live
                           under scanners/{azure,aws}/. v1 scope = top 30
                           resource types per cloud.
  assessment/engine.py   — Rule[] over DiscoveredResource[] → findings.
                           Pluggable; each rule = one file.
  imports/generator.py   — DiscoveredResource[] → IacBundle (Terraform
                           import blocks + resource stubs + module
                           skeletons). Hands off to the Composer via
                           the existing staged-bundle store.
  agents/assess.py       — optional ~15-line gpt-4.1 wrapper that
                           writes the executive-summary headline.

Q1 phases (see the internal planning doc):

  Phase 1 — Foundation                        · weeks 1–2  · this commit.
  Phase 2 — Azure scanner + first inventory   · weeks 3–4
  Phase 3 — AWS scanner                       · weeks 5–6
  Phase 4 — Assessment rules engine           · weeks 7–8
  Phase 5 — ClickOps → Terraform import       · weeks 9–11
  Phase 6 — Executive summary + polish        · week 12

Reuse seams: `core.run_structured_agent`, `_helpers.call_agent`,
strict-mode Pydantic via `_add_no_additional_properties()`, the
existing `NetworkArchitecture` shape from `modules.agents.schemas`
(every scan projects into it so the Studio + Catalog + Kubernetes
render the discovered topology unchanged), and
`ui/lib/api/infra-composer.ts:setStagedIacBundle` (the import bundle
hands off through the existing publish-from-Studio path).
"""
