// Centralised tooltip text catalog.
// One place to refine wording. Pull into pages via the InfoTooltip component.

export const TOOLTIPS = {
  // Modes
  mode_suggest: {
    title: "Mode: Suggest",
    body: "The agent reads, reasons, and recommends — but never takes action. Comments and dashboard entries only. The starting mode for every new module until trust is earned.",
  },
  mode_approve: {
    title: "Mode: Approve",
    body: "The agent drafts an action and routes it to a human approver. The action only runs on click. Used for graduated modules where the recommendation is reliable but the blast radius justifies a checkpoint.",
  },
  mode_apply: {
    title: "Mode: Apply",
    body: "The agent executes within a declared safe scope, with bounded retries and full audit. Reserved for modules that have proven ≥ 90% acceptance over weeks of suggest-mode data.",
  },

  // Tiers
  tier_t0: {
    title: "Tier T0 — Read-only",
    body: "No side effects: log queries, metric reads, repo browsing. Auto-approved for any role. Audited.",
  },
  tier_t1: {
    title: "Tier T1 — Comment / Notify",
    body: "Writes only to comments, chat messages, or adaptive cards. No state change. Auto-approved with full audit.",
  },
  tier_t2: {
    title: "Tier T2 — Reversible write",
    body: "Low-risk state changes (pod restart, format-fix commit, CI rerun, cache flush). Auto-allowed in Apply mode for permitted roles. Always reversible.",
  },
  tier_t3: {
    title: "Tier T3 — Shared state",
    body: "User-visible state (PR merge, staging deploy). Requires single approver from a different user.",
  },
  tier_t4: {
    title: "Tier T4 — Production / irreversible",
    body: "Prod deploys, DB migrations, IAM changes. Requires two approvers + change window. Never auto.",
  },

  // Stages
  stage_draft: { title: "Draft", body: "Newly registered; manifest valid; eval suite must reach 70% pass before beta." },
  stage_beta:  { title: "Beta", body: "Used in production but not yet trusted. Requires ≥ 4 weeks usage and ≥ 85% acceptance to graduate." },
  stage_ga:    { title: "GA", body: "Generally available. Stable. ≥ 8 weeks of strong acceptance. Eligible for higher-tier modes." },
  stage_trusted: { title: "Trusted", body: "Demonstrated long-term reliability. Apply-mode allowed across permitted blast tiers, kill switch verified." },

  // Module-level
  module_pre_sales: {
    title: "Pre-sales Generator",
    body: "Brief → proposal pack: proposal DOCX, drawio architecture, IaC, CI/CD yaml, branching, policies. Apply mode at MVP because no environments are touched — only artifacts produced.",
  },
  module_code_quality: {
    title: "Code Quality (Matrix)",
    body: "The existing Matrix code-quality engine (Semgrep + Bandit + Gitleaks + Ruff + jscpd). Already running in client environments. Wrapped here to integrate with the new audit ledger and admin portal.",
  },
  module_pr_validation: {
    title: "PR Validation + Auto-fix",
    body: "Within 60s of a PR opening: lint, security, format, code-quality scan. Suggest mode at MVP. Auto-fix graduates to Apply only on safe categories (formatting, lint) on feature branches.",
  },
  module_cicd: {
    title: "CI/CD Pipeline Generator",
    body: "Generates env-gated pipelines for IaC, AKS, App Service, ADF, Databricks (DAB), Synapse, Functions. LLM picks templates and parameters; deterministic renderer emits yaml. actionlint passes 100%.",
  },
  module_rca: {
    title: "Deployment Failure RCA",
    body: "Pipeline fails → triage agent + RCA agent run in parallel. Within 2 minutes a structured report appears in Teams + portal: root cause, evidence, remediation steps, similar past incidents. Suggest mode at MVP.",
  },
  module_finops: {
    title: "FinOps Cost Optimization",
    body: "Continuously watches Azure spend + utilisation + Reserved Instance coverage. Recommends right-sizing, tier changes, schedule pauses, and RI purchases — each ranked by $ saving × confidence × effort × risk.",
  },

  // Concepts
  blast_tier: {
    title: "Blast tier",
    body: "Every tool call is classified T0–T4 by its blast radius. Higher tier → more approval required. Tier is declared on the tool itself, not inferred at runtime, so it can't be bypassed by clever prompting.",
  },
  rag_corpus: {
    title: "RAG corpus",
    body: "Past Northwind proposals indexed in pgvector. At generation time, top-k chunks (filtered by industry/scale/services) are passed to the Proposal Content Agent so output matches your house style — not generic AI prose.",
  },
  drawio_pipeline: {
    title: "Drawio: 100% structurally correct",
    body: "LLM emits a logical-graph JSON only (nodes, connections, groups). A deterministic validator + renderer turns that into mxgraph XML with official Azure stencils. Layout is auto, but every icon, connection, and grouping is provably correct.",
  },
  prompt_caching: {
    title: "Prompt caching",
    body: "Anthropic's prompt cache stores stable system prompts for 5 minutes. Subsequent calls within that window cost ~10% of normal. We cache big system prompts (templates, brand guidelines, examples) to cut module $/run by ~70%.",
  },
  audit_chain: {
    title: "Audit chain",
    body: "Each audit row hashes the previous row's hash with the tenant's signing key. Tampering anywhere in the chain is detectable. Used for SOC2 evidence and post-incident review.",
  },
  eval_harness: {
    title: "Eval harness",
    body: "Every agent has a golden test set (Promptfoo). Prompt or model changes must pass the suite before merge. Lets us upgrade safely and measure improvements as numbers, not vibes.",
  },
  acceptance_rate: {
    title: "Acceptance rate",
    body: "Of the agent's suggestions, how many were accepted by the human reviewer. Primary trust signal. A module can graduate from Suggest → Approve when acceptance crosses ≥ 85% over ≥ 4 weeks.",
  },
  token_optimization: {
    title: "Token optimization step",
    body: "After Opus 4.7 extracts a structured spec, you confirm/edit it as a form. Downstream agents see the small JSON, not your raw brief — cutting their prompt size and cost by ~75% per call.",
  },

  // Pre-sales agent steps
  agent_intent: {
    title: "Intent extraction",
    body: "Opus 4.7 reads the free-text brief plus any uploaded RFPs (vision over PDF/PPT) and extracts a 12-field StructuredSpec. Big context, nuanced reasoning — worth the premium model.",
  },
  agent_proposal: {
    title: "Proposal content (RAG)",
    body: "Sonnet 4.6 fills Jinja templates section by section. RAG retrieves 6–8 chunks from past Northwind proposals matching the new opportunity's industry, scale, and services.",
  },
  agent_network: {
    title: "Network architecture",
    body: "Sonnet 4.6 emits logical-graph JSON. Validator rejects unknown stencils, bad CIDRs, orphans. Deterministic Jinja renderer emits drawio mxgraph with official Azure icons. Drawio CLI exports PNG/SVG/PPTX.",
  },
  agent_iac: {
    title: "IaC templates",
    body: "Sonnet 4.6 composes Terraform modules from a curated library + the spec. Multi-env scaffolding (envs/dev,staging,prod). Self-correction loop: terraform fmt + validate, max 2 retries.",
  },

  // Validators
  validator_drawio: {
    title: "Drawio validator",
    body: "Deterministic Python checks: every icon ID exists in the stencil catalog, every connection refers to a real node, no orphan resources, CIDRs are valid and non-overlapping, every resource lands in a valid subnet.",
  },

  // Cost / budget
  budget: {
    title: "Per-tenant budget",
    body: "Hard cap per month. Soft alerts at 50%, 80%, 100%. At 100% the platform pauses the tenant's modules and notifies the owner. Resets the 1st of each month.",
  },
  cost_per_run: {
    title: "Cost per run",
    body: "Total LLM cost (across all agents in this module's flow) for one end-to-end run. Includes prompt-cache savings. Compared to module budget for variance alerts.",
  },
} as const;

export type TooltipKey = keyof typeof TOOLTIPS;
