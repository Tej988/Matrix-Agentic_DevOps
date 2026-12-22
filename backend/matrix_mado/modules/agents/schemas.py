"""Pre-sales Pydantic schemas.

`StructuredSpec` is the *contract* between the intent agent and every
downstream specialist agent. Once the user confirms it, no specialist agent
ever sees the raw brief — they all work from the compact spec, which is
why the per-agent token cost stays small.
"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

# ─── Inputs ──────────────────────────────────────────────────────────


class IntakeRequest(BaseModel):
    """What the user submits on /modules/pre-sales/new."""

    brief: str = Field(..., min_length=20, description="Free-text customer brief")
    selected_artifacts: list[str] = Field(
        default_factory=list,
        description="Artifact IDs to generate (proposal, diagram, iac, cicd, branching, policy)",
    )
    # File uploads handled separately via multipart / Blob — schema later.


# ─── Output of the intent agent ──────────────────────────────────────


ScaleTier = Literal["small", "medium", "large", "enterprise"]
BudgetBand = Literal["<500k", "500k-1M", "1M-5M", "5M+"]


class StructuredSpec(BaseModel):
    """The 12-field structured spec extracted from a free-text brief.

    Every field below MUST be settable from a typical Northwind pre-sales brief.
    If the brief doesn't mention a field, the agent leaves it as a sensible
    default (empty list, small scale, etc.) — never invents.
    """

    client_name: str = Field(..., description="Company name (e.g., 'ACME Logistics')")
    industry: str = Field(..., description="Industry vertical (e.g., 'Logistics & Transportation')")

    primary_regions: list[str] = Field(
        default_factory=list,
        description="Azure regions the workload runs in (e.g., ['UK South', 'Central India'])",
    )
    secondary_regions: list[str] = Field(default_factory=list, description="DR / failover regions")

    compliance_regimes: list[str] = Field(
        default_factory=list,
        description="Regulatory regimes (e.g., ['GDPR', 'PCI', 'HIPAA'])",
    )

    workload_kinds: list[str] = Field(
        default_factory=list,
        description=(
            "Free-text labels for what we're building. Common values: "
            "data-platform, lakehouse, microservices, sap-on-azure, web-app, "
            "ai-platform, mixed."
        ),
    )

    scale_tier: ScaleTier = Field(default="medium")

    target_go_live: str | None = Field(
        default=None,
        description="ISO date (YYYY-MM-DD) the customer wants to be live by",
    )

    budget_band: BudgetBand | None = Field(
        default=None,
        description="Annual cloud budget band",
    )

    environments: list[str] = Field(
        default_factory=lambda: ["dev", "staging", "prod"],
        description="Environments to provision (default: dev, staging, prod)",
    )

    must_haves: list[str] = Field(
        default_factory=list,
        description="Specific capabilities the customer asked for, as short phrases",
    )

    assumptions: list[str] = Field(
        default_factory=list,
        description="Things we're assuming about the customer's setup",
    )

    @classmethod
    def json_schema_for_llm(cls) -> dict:
        """Strict JSON schema for OpenAI structured outputs."""
        # Pydantic v2 ships a JSON schema; we tighten it for the LLM contract.
        schema = cls.model_json_schema()
        # OpenAI's strict mode requires additionalProperties: false on every object
        _add_no_additional_properties(schema)
        return schema


# ─── Output of the proposal agent ────────────────────────────────────


Likelihood = Literal["Low", "Medium", "High"]


class TimelinePhase(BaseModel):
    """One phase in the engagement timeline."""

    name: str = Field(..., description="e.g., 'Discovery', 'Foundations', 'Cutover'")
    duration_weeks: int = Field(..., ge=1, le=52)
    description: str = Field(..., description="One-line summary of what happens in this phase")


class RiskItem(BaseModel):
    """One row in the proposal's risk register."""

    risk: str = Field(..., description="Short statement of the risk")
    likelihood: Likelihood
    mitigation: str = Field(..., description="What we do to reduce or absorb the risk")


class Proposal(BaseModel):
    """Structured pre-sales proposal generated from a confirmed StructuredSpec.

    Maps 1:1 to the section list rendered in the UI's ProposalPanel. Each
    field is a section the salesperson can read, edit, or hand to the client.
    """

    title: str = Field(
        ...,
        description="e.g., 'Solution proposal — ACME Logistics · Azure Lakehouse Modernisation'",
    )
    executive_summary: str = Field(..., description="2–4 sentence overview")
    scope_of_work: list[str] = Field(
        default_factory=list, description="Bulleted scope items"
    )
    out_of_scope: list[str] = Field(default_factory=list)
    assumptions: list[str] = Field(default_factory=list)
    deliverables: list[str] = Field(default_factory=list)
    timeline: list[TimelinePhase] = Field(default_factory=list)
    pricing_approach: str = Field(..., description="Commercial model paragraph (T&M, fixed, etc.)")
    compliance_security: str = Field(..., description="How we honour the compliance regimes in the spec")
    risks: list[RiskItem] = Field(default_factory=list)
    acceptance_criteria: list[str] = Field(default_factory=list)
    governance: str = Field(..., description="How the engagement is run (steerco cadence, RACI, etc.)")

    @classmethod
    def json_schema_for_llm(cls) -> dict:
        """Strict JSON schema for OpenAI structured outputs."""
        schema = cls.model_json_schema()
        _add_no_additional_properties(schema)
        return schema


# ─── Output of the network architecture agent ───────────────────────


ServiceKind = Literal[
    "compute", "data", "storage", "security", "network", "ai", "integration", "monitoring"
]
SubnetPurpose = Literal[
    "app", "data", "private-endpoint", "firewall", "gateway", "ai-foundry", "shared", "management"
]
VNetRole = Literal[
    "hub", "spoke-data", "spoke-app", "spoke-ai", "spoke-shared", "single"
]
ConnectionKind = Literal[
    # Azure
    "peering", "expressroute", "vpn", "private-link", "internet",
    # AWS
    "vpc-peering", "direct-connect", "transit-gateway",
    # GCP
    "interconnect", "cloud-vpn",
]
TopologyPattern = Literal[
    "hub-spoke", "single-vnet", "multi-region-hub-spoke", "vwan",
    "single-cloud", "multi-cloud",
]
Cloud = Literal["azure", "aws", "gcp"]


class NetworkService(BaseModel):
    """One Azure service deployed inside a subnet."""

    name: str = Field(..., description="Friendly name, e.g. 'App Service', 'Azure Databricks'")
    kind: ServiceKind
    private_endpoint: bool = Field(
        default=False, description="Whether this service is fronted by a Private Endpoint"
    )


class Subnet(BaseModel):
    """One subnet inside a VNet."""

    name: str = Field(..., description="e.g., 'snet-app', 'snet-pe', 'snet-firewall'")
    cidr: str = Field(..., description="IPv4 CIDR, e.g. '10.0.1.0/24'")
    purpose: SubnetPurpose
    services: list[NetworkService] = Field(default_factory=list)


class VNet(BaseModel):
    """One cloud network (Azure VNet, AWS VPC, or GCP VPC).

    The `cloud` field disambiguates which provider this network lives in;
    services, region naming, and downstream IaC generation all branch on it.
    Defaults to `"azure"` to keep older arch JSONs valid.
    """

    name: str = Field(..., description="e.g., 'hub-vnet', 'data-vpc', 'gke-vpc'")
    region: str = Field(..., description="Cloud region, e.g. 'UK South', 'us-east-1', 'us-central1'")
    cidr: str = Field(..., description="IPv4 CIDR, typically a /16 or /20")
    role: VNetRole
    cloud: Cloud = Field(default="azure", description="Which cloud this network lives in")
    subnets: list[Subnet] = Field(default_factory=list)


class Connection(BaseModel):
    """One connection between VNets (or a VNet and external)."""

    from_vnet: str = Field(..., description="Source VNet name (must match a vnet.name)")
    to_vnet: str = Field(
        ...,
        description=(
            "Destination VNet name. For external links use a virtual name like "
            "'on-prem' or 'internet' — the validator allows these."
        ),
    )
    kind: ConnectionKind
    description: str = Field(..., description="One-line summary of what flows over this link")


class NetworkArchitecture(BaseModel):
    """Structured Azure network architecture, emitted by the network agent.

    Validated post-generation by `validate_network()` (CIDR overlap, subnet
    containment, orphan refs). Convertible to drawio XML by `to_drawio()`.
    """

    topology_pattern: TopologyPattern
    vnets: list[VNet]
    connections: list[Connection] = Field(default_factory=list)
    dns_strategy: str = Field(..., description="One paragraph on Azure Private DNS / on-prem resolution")
    connectivity_strategy: str = Field(
        ...,
        description=(
            "One paragraph on how on-prem / multi-region / internet ingress is achieved "
            "(ExpressRoute, VPN, Front Door, Application Gateway, etc.)"
        ),
    )
    security_controls: list[str] = Field(
        default_factory=list,
        description="Short bullets, e.g. 'Azure Firewall in hub', 'NSG per subnet', 'DDoS Std on hub'",
    )
    assumptions: list[str] = Field(default_factory=list)

    @classmethod
    def json_schema_for_llm(cls) -> dict:
        schema = cls.model_json_schema()
        _add_no_additional_properties(schema)
        return schema


class ValidationIssue(BaseModel):
    """One issue found by the post-generation validator."""

    severity: Literal["error", "warning"]
    code: str = Field(..., description="Stable code, e.g. 'CIDR_OVERLAP', 'SUBNET_NOT_IN_VNET'")
    message: str


class ValidationReport(BaseModel):
    ok: bool
    issues: list[ValidationIssue] = Field(default_factory=list)
    summary: dict[str, int] = Field(
        default_factory=dict, description="Counts: vnets, subnets, services, connections"
    )


# ─── Streaming validation (Architecture Studio C1) ─────────────────
#
# The original ValidationIssue is a flat list of messages — fine for the
# "POST architecture, get the full report" flow. The Architecture Studio
# wants to render each issue *on the affected node or edge* as the user
# edits, so we need a structured target reference alongside the message.
#
# Kept additive: ValidationFinding is a richer ValidationIssue. The
# existing /network/save endpoint still returns the flat ValidationReport;
# the new /network/validate/stream endpoint yields ValidationFinding
# objects via SSE.


ValidationTargetKind = Literal["vnet", "subnet", "service", "connection", "global"]
ValidationSeverity = Literal["error", "warning", "info"]


class ValidationTarget(BaseModel):
    """Which element in the architecture a finding attaches to.

    Modelled with explicit nullable fields rather than ``dict[str, str]``
    because OpenAI strict-mode (and the FE's TypeScript discriminated
    union) is happier with a fixed shape. Only the fields relevant to
    ``kind`` are populated:

      • ``vnet``      → ``vnet``
      • ``subnet``    → ``vnet`` + ``subnet``
      • ``service``   → ``vnet`` + ``subnet`` + ``service`` (+ optional
                        ``service_index`` when the name isn't unique)
      • ``connection``→ ``connection_index``
      • ``global``    → all None (whole-arch concerns: pattern, naming, …)
    """

    kind: ValidationTargetKind
    vnet: str | None = None
    subnet: str | None = None
    service: str | None = None
    service_index: int | None = None
    connection_index: int | None = None


class ValidationFinding(BaseModel):
    """One issue with a structured pointer at its target element.

    Adds ``target`` to the legacy ``ValidationIssue`` shape and widens
    ``severity`` to include ``info`` so the validator can emit CAF /
    Well-Architected hints (not failures, just nudges) without breaking
    the existing strict "error vs warning" gate. The legacy
    ``ValidationReport.ok`` field still flips only on ``error`` findings.
    """

    severity: ValidationSeverity
    code: str = Field(..., description="Stable code, e.g. 'CIDR_OVERLAP'.")
    message: str
    target: ValidationTarget


# ─── Output of the branching strategy agent ─────────────────────────


BranchingModel = Literal["trunk-based", "gitflow", "release-flow", "github-flow"]


class BranchType(BaseModel):
    """One kind of branch in the strategy (e.g. main, feature/*, release/*)."""

    name: str = Field(..., description="Logical name, e.g. 'main', 'feature/*', 'release/*'")
    purpose: str = Field(..., description="What this branch is for, one line")
    base: str = Field(..., description="Branch this is cut from, e.g. 'main'")
    lifetime: str = Field(
        ...,
        description="How long this branch lives (e.g. 'permanent', '< 3 days', 'until release')",
    )
    naming_pattern: str = Field(..., description="Regex or glob, e.g. 'feature/<ticket-id>-<slug>'")


class EnvironmentBranch(BaseModel):
    """Which branch deploys to which environment.

    Modelled as a list of pairs (not a `dict[str, str]`) because OpenAI
    strict-mode response_format rejects free-form dictionaries — every
    object must have a fixed `properties` set with full `required`. Pairs
    are the strict-mode-compatible workaround.
    """

    environment: str = Field(..., description="Env name from spec, e.g. 'dev', 'staging', 'prod'")
    branch: str = Field(
        ...,
        description="Branch (or tag pattern) that deploys here, e.g. 'main', 'release/*', 'tag v*'",
    )


class BranchingStrategy(BaseModel):
    """Structured git branching strategy generated for the customer."""

    model: BranchingModel
    rationale: str = Field(
        ..., description="2–4 sentence justification grounded in the spec's scale and workloads"
    )
    branch_types: list[BranchType] = Field(default_factory=list)
    protected_branches: list[str] = Field(
        default_factory=list,
        description="Branches that require PR + review + status checks (e.g. ['main', 'release/*'])",
    )
    pr_policy: str = Field(
        ...,
        description="One paragraph: required reviewers, status checks, merge style (squash/rebase/merge-commit)",
    )
    release_cadence: str = Field(
        ..., description="One line: e.g. 'continuous to dev, weekly to prod with change advisory'"
    )
    tagging_convention: str = Field(
        ..., description="SemVer pattern, e.g. 'v<major>.<minor>.<patch>' + when to bump each"
    )
    hotfix_flow: str = Field(
        ..., description="How urgent prod patches are branched, reviewed, deployed, back-merged"
    )
    environments_to_branch_map: list[EnvironmentBranch] = Field(
        default_factory=list,
        description=(
            "One entry per environment from spec.environments. Each entry is "
            "{environment, branch}. Example: "
            "[{'environment':'dev','branch':'main'}, "
            "{'environment':'staging','branch':'release/*'}, "
            "{'environment':'prod','branch':'tag v*'}]"
        ),
    )

    @classmethod
    def json_schema_for_llm(cls) -> dict:
        schema = cls.model_json_schema()
        _add_no_additional_properties(schema)
        return schema


# ─── Output of the policy agent ──────────────────────────────────────


PolicyKind = Literal["azure-policy", "opa-rego", "azure-built-in", "guardrail"]
PolicyScope = Literal["management-group", "subscription", "resource-group", "tenant"]
PolicyEffect = Literal["Deny", "Audit", "DeployIfNotExists", "Modify", "AuditIfNotExists"]


class PolicyItem(BaseModel):
    """One policy/guardrail entry in the bundle."""

    name: str = Field(..., description="Short, kebab-case ID, e.g. 'require-private-endpoints'")
    kind: PolicyKind
    scope: PolicyScope
    effect: PolicyEffect = Field(
        ..., description="Enforcement effect. Deny for hard guardrails, Audit for visibility-only."
    )
    description: str = Field(..., description="One paragraph: what this enforces and why")
    rationale: str = Field(
        ...,
        description="Which compliance regime / must-have from the spec this addresses (cite by name)",
    )
    rule_snippet: str = Field(
        ...,
        description=(
            "Representative policy body — JSON for azure-policy, rego for opa-rego. "
            "Short (under ~30 lines); the platform team will expand at apply-time."
        ),
    )


class PolicyBundle(BaseModel):
    """Bundle of policies + guardrails generated for the customer."""

    summary: str = Field(
        ..., description="2–4 sentence overview of the guardrail posture this enforces"
    )
    items: list[PolicyItem] = Field(default_factory=list)
    enforcement_strategy: str = Field(
        ...,
        description=(
            "One paragraph: how policies are rolled out (Audit → Deny ramp, exemption process, "
            "who owns drift remediation)"
        ),
    )
    assumptions: list[str] = Field(default_factory=list)

    @classmethod
    def json_schema_for_llm(cls) -> dict:
        schema = cls.model_json_schema()
        _add_no_additional_properties(schema)
        return schema


# ─── Output of the IaC agent ─────────────────────────────────────────


IaCTool = Literal["terraform", "bicep", "pulumi"]


class TerraformVariable(BaseModel):
    """One input variable a module exposes."""

    name: str = Field(..., description="snake_case, e.g. 'location'")
    type: str = Field(..., description="HCL type, e.g. 'string', 'list(string)', 'map(any)'")
    description: str
    default: str | None = Field(default=None, description="HCL literal as a string, or null")


class TerraformModule(BaseModel):
    """One Terraform module in the proposed repo layout."""

    name: str = Field(..., description="Module dir name, e.g. 'network-hub', 'databricks-workspace'")
    purpose: str = Field(..., description="One line: what this module deploys")
    resource_kinds: list[str] = Field(
        default_factory=list,
        description="Azure resource types deployed, e.g. ['azurerm_virtual_network','azurerm_subnet']",
    )
    variables: list[TerraformVariable] = Field(default_factory=list)
    depends_on: list[str] = Field(
        default_factory=list,
        description="Other module names this depends on, e.g. ['network-hub']",
    )
    representative_hcl: str = Field(
        ...,
        description=(
            "A short, representative HCL snippet (resource + locals + a variable) — "
            "NOT the full module. The platform team expands at apply time."
        ),
    )


class IaCBundle(BaseModel):
    """Bundle of IaC modules + repo structure generated for the customer."""

    tool: IaCTool
    summary: str = Field(..., description="2–4 sentences explaining the module decomposition")
    repo_layout: list[str] = Field(
        default_factory=list,
        description=(
            "Posix paths the IaC repo should contain, e.g. "
            "['modules/network-hub/', 'envs/dev/main.tf', 'envs/prod/main.tf']"
        ),
    )
    modules: list[TerraformModule] = Field(default_factory=list)
    state_backend: str = Field(
        ...,
        description=(
            "One paragraph: remote state backend (azurerm storage account + container), "
            "naming, locking, env separation"
        ),
    )
    naming_convention: str = Field(
        ...,
        description=(
            "Resource naming pattern, e.g. '<workload>-<env>-<region>-<resource>' "
            "with examples"
        ),
    )
    assumptions: list[str] = Field(default_factory=list)

    @classmethod
    def json_schema_for_llm(cls) -> dict:
        schema = cls.model_json_schema()
        _add_no_additional_properties(schema)
        return schema


# ─── Output of the CI/CD agent ───────────────────────────────────────


CICDPlatform = Literal["github-actions", "azure-pipelines", "gitlab-ci", "jenkins"]
WorkloadType = Literal[
    "terraform",
    "aks",
    "app-service",
    "adf",
    "databricks-dab",
    "synapse",
    "functions",
    "static-web-app",
    "container-app",
]


class PipelineStage(BaseModel):
    """One stage in a pipeline (build, test, plan, apply, deploy)."""

    name: str = Field(..., description="e.g. 'build', 'lint', 'terraform-plan', 'deploy-dev'")
    steps: list[str] = Field(
        default_factory=list,
        description="Imperative step descriptions, one per bullet",
    )
    runs_on: str = Field(
        ..., description="Runner label, e.g. 'ubuntu-latest', 'self-hosted-azure-linux'"
    )
    needs_approval: bool = Field(
        default=False, description="True for prod / regulated deploys"
    )


class PipelineTemplate(BaseModel):
    """One pipeline definition the customer's repo would contain."""

    name: str = Field(..., description="File name, e.g. 'ci-terraform.yml', 'cd-aks.yml'")
    workload: WorkloadType
    trigger_paths: list[str] = Field(
        default_factory=list,
        description="Path globs that fire this pipeline, e.g. ['infra/**', 'envs/**/*.tf']",
    )
    branches: list[str] = Field(
        default_factory=list,
        description="Branch filters, e.g. ['main', 'release/*']",
    )
    stages: list[PipelineStage] = Field(default_factory=list)
    required_secrets: list[str] = Field(
        default_factory=list,
        description="Secret names this pipeline expects, e.g. ['ARM_CLIENT_ID','ARM_TENANT_ID']",
    )
    environments_promoted: list[str] = Field(
        default_factory=list,
        description="Envs this pipeline promotes through, in order, e.g. ['dev','staging','prod']",
    )


class CICDBundle(BaseModel):
    """Bundle of CI/CD pipeline templates generated for the customer."""

    platform: CICDPlatform
    summary: str = Field(..., description="2–4 sentences on the pipeline strategy")
    pipelines: list[PipelineTemplate] = Field(default_factory=list)
    branching_alignment: str = Field(
        ...,
        description=(
            "One paragraph: how these pipelines align with the branching strategy "
            "(which branch fires which pipeline, when manual approvals gate prod)"
        ),
    )
    approval_policy: str = Field(
        ...,
        description=(
            "One paragraph: who approves prod deploys, change-advisory cadence, "
            "rollback procedure"
        ),
    )
    secrets_management: str = Field(
        ...,
        description="One paragraph: where secrets live (Key Vault, OIDC federated creds, etc.)",
    )
    assumptions: list[str] = Field(default_factory=list)

    @classmethod
    def json_schema_for_llm(cls) -> dict:
        schema = cls.model_json_schema()
        _add_no_additional_properties(schema)
        return schema


def _add_no_additional_properties(schema: dict) -> None:
    """Recursively set additionalProperties=false on every object schema."""
    if isinstance(schema, dict):
        if schema.get("type") == "object":
            schema["additionalProperties"] = False
            # OpenAI strict mode also requires all keys in `required`
            props = schema.get("properties", {})
            schema["required"] = list(props.keys())
        for v in schema.values():
            if isinstance(v, dict):
                _add_no_additional_properties(v)
            elif isinstance(v, list):
                for item in v:
                    if isinstance(item, dict):
                        _add_no_additional_properties(item)


# ─── Service extractor (Planning Step 1 → Step 2) ──────────────────
#
# Input is the user's free-text objective + the target cloud. Output
# is the structured list the planner and the Architecture Studio
# consume. Replaces / augments the regex-only detectNamedServices in
# `ui/features/ai-workspace/plan-gen.ts` + `sample-arch.ts`.
#
# Placement + environments are the two pieces the regex path couldn't
# do reliably — the LLM reads sentence structure ("in the hub keep
# the WAF…", "in each spoke deploy …") and resolves them per-service.


ServiceCategory = Literal[
    "compute",
    "data",
    "ai",
    "storage",
    "security",
    "networking",
    "observability",
    "integration",
    "ai-foundry",
]


ServicePlacement = Literal["hub", "spoke", "either", "standalone"]


class ExtractedService(BaseModel):
    """One service the agent extracted from the objective."""

    name: str = Field(
        ...,
        description=(
            "Canonical service name. For Azure use the catalog names: "
            "'Azure Kubernetes Service', 'Application Gateway', "
            "'API Management', 'Azure Container Registry', 'Azure Key "
            "Vault', 'Virtual Machine', 'Azure Databricks Workspace', "
            "'ADLS Gen2', 'Azure SQL Database', 'Azure Cosmos DB', "
            "'App Service', 'Azure Functions', 'Storage Account', "
            "'Azure Synapse Analytics', 'Azure Data Factory', "
            "'Log Analytics Workspace', 'Azure OpenAI', 'Azure AI "
            "Search', 'Azure AI Foundry', 'Application Gateway (WAF "
            "v2)', 'Azure Front Door', 'Azure Firewall', 'Azure "
            "Bastion'."
        ),
    )
    category: ServiceCategory = Field(
        ..., description="Bucket the canvas uses for icon + subnet placement."
    )
    placement: ServicePlacement = Field(
        ...,
        description=(
            "Where this service lives in a hub-and-spoke topology. "
            "'hub' = in the hub VNet, 'spoke' = in every spoke (or "
            "the env-specific spokes listed in `environments`), "
            "'either' = brief didn't say (canvas decides), "
            "'standalone' = no VNet (PaaS public endpoint)."
        ),
    )
    environments: list[str] = Field(
        default_factory=list,
        description=(
            "Lower-case env labels the service belongs in: 'dev', "
            "'qa', 'uat', 'staging', 'prod'. Use ['all'] when the "
            "service appears in every env. Use [] only when "
            "placement is 'hub' (the hub is env-agnostic)."
        ),
    )
    count: int = Field(
        default=1, ge=1, le=20,
        description="How many of this service the user asked for. Most are 1.",
    )
    reason: str = Field(
        ...,
        description=(
            "Short quote or paraphrase from the brief that triggered "
            "this extraction. The UI shows it as the 'why' tooltip "
            "so users can audit the agent's reading of their text."
        ),
    )


class ServiceExtraction(BaseModel):
    """Top-level result the agent returns."""

    services: list[ExtractedService] = Field(
        default_factory=list,
        description="One entry per distinct service mentioned in the brief.",
    )
    topology_hint: Literal["hub-spoke", "single-vnet", "public", "unspecified"] = Field(
        default="unspecified",
        description=(
            "Did the brief explicitly ask for hub-spoke? 'public' = "
            "the user said no VNet / PaaS-only. 'unspecified' = the "
            "brief didn't say, let the planner default."
        ),
    )
    detected_environments: list[str] = Field(
        default_factory=list,
        description=(
            "Lower-case env labels mentioned in the brief: dev / qa "
            "/ uat / staging / prod. Empty when the brief is "
            "single-env."
        ),
    )
    dr_region: str = Field(
        default="",
        description=(
            "Disaster-recovery region when the brief asks for it "
            "(phrases: 'DR', 'disaster recovery', 'multi-region', "
            "'cross-region failover', 'paired region', 'with DR in "
            "<region>'). Use the canonical Azure region name "
            "('West Europe', 'East US', 'Central US', etc.) — usually "
            "the geo-paired region of the primary. Empty when the "
            "brief doesn't ask for DR. DR is a REGION concept, NOT a "
            "new env: the canvas mirrors the primary hub-spoke "
            "topology into this region and peers them; do NOT emit a "
            "'dr' entry under detected_environments."
        ),
    )
    notes: str = Field(
        default="",
        description=(
            "One-line note about anything the agent couldn't confidently "
            "place (e.g. 'WAF mentioned but no SKU specified — defaulted "
            "to Application Gateway WAF v2'). Shown as a tooltip in the "
            "QA section."
        ),
    )

    @classmethod
    def json_schema_for_llm(cls) -> dict:
        schema = cls.model_json_schema()
        _add_no_additional_properties(schema)
        return schema
