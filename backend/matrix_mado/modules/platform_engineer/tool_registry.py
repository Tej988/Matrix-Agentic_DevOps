"""Declarative tool registry for the Matrix AI Platform Engineer.

C2 ships **read-only descriptors** — the agent names tools in its
``implementation_plan``; the UI renders each step as a card with the
right risk tier; the orchestrator (C3/C4) wires execution later.

Keeping the registry as data (not function pointers) means:
- the agent's persona is rendered with the full tool list per turn
  (the user message has an ``## Available tools`` block), so the model
  always picks from real names — no hallucinated tools;
- the frontend reads the same list to render tool-call cards with
  matching icons + risk badges;
- adding a tool = appending one entry here; no orchestrator change.

The actual implementations live in the existing per-module agents +
the cloud-ops catalog (BE C4, planned). For C2, ``tool="advisory"``
is the default for steps that don't need execution.
"""
from __future__ import annotations

from typing import Literal

# ``typing.TypedDict`` doesn't work with Pydantic's TypeAdapter on
# Python < 3.12 (Pydantic raises PydanticUserError asking for
# typing_extensions.TypedDict). Use the back-port so the FastAPI
# response_model for /tools serialises correctly.
from typing_extensions import TypedDict

ToolRiskTier = Literal["read", "write", "approval"]

# Workspace mode each tool serves. ``build`` = greenfield design /
# IaC / shipping. ``operate`` = brownfield IT4IT / SRE / live infra.
# ``hybrid`` = the tool is useful regardless of mode (e.g. read
# queries, Matrix-AI-meta tools). Matrix AI uses this to weight
# tool selection in its plan generation — Build-mode runs lean on
# Operate-only tools and vice versa.
ToolMode = Literal["build", "operate", "hybrid"]


class ToolSpec(TypedDict, total=False):
    """One Matrix AI tool. ``modes`` is optional in the registry
    literal — populated at lookup-time via ``tool_modes()`` so we
    don't bloat each entry. The TypedDict fields above ``modes`` are
    required; ``modes`` defaults to ``["hybrid"]`` (available in
    both modes) for any tool not explicitly classified."""

    id: str
    label: str
    description: str
    risk_tier: ToolRiskTier
    wraps: str   # which existing module/agent/SDK this calls in C3+
    modes: list[ToolMode]   # workspace modes that prioritise this tool


# ─── Tool → mode classifier ──────────────────────────────────────────
#
# Matrix AI is the **bridge** between Build and Operate journeys —
# the same agent answers both, but it weights tool selection by the
# current workspace mode. The classifier below tags each tool:
#
#   build   — design / IaC / shipping side. Surfaced first when the
#             workspace is in Build mode; hidden from Operate-mode
#             tool lists unless the user explicitly references them.
#   operate — investigation / remediation / live-infra side.
#             Surfaced first in Operate; hidden from Build.
#   hybrid  — useful in both (docs, navigation, advisory, app-level
#             refactors). Always included in the rendered tool list.
#
# Keeping the mapping in code (vs per-entry literal) means adding a
# tool needs editing the registry plus one line here. Worth it — the
# registry stays scannable + the mode story stays in one place.

_TOOL_MODES: dict[str, list[ToolMode]] = {
    # Build-side tools — design, generate, refactor architecture.
    "design_architecture":            ["build"],
    "generate_terraform":             ["build"],
    "generate_pipeline":              ["build"],
    "portal.create_project":          ["build"],
    "portal.create_architecture":     ["build"],
    "arch.add_vnet":                  ["build"],
    "arch.add_subnet":                ["build"],
    "arch.add_service":               ["build"],
    "arch.add_connection":            ["build"],
    "arch.add_resource_group":        ["build"],
    "arch.rename_vnet":               ["build"],
    "arch.duplicate_into_env":        ["build"],
    "arch.merge":                     ["build"],
    "arch.rename_service_everywhere": ["build"],
    "project.migrate_cloud":          ["build"],
    "iac.generate_terraform":         ["build"],
    "gh.open_pr":                     ["build"],
    "apply_iac_plan":                 ["build", "operate"],   # both can apply
    "open_pull_request":              ["build"],
    # Operate-side tools — investigation + remediation.
    "investigate_incident":           ["operate"],
    "query_cloud_inventory":          ["operate", "build"],   # build uses for read-only audits
    "execute_cloud_op":               ["operate"],
    # Hybrid — useful everywhere.
    "validate_policy":                ["build", "operate"],
    "analyze_costs":                  ["build", "operate"],
    "query_microsoft_learn":          ["build", "operate"],
    "workspace.archive_project":      ["build", "operate"],
    "portal.navigate":                ["build", "operate"],
    "advisory":                       ["build", "operate"],
}


def tool_modes(tool_id: str) -> list[ToolMode]:
    """Return the modes a tool serves. Unknown ids default to
    hybrid (``["build", "operate"]``) so a new tool added to the
    registry without a classifier entry still works in both modes."""
    return _TOOL_MODES.get(tool_id, ["build", "operate"])


# ─── Registry ────────────────────────────────────────────────────────


TOOL_REGISTRY: list[ToolSpec] = [
    # ── Read tools — auto-run, no approval ──
    {
        "id": "design_architecture",
        "label": "Design architecture",
        "description": (
            "Generate a multi-cloud network architecture from a business "
            "requirement. Returns VNet/VPC layout, subnets, services, "
            "connectivity, and security controls."
        ),
        "risk_tier": "read",
        "wraps": "modules.build.agents.network",
    },
    {
        "id": "generate_terraform",
        "label": "Generate Terraform / OpenTofu",
        "description": (
            "Emit a multi-file Terraform bundle for a given architecture, "
            "with modules, variables, providers, and a state-backend block."
        ),
        "risk_tier": "read",
        "wraps": "modules.build.agents.iac",
    },
    {
        "id": "generate_pipeline",
        "label": "Generate CI/CD pipeline",
        "description": (
            "Emit a GitHub Actions / GitLab / Jenkins pipeline with "
            "automated test, security-scan, approval, and rollback stages."
        ),
        "risk_tier": "read",
        "wraps": "modules.build.agents.cicd",
    },
    {
        "id": "validate_policy",
        "label": "Validate against policy",
        "description": (
            "Run a Terraform plan + arch against the enabled policy "
            "bundle (CAF tags, encryption-at-rest, public-IP rules, etc) "
            "and surface violations + suggested fixes."
        ),
        "risk_tier": "read",
        "wraps": "modules.build.agents.policy",
    },
    {
        "id": "investigate_incident",
        "label": "Investigate an incident",
        "description": (
            "Pull logs + metrics + recent deployments for a given service "
            "or ticket, run the SRE triage + RCA agents, return a "
            "ranked hypothesis list with confidence levels."
        ),
        "risk_tier": "read",
        "wraps": "modules.operate.sre + modules.operate.l1_ops",
    },
    {
        "id": "query_cloud_inventory",
        "label": "Query live cloud inventory",
        "description": (
            "Read-only AWS / Azure / GCP inventory via the connected "
            "cloud accounts — instances, RDS, S3, EKS, VNets, RGs, "
            "subscriptions. Never writes."
        ),
        "risk_tier": "read",
        "wraps": "modules.operate.cloud_connect",
    },
    {
        "id": "analyze_costs",
        "label": "Analyse costs",
        "description": (
            "Pull current spend, idle / underutilised / oversized "
            "resources, and unused storage. Return a ranked savings list."
        ),
        "risk_tier": "read",
        "wraps": "modules.finops (future)",
    },
    {
        "id": "query_microsoft_learn",
        "label": "Query Microsoft Learn docs",
        "description": (
            "Search + fetch official Azure / Microsoft documentation for "
            "code samples + best practices. Useful for grounding "
            "Azure-specific answers."
        ),
        "risk_tier": "read",
        "wraps": "mcp.microsoft_learn",
    },
    # ── App-level refactor tools (Layer 2) — execute client-side ──
    # These act across architectures + across projects: merge two
    # arches into one, migrate a project to a different cloud,
    # archive unused projects, rename a service across every arch in
    # a project. Higher-risk than per-canvas tools — the executor
    # gates every one behind the same approval flow.
    {
        "id": "arch.duplicate_into_env",
        "label": "Duplicate an architecture into another environment",
        "description": (
            "Clone an architecture (canvas + layout) into a target "
            "environment within the same project. Args: projectId "
            "(use 'active'), sourceArchId, targetEnvId (use 'default' "
            "for the project's first env), newName. The new arch "
            "becomes the active selection."
        ),
        "risk_tier": "write",
        "wraps": "ui/lib/projects.addArchitecture (clone source.arch + layout)",
    },
    {
        "id": "arch.merge",
        "label": "Merge two architectures",
        "description": (
            "Combine the VNets + connections of two architectures. "
            "Args: projectId (use 'active'), sourceEnvId, "
            "sourceArchId, targetEnvId, targetArchId, strategy "
            "(into-target | into-target-prefer-source). Collisions "
            "by VNet name are resolved per the strategy; new VNets "
            "from source are appended to target. The source "
            "architecture is left untouched."
        ),
        "risk_tier": "write",
        "wraps": "ui/lib/projects + arch-editor mutators",
    },
    {
        "id": "project.migrate_cloud",
        "label": "Migrate a project to a different cloud",
        "description": (
            "Change a project's cloud (azure | aws | gcp) and "
            "propagate the new cloud label to every VNet on every "
            "architecture in the project. Args: projectId (use "
            "'active'), targetCloud. Does NOT translate cloud-"
            "specific resource kinds — that is a follow-up step."
        ),
        "risk_tier": "write",
        "wraps": "ui/lib/projects.updateProject + per-VNet rewrites",
    },
    {
        "id": "workspace.archive_project",
        "label": "Archive a project",
        "description": (
            "Soft-archive a project so it disappears from the "
            "default project list. Reversible. Args: projectId. "
            "Useful when the agent identifies a stale or dead "
            "project in the workspace audit."
        ),
        "risk_tier": "write",
        "wraps": "ui/lib/projects.archiveProject",
    },
    {
        "id": "arch.rename_service_everywhere",
        "label": "Rename a service across every architecture in a project",
        "description": (
            "Cross-architecture refactor: rename every service whose "
            "current name matches ``oldName`` to ``newName``, in "
            "every architecture under the project. Args: projectId "
            "(use 'active'), oldName, newName. Skips silently when "
            "the old name isn't found in a given arch."
        ),
        "risk_tier": "write",
        "wraps": "ui/lib/projects.updateArchitecture (per-arch walk)",
    },
    # ── Portal-level write tools (Layer 1) — execute client-side ──
    # These let Matrix AI operate the portal itself, not just answer.
    # Persona is now "Senior Principal Platform Engineer for the Matrix
    # portal" — it can create projects, spin up architectures, and
    # navigate the user wherever the next action lives.
    {
        "id": "portal.create_project",
        "label": "Create a new project",
        "description": (
            "Create a brand-new project in the active workspace. Args: "
            "name, cloud (azure | aws | gcp). Optional: owner, region, "
            "dataClass (public | internal | confidential | restricted), "
            "iacFormat (terraform | arm | cloudformation | "
            "deployment-manager). After creation, the new project is "
            "selected as active."
        ),
        "risk_tier": "write",
        "wraps": "ui/lib/projects.createProject",
    },
    {
        "id": "portal.create_architecture",
        "label": "Create an architecture under a project",
        "description": (
            "Add a named architecture to a project's environment. "
            "Args: projectId (use 'active' for the current project), "
            "envId (use 'default' for the project's default env), "
            "name, "
            "brief (OPTIONAL — a natural-language description of the "
            "workload, e.g. 'Databricks lakehouse + Azure OpenAI for a "
            "retail analytics POC'. When supplied, the architecture is "
            "generated from this brief via the /api/agents/intent + "
            "/api/agents/network chain so the resulting VNets / "
            "subnets / services match what the user actually asked for "
            "— NOT a generic hub-spoke template), "
            "kind (OPTIONAL fallback when brief is absent — blank | "
            "infrastructure | data | cicd | monitoring | security; "
            "seeds a static starter template). "
            "ALWAYS prefer 'brief' when the user described the "
            "workload. Only fall back to 'kind' when the user just "
            "asked for a blank canvas or a generic shape."
        ),
        "risk_tier": "write",
        "wraps": "ui/lib/projects.addArchitecture + generateArchitectureFromPlan or buildArchitectureFromKind",
    },
    {
        "id": "portal.navigate",
        "label": "Navigate the user to a route",
        "description": (
            "Route the browser to any portal path. Args: path (e.g. "
            "'/p/<projectId>/architecture', '/p/<projectId>/operations', "
            "'/matrix-ai', '/projects'). Use 'active' as the projectId "
            "placeholder to refer to the current project."
        ),
        "risk_tier": "write",
        "wraps": "react-router navigate (via CustomEvent dispatch)",
    },
    # ── Architecture write tools (C4) — execute client-side ──
    # The frontend's tool-executor (``ui/features/matrix-ai/
    # tool-executor.ts``) dispatches these to the existing arch
    # mutators on the active project after the human Approves.
    {
        "id": "arch.add_vnet",
        "label": "Add a VNet to the active architecture",
        "description": (
            "Append a new VNet on the active architecture. Args: "
            "vnetName, cidr (e.g. '10.1.0.0/16'), region, role (hub | "
            "spoke-data | spoke-app | spoke-ai | spoke-shared | "
            "single). Args may be omitted — defaults pick a free /16 "
            "and infer role from the existing topology."
        ),
        "risk_tier": "write",
        "wraps": "ui/components/arch-editor/mutators.addVNet",
    },
    {
        "id": "arch.add_connection",
        "label": "Connect two VNets",
        "description": (
            "Add an edge between two existing VNets. Args: fromVNet, "
            "toVNet, kind (peering | expressroute | vpn | "
            "private-link | internet). Use 'peering' as the default. "
            "Connection is skipped silently if the same edge already "
            "exists."
        ),
        "risk_tier": "write",
        "wraps": "ui/components/arch-editor/mutators.addConnection",
    },
    {
        "id": "arch.add_resource_group",
        "label": "Add an Azure Resource Group",
        "description": (
            "Add a new Azure Resource Group with one starter VNet "
            "inside. Args: rgName, vnetName. Azure-only — silently "
            "no-ops on AWS/GCP arches."
        ),
        "risk_tier": "write",
        "wraps": "ui/components/arch-editor/mutators.addResourceGroup",
    },
    {
        "id": "arch.add_service",
        "label": "Add service to architecture",
        "description": (
            "Append a new service node to the named subnet inside the "
            "named VNet on the active architecture. Args: vnetName, "
            "subnetName, serviceKind (compute | data | storage | "
            "security | network | ai | integration | monitoring), "
            "serviceName."
        ),
        "risk_tier": "write",
        "wraps": "ui/components/arch-editor/mutators.addService",
    },
    {
        "id": "arch.add_subnet",
        "label": "Add subnet to VNet",
        "description": (
            "Append a new subnet to the named VNet on the active "
            "architecture. Args: vnetName, subnetName, purpose "
            "(app | data | private-endpoint | firewall | gateway | "
            "ai-foundry | shared | management)."
        ),
        "risk_tier": "write",
        "wraps": "ui/components/arch-editor/mutators.addSubnet",
    },
    {
        "id": "arch.rename_vnet",
        "label": "Rename a VNet",
        "description": (
            "Rename a VNet on the active architecture. Args: oldName, "
            "newName."
        ),
        "risk_tier": "write",
        "wraps": "ui/components/arch-editor/mutators.updateVNet",
    },
    # ── Server-side / IaC write tools (Layer 3) ───────────────────
    # ``iac.generate_terraform`` runs client-side (deterministic IaC
    # synthesis from the canvas) + stages the bundle for the next
    # step. ``gh.open_pr`` then calls the existing /api/gitops/push
    # endpoint which holds the GitHub/GitLab/etc tokens — the network
    # call to the provider lands from the backend so the credential
    # never reaches the browser. Chain the two for end-to-end
    # "design → IaC → PR" autonomy.
    {
        "id": "iac.generate_terraform",
        "label": "Generate IaC bundle from the active architecture",
        "description": (
            "Synthesize a multi-file Terraform / CloudFormation / ARM "
            "bundle from the active architecture canvas and stage it "
            "for the next step (a gh.open_pr or composer review). "
            "Args: archId (use 'active'), format (terraform | "
            "cloudformation | arm | deployment-manager — defaults to "
            "the project's iacFormat). The bundle is deterministic "
            "(no LLM call) and visible immediately in the Composer."
        ),
        "risk_tier": "write",
        "wraps": "ui/features/architecture-studio/iac-gen.generateIacBundle + setStagedIacBundle",
    },
    {
        "id": "gh.open_pr",
        "label": "Open a PR with the staged IaC bundle",
        "description": (
            "Push the most-recently-staged IaC bundle to a branch on "
            "the configured Git provider and open a PR. Args: "
            "provider (github | gitlab | bitbucket | azure_devops; "
            "defaults to github), title, body, branch (optional — "
            "auto-named matrix/generated-<ts> if omitted), "
            "base_branch (defaults to main), commit_message, "
            "path_prefix (defaults to 'infra'). The provider token "
            "lives server-side; the browser never sees it."
        ),
        "risk_tier": "write",
        "wraps": "ui/lib/api/gitops.pushToProvider → backend /api/gitops/push",
    },
    # ── Server-side write tools — approval-gated (future commits) ──
    {
        "id": "apply_iac_plan",
        "label": "Apply Terraform plan",
        "description": (
            "Run ``terraform apply`` against the staged plan. ALWAYS "
            "approval-gated. Emits an apply log + state diff back."
        ),
        "risk_tier": "write",
        "wraps": "modules.iac_assistant.apply (C4)",
    },
    {
        "id": "execute_cloud_op",
        "label": "Execute a cloud operation",
        "description": (
            "Run a tier-gated cloud SDK operation (restart EC2, rotate "
            "access key, update node group, block public ACLs). The "
            "operations_catalog enforces tier; high-risk ops require "
            "explicit Approve."
        ),
        "risk_tier": "write",
        "wraps": "modules.cloud_ops (C4)",
    },
    {
        "id": "open_pull_request",
        "label": "Open a GitHub / GitLab PR",
        "description": (
            "Create a branch + commit the generated bundle + open a PR "
            "with the analysis + risks as the PR body."
        ),
        "risk_tier": "write",
        "wraps": "modules.gitops",
    },
    # ── Advisory — no execution, lives in the registry so the model
    #    can name it cleanly when a step is pure documentation. ──
    {
        "id": "advisory",
        "label": "Advisory note",
        "description": (
            "No execution. Use for steps that are conceptual — "
            "'Document the change in the runbook', 'Brief on-call before "
            "the maintenance window starts'."
        ),
        "risk_tier": "read",
        "wraps": "—",
    },
]


def render_tool_block(mode: ToolMode = "hybrid") -> str:
    """Markdown rendering of the registry — appended to the user
    message so the model picks tool ids from the real list.

    When ``mode`` is ``"build"`` or ``"operate"``, the rendering
    splits the registry into a **prioritised** section (tools whose
    classifier includes the active mode) and a **secondary** section
    (everything else). The model is told to prefer the prioritised
    list, but still has access to the full set when a cross-mode
    action is genuinely the right call — Matrix AI is the bridge,
    not a wall.
    """
    if mode == "hybrid":
        out: list[str] = ["## Available tools\n"]
        for t in TOOL_REGISTRY:
            out.append(
                f"- **`{t['id']}`** ({t['risk_tier']}) — {t['label']}: "
                f"{t['description']}"
            )
        return "\n".join(out) + "\n"

    primary: list[str] = []
    secondary: list[str] = []
    for t in TOOL_REGISTRY:
        line = (
            f"- **`{t['id']}`** ({t['risk_tier']}) — {t['label']}: "
            f"{t['description']}"
        )
        if mode in tool_modes(t["id"]):
            primary.append(line)
        else:
            secondary.append(line)

    mode_label = "Build" if mode == "build" else "Operate"
    return (
        f"## Available tools — prefer {mode_label}-mode\n"
        f"### Primary ({mode_label} workspace)\n"
        + "\n".join(primary)
        + "\n\n### Secondary (cross-mode — use only when the user's "
        "intent genuinely crosses journeys)\n"
        + "\n".join(secondary)
        + "\n"
    )


def get_tool(tool_id: str) -> ToolSpec | None:
    """Lookup by id — used by the router to attach metadata to each
    implementation step before returning the response to the UI.
    The returned spec includes the ``modes`` field populated from
    the classifier, even when the literal didn't set it."""
    for t in TOOL_REGISTRY:
        if t["id"] == tool_id:
            return {**t, "modes": tool_modes(tool_id)}
    return None
