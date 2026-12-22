"""Modernization Discovery — the on-ramp from a customer's existing infra
to a MATRIX project.

Three agents run in sequence:
    1. depmap       — extracts the dependency graph from intake artefacts.
    2. roadmap      — sequences the modernization work (phases + effort + risk + KPIs).
    3. landingzone  — emits the target NetworkArchitecture the user can open in
                      the Architecture Studio (reuses modules.agents.schemas.NetworkArchitecture).

Frontend has a deterministic offline synthesizer at
`ui/features/modernization/synthesizer.ts` that produces credible outputs
without an LLM call; this backend module replaces it when MADO_LLM_PROVIDER
is wired.
"""
