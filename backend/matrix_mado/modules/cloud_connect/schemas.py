"""Pydantic shapes for the Cloud Connect / Assess module.

Strict-mode JSON schemas — list-of-Pair for any free-form k/v so
OpenAI's structured-output strict mode accepts them. The discovered-
resource model maps cleanly to the existing
`modules.agents.schemas.NetworkArchitecture` so Studio + Catalog +
Kubernetes + SRE all consume scan results unchanged.
"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

# ── Cloud taxonomy ─────────────────────────────────────────────────────────
CloudKind = Literal["azure", "aws"]  # Q1 v1 scope; GCP + Databricks Q2+

ConnectionStatus = Literal[
    "draft",        # form filled, not yet tested
    "connected",    # last test passed
    "auth_failed",  # last test failed (creds wrong / expired)
    "scope_failed", # creds OK but missing required read-only permissions
    "error",        # transient failure (network / SDK)
]

ScanStatus = Literal[
    "queued",
    "running",
    "done",
    "failed",
]

Severity = Literal["info", "warn", "high", "critical"]
FindingDomain = Literal["risk", "cost", "compliance"]


# ── Free-form k/v carrier (strict-mode-friendly) ───────────────────────────
class KeyValue(BaseModel):
    key: str
    value: str


# ── Auth payloads (variants per cloud + AWS sub-variant) ───────────────────
class AzureSpAuth(BaseModel):
    """Azure service-principal auth. Customer creates via
    `az ad sp create-for-rbac --role Reader --scopes /subscriptions/<id>`
    and pastes the four fields once. We never expose `client_secret`
    back to the browser after submit."""

    kind: Literal["azure_sp"] = "azure_sp"
    tenant_id: str = Field(..., description="Azure tenant (directory) id.")
    client_id: str = Field(..., description="App registration client id.")
    client_secret: str = Field(..., description="App registration client secret. Encrypted at rest.")
    subscription_id: str = Field(..., description="Subscription to scan.")


class AwsAccessKeyAuth(BaseModel):
    """AWS IAM access-key auth. Long-lived credentials, simplest to
    onboard. We always recommend the AssumeRole variant in the UI."""

    kind: Literal["aws_access_key"] = "aws_access_key"
    access_key_id: str
    secret_access_key: str = Field(..., description="Encrypted at rest.")
    default_region: str = Field(default="us-east-1")


class AwsAssumeRoleAuth(BaseModel):
    """AWS STS AssumeRole with external-id — recommended. Customer
    creates an IAM role with our principal as trust + our external-id
    as condition; MATRIX never holds a long-lived secret."""

    kind: Literal["aws_assume_role"] = "aws_assume_role"
    role_arn: str
    external_id: str
    default_region: str = Field(default="us-east-1")


# Discriminated union — the storage layer picks the right one at decode.
AuthPayload = AzureSpAuth | AwsAccessKeyAuth | AwsAssumeRoleAuth


# ── Connection (the row in Connections tab) ────────────────────────────────
class ConnectionDraft(BaseModel):
    """Inbound payload for POST /api/cloud-connect/connections."""

    label: str = Field(..., min_length=1, max_length=80, description="Display name in the Connections table.")
    cloud: CloudKind
    auth: AuthPayload


class ConnectionInfo(BaseModel):
    """Outbound shape for GET /api/cloud-connect/connections — secrets
    redacted. Returned by every list/get/test/scan call."""

    id: str
    label: str
    cloud: CloudKind
    auth_kind: Literal["azure_sp", "aws_access_key", "aws_assume_role"]
    status: ConnectionStatus
    scope_summary: str = Field(default="", description="One-liner — 'sub: prod-payments · 18 regions enabled' once tested.")
    last_tested_at: str | None = None
    last_scanned_at: str | None = None
    detail: str = Field(default="", description="Last status message — error string, scope notes.")
    # Non-secret scope identifiers surfaced so downstream modules (Cost
    # Live, Governance, Drift) can call the right cloud API without
    # re-fetching credentials. Azure sub id is not a secret (visible in
    # every ARM URL); AWS default_region is trivially public. The
    # actual keys / secrets are NEVER included here — decrypt happens
    # server-side only when a scan / probe / query fires.
    subscription_id: str | None = Field(default=None, description="Azure subscription id (azure_sp only).")
    default_region: str | None = Field(default=None, description="AWS default region (aws_access_key / aws_assume_role).")


class ConnectionList(BaseModel):
    connections: list[ConnectionInfo] = Field(default_factory=list)


class ConnectionEditPrefill(BaseModel):
    """Outbound shape for GET /connections/{id}/edit-prefill.

    Returns the *non-secret* auth fields so the Edit modal can show
    the user what was previously stored (tenant id, client id,
    subscription id, region) without making them re-look-up those
    values. The actual secret (`client_secret` / `secret_access_key`)
    is NEVER returned — the user must re-paste it. That's the entire
    point of treating those fields as write-only at the API layer."""

    id: str
    label: str
    cloud: CloudKind
    auth_kind: Literal["azure_sp", "aws_access_key", "aws_assume_role"]
    # Azure SP fields (populated when auth_kind == "azure_sp"):
    tenant_id: str | None = None
    client_id: str | None = None
    subscription_id: str | None = None
    # AWS access-key field (populated when auth_kind == "aws_access_key"):
    access_key_id: str | None = None
    default_region: str | None = None
    # AWS assume-role field:
    role_arn: str | None = None


class ConnectionTestResult(BaseModel):
    """Returned by POST /connections/{id}/test."""

    ok: bool
    status: ConnectionStatus
    scope_summary: str = Field(default="")
    detail: str = Field(default="")


# ── Discovered resource (Phase 2+ scanner output) ──────────────────────────
class DiscoveredResource(BaseModel):
    """Normalised shape for any cloud resource the scanner finds.

    Maps cleanly to NetworkArchitecture concepts: `vnet/vpc` + `subnet`
    drive the canvas grouping; `kind` maps to ServiceKind via the
    stencil catalog; `tags` become Catalog annotations.
    """

    id: str = Field(..., description="Stable canonical id: '{cloud}:{kind}:{native_id}'.")
    cloud: CloudKind
    kind: str = Field(..., description="Cloud-native resource type (e.g. 'Microsoft.Storage/storageAccounts' or 'aws_s3_bucket').")
    name: str
    region: str
    vnet: str | None = Field(default=None, description="Azure VNet name / AWS VPC id this resource sits in (when network-scoped).")
    subnet: str | None = None
    public: bool = Field(default=False, description="Best-effort 'reachable from the internet' flag.")
    encrypted: bool | None = Field(default=None, description="At-rest encryption when known; None when not applicable.")
    last_modified: str | None = Field(default=None, description="ISO timestamp of last change reported by the cloud.")
    tags: list[KeyValue] = Field(default_factory=list)
    # Free-form raw payload for the assessment rules + the import generator
    # to read. Pydantic doesn't allow Any in strict mode for OpenAI; here
    # the field is internal-only (never returned through an LLM-bound
    # router) so we keep it as KeyValue[] for consistency.
    raw_fields: list[KeyValue] = Field(default_factory=list)


# ── Assessment findings (Phase 4) ──────────────────────────────────────────
class AssessmentFinding(BaseModel):
    id: str = Field(..., description="Stable id — '{rule_id}:{resource_id}'.")
    rule_id: str
    domain: FindingDomain
    severity: Severity
    title: str
    detail: str = Field(..., description="One-sentence why-this-matters.")
    resource_id: str = Field(..., description="Refers back to DiscoveredResource.id.")
    remediation_hint: str = Field(default="")
    # When the rule has a concrete fix, the cost / saving / risk-reduction
    # impact in $/mo, % reduction etc.
    impact: list[KeyValue] = Field(default_factory=list)


class AssessmentReport(BaseModel):
    scan_id: str
    findings: list[AssessmentFinding] = Field(default_factory=list)
    # Quick rollups for the dashboard cards.
    high_severity_count: int = 0
    cost_saving_usd_per_month: int = 0
    compliance_gaps_count: int = 0
    executive_summary: str = Field(default="")


# ── Scan + Imports ─────────────────────────────────────────────────────────
class ScanRequest(BaseModel):
    connection_ids: list[str] = Field(..., min_length=1, description="One or more connections to scan in this run.")
    regions: list[str] = Field(default_factory=list, description="Empty list = scan every enabled region per connection.")


class ScanStatusInfo(BaseModel):
    id: str
    status: ScanStatus
    connection_ids: list[str]
    started_at: str
    finished_at: str | None = None
    resource_count: int = 0
    finding_count: int = 0
    detail: str = Field(default="")


class ScanInventory(BaseModel):
    scan_id: str
    resources: list[DiscoveredResource] = Field(default_factory=list)


class ImportBundleFile(BaseModel):
    """One file in the generated Terraform bundle."""

    path: str
    content: str
    language: Literal["hcl", "markdown"] = "hcl"


class ImportBundle(BaseModel):
    """Returned by POST /scans/{id}/imports. Mirrors the IacBundle the
    Composer's staged-bundle store consumes today."""

    scan_id: str
    files: list[ImportBundleFile] = Field(default_factory=list)
    primary: str = Field(default="main.tf")
    resource_count: int = 0
    notes: str = Field(default="", description="Caveats for the user — unsupported resources, manual follow-ups.")


class ImportRequest(BaseModel):
    """Optional body for POST /scans/{id}/imports. Empty payload =
    include every resource MATRIX has a Terraform mapping for. When
    `resource_ids` is set, only those resources are included — the UI
    uses this for the per-row "Codify" flow."""

    resource_ids: list[str] = Field(default_factory=list)
