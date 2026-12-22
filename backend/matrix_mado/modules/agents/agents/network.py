"""Network architecture agent.

Three responsibilities, intentionally co-located:

1. `generate_network_architecture(spec)` — LLM call. Returns a structured
   `NetworkArchitecture` (vnets, subnets, services, connections).

2. `validate_network(arch)` — pure-Python deterministic validator. Checks
   CIDR overlap, subnet containment, orphan service references, and that
   every service name resolves against the Azure stencil catalog.

3. `to_drawio_xml(arch)` — pure-Python deterministic drawio XML emitter.
   Uses `layout.compute_layout()` to position region containers, hub-on-top
   per region, spokes below; services rendered with real Azure stencil
   shapes. Output is valid drawio XML that opens in app.diagrams.net.

The split lets the validator and emitter be unit-tested without spending tokens.
"""
from __future__ import annotations

import ipaddress
from collections.abc import Iterator
from pathlib import Path
from xml.sax.saxutils import escape as xml_escape

import structlog

from ....core import run_structured_agent
from ....llm import LLMUsage
from ....settings import settings
from ..layout import compute_layout
from ..schemas import (
    NetworkArchitecture,
    StructuredSpec,
    ValidationFinding,
    ValidationIssue,
    ValidationReport,
    ValidationTarget,
)
from ..stencils import StencilDef, catalog_for_prompt, lookup

log: structlog.stdlib.BoundLogger = structlog.get_logger()

# The network prompt is templated with the live stencil catalog at module load.
_PROMPT_PATH = Path(__file__).parent.parent / "prompts" / "network.md"
_SYSTEM_PROMPT = _PROMPT_PATH.read_text(encoding="utf-8").replace(
    "{{stencil_catalog}}", catalog_for_prompt()
)

# Special VNet names allowed in Connection refs without a matching VNet.
_VIRTUAL_VNETS = frozenset({"on-prem", "internet"})


# ─── 1. LLM agent ────────────────────────────────────────────────────


def generate_network_architecture(
    spec: StructuredSpec,
) -> tuple[NetworkArchitecture, LLMUsage]:
    """Run the network architecture agent on a confirmed spec.

    Returns the validated NetworkArchitecture + the LLMUsage record. The
    architecture is *Pydantic-valid* but may have CIDR/connection issues —
    call `validate_network()` to surface those.
    """
    user_message = f"Confirmed spec:\n```json\n{spec.model_dump_json(indent=2)}\n```"

    # Multi-region hub-spoke architectures can easily emit 30+ subnets,
    # 50+ services, 10+ connections. 4096 was leaving CIDR plans cut off
    # mid-region. 6144 gives headroom without paying for full 8192.
    #
    # temperature=0.1 is intentionally lower than other agents:
    # network arch is a constraint-satisfaction problem (no CIDR overlap,
    # subnet inside its parent VNet, service names in the stencil catalog).
    # We want determinism, not creativity — and the post-LLM validator
    # plus the self-repair loop catch anything the model still drifts on.
    return run_structured_agent(
        model=settings.agent_network_model,
        system_prompt=_SYSTEM_PROMPT,
        user_message=user_message,
        response_model=NetworkArchitecture,
        schema_name="NetworkArchitecture",
        max_tokens=6144,
        temperature=0.1,
    )


# ─── 2. Validator ────────────────────────────────────────────────────


def iter_validation_findings(arch: NetworkArchitecture) -> Iterator[ValidationFinding]:
    """Yield ``ValidationFinding`` objects one at a time.

    Each finding carries a structured ``target`` (vnet / subnet / service /
    connection / global) so the Architecture Studio can render a badge on
    the affected node or edge as the user edits.

    Yield order is intentionally "most actionable first": CIDR parse errors
    (you have a broken VNet) → CIDR overlap (high-impact, easy to spot) →
    containment → subnet-vs-subnet overlap → unknown service → connection
    refs → orphan VNets (warning). The streaming endpoint forwards each
    yield as one SSE ``validation.finding`` event so the UI surfaces them
    incrementally without waiting for the whole pass.

    All findings are also collected and reported by the legacy
    ``validate_network(arch)`` wrapper below — no behavioural change for
    existing callers.
    """
    # ─── Parse all CIDRs once; collect parse errors as errors ────
    vnet_nets: dict[str, ipaddress.IPv4Network] = {}
    subnet_nets: list[tuple[str, str, ipaddress.IPv4Network]] = []  # (vnet, subnet, net)

    for vnet in arch.vnets:
        try:
            vnet_nets[vnet.name] = ipaddress.IPv4Network(vnet.cidr, strict=False)
        except ValueError as e:
            yield ValidationFinding(
                severity="error", code="CIDR_PARSE_ERROR",
                message=f"VNet '{vnet.name}' has invalid CIDR '{vnet.cidr}': {e}",
                target=ValidationTarget(kind="vnet", vnet=vnet.name),
            )
            continue
        for subnet in vnet.subnets:
            try:
                subnet_nets.append((vnet.name, subnet.name, ipaddress.IPv4Network(subnet.cidr, strict=False)))
            except ValueError as e:
                yield ValidationFinding(
                    severity="error", code="CIDR_PARSE_ERROR",
                    message=f"Subnet '{vnet.name}/{subnet.name}' invalid CIDR '{subnet.cidr}': {e}",
                    target=ValidationTarget(kind="subnet", vnet=vnet.name, subnet=subnet.name),
                )

    # ─── VNet-vs-VNet overlap ────────────────────────────────────
    # Yield the finding on the *second* VNet of each overlap pair —
    # the FE renders the badge there. The message names both so the
    # operator can navigate either way.
    vnet_pairs = list(vnet_nets.items())
    for i, (n1, net1) in enumerate(vnet_pairs):
        for n2, net2 in vnet_pairs[i + 1 :]:
            if net1.overlaps(net2):
                yield ValidationFinding(
                    severity="error", code="CIDR_OVERLAP",
                    message=f"VNets '{n1}' ({net1}) and '{n2}' ({net2}) overlap",
                    target=ValidationTarget(kind="vnet", vnet=n2),
                )

    # ─── Subnet inside its parent VNet ───────────────────────────
    for vnet_name, subnet_name, sub_net in subnet_nets:
        parent = vnet_nets.get(vnet_name)
        if parent is None:
            continue  # parse error already reported
        if not sub_net.subnet_of(parent):
            yield ValidationFinding(
                severity="error", code="SUBNET_NOT_IN_VNET",
                message=f"Subnet '{vnet_name}/{subnet_name}' ({sub_net}) is not inside VNet CIDR {parent}",
                target=ValidationTarget(kind="subnet", vnet=vnet_name, subnet=subnet_name),
            )

    # ─── Subnet-vs-subnet overlap (within the same VNet) ─────────
    by_vnet: dict[str, list[tuple[str, ipaddress.IPv4Network]]] = {}
    for vnet_name, subnet_name, sub_net in subnet_nets:
        by_vnet.setdefault(vnet_name, []).append((subnet_name, sub_net))
    for vnet_name, subs in by_vnet.items():
        for i, (n1, net1) in enumerate(subs):
            for n2, net2 in subs[i + 1 :]:
                if net1.overlaps(net2):
                    yield ValidationFinding(
                        severity="error", code="SUBNET_OVERLAP",
                        message=f"Subnets '{vnet_name}/{n1}' and '{vnet_name}/{n2}' overlap",
                        target=ValidationTarget(kind="subnet", vnet=vnet_name, subnet=n2),
                    )

    # ─── Service names resolve to a stencil ──────────────────────
    for vnet in arch.vnets:
        for subnet in vnet.subnets:
            for idx, svc in enumerate(subnet.services):
                if lookup(svc.name) is None:
                    yield ValidationFinding(
                        severity="error", code="UNKNOWN_SERVICE",
                        message=(
                            f"Service '{svc.name}' in '{vnet.name}/{subnet.name}' "
                            f"is not in the Azure stencil catalog"
                        ),
                        target=ValidationTarget(
                            kind="service",
                            vnet=vnet.name, subnet=subnet.name,
                            service=svc.name, service_index=idx,
                        ),
                    )

    # ─── Connection refs resolve ─────────────────────────────────
    known = set(vnet_nets.keys()) | _VIRTUAL_VNETS
    for idx, c in enumerate(arch.connections):
        if c.from_vnet not in known:
            yield ValidationFinding(
                severity="error", code="UNKNOWN_VNET_REF",
                message=f"Connection from_vnet '{c.from_vnet}' is not a defined VNet",
                target=ValidationTarget(kind="connection", connection_index=idx),
            )
        if c.to_vnet not in known:
            yield ValidationFinding(
                severity="error", code="UNKNOWN_VNET_REF",
                message=f"Connection to_vnet '{c.to_vnet}' is not a defined VNet",
                target=ValidationTarget(kind="connection", connection_index=idx),
            )

    # ─── Orphan VNets (warn, not error) ──────────────────────────
    if len(arch.vnets) > 1:
        connected = {c.from_vnet for c in arch.connections} | {c.to_vnet for c in arch.connections}
        for vnet in arch.vnets:
            if vnet.name not in connected:
                yield ValidationFinding(
                    severity="warning", code="ORPHAN_VNET",
                    message=f"VNet '{vnet.name}' has no connections",
                    target=ValidationTarget(kind="vnet", vnet=vnet.name),
                )


def validate_network(arch: NetworkArchitecture) -> ValidationReport:
    """Check CIDR overlap, subnet containment, and connection refs.

    Backward-compat wrapper around ``iter_validation_findings`` — drains
    the generator and returns the legacy flat ``ValidationReport`` shape
    that the ``/network`` + ``/network/save`` endpoints (and existing
    tests) already consume. ``ok=True`` only when there are zero
    ``severity="error"`` findings.
    """
    findings = list(iter_validation_findings(arch))
    # Project each finding back to the legacy issue shape (severity is
    # narrowed: `info` would round-trip to "warning", but the current
    # validator never emits info findings).
    issues = [
        ValidationIssue(
            severity=("warning" if f.severity == "info" else f.severity),
            code=f.code,
            message=f.message,
        )
        for f in findings
    ]
    summary = {
        "vnets": len(arch.vnets),
        "subnets": sum(len(v.subnets) for v in arch.vnets),
        "services": sum(len(s.services) for v in arch.vnets for s in v.subnets),
        "connections": len(arch.connections),
    }
    ok = not any(i.severity == "error" for i in issues)
    return ValidationReport(ok=ok, issues=issues, summary=summary)


def summarize_findings(findings: list[ValidationFinding], arch: NetworkArchitecture) -> dict:
    """Build the ``validation.complete`` SSE payload — counts + summary.

    Kept here (not in the router) so the same shape is reusable from
    tests + any future internal caller without depending on FastAPI."""
    return {
        "ok": not any(f.severity == "error" for f in findings),
        "issue_count": len(findings),
        "error_count": sum(1 for f in findings if f.severity == "error"),
        "warning_count": sum(1 for f in findings if f.severity == "warning"),
        "info_count": sum(1 for f in findings if f.severity == "info"),
        "summary": {
            "vnets": len(arch.vnets),
            "subnets": sum(len(v.subnets) for v in arch.vnets),
            "services": sum(len(s.services) for v in arch.vnets for s in v.subnets),
            "connections": len(arch.connections),
        },
    }


# ─── 3. Drawio XML emitter ───────────────────────────────────────────

# VNet container colors by role.
_VNET_FILL = {
    "hub":          "#f3e8ff",
    "spoke-data":   "#dbeafe",
    "spoke-app":    "#dcfce7",
    "spoke-ai":     "#fce7f3",
    "spoke-shared": "#fef3c7",
    "single":       "#f3e8ff",
}
_VNET_STROKE = {
    "hub":          "#9333ea",
    "spoke-data":   "#2563eb",
    "spoke-app":    "#16a34a",
    "spoke-ai":     "#db2777",
    "spoke-shared": "#ca8a04",
    "single":       "#9333ea",
}

# Region container — wraps all VNets in one Azure region.
_REGION_FILL = "#f8fafc"
_REGION_STROKE = "#64748b"


def to_drawio_xml(arch: NetworkArchitecture) -> str:
    """Convert a NetworkArchitecture into a valid drawio XML document.

    Layout is delegated to `layout.compute_layout()`: regions side-by-side,
    hub VNets above spokes within each region, services rendered with
    Azure stencil shapes (`shape=mscae/...`) so the diagram opens with
    real icons in app.diagrams.net.
    """
    plan = compute_layout(arch)
    cells: list[str] = ['<mxCell id="0" />', '<mxCell id="1" parent="0" />']
    vnet_box_id: dict[str, str] = {}

    # Region containers
    for region_name, rect in plan.region_groups.items():
        region_id = f"region_{_safe_id(region_name)}"
        cells.append(
            f'<mxCell id="{region_id}" value="{xml_escape(region_name)}" '
            f'style="rounded=1;whiteSpace=wrap;html=1;fillColor={_REGION_FILL};'
            f'strokeColor={_REGION_STROKE};dashed=0;verticalAlign=top;fontSize=14;'
            f'fontStyle=1;align=left;spacingLeft=12;spacingTop=8;" vertex="1" parent="1">'
            f'<mxGeometry x="{rect.x}" y="{rect.y}" width="{rect.w}" height="{rect.h}" as="geometry" />'
            f'</mxCell>'
        )

    # VNets, subnets, services
    for vnet in arch.vnets:
        vnet_rect = plan.vnets[vnet.name]
        vnet_id = f"vnet_{_safe_id(vnet.name)}"
        vnet_box_id[vnet.name] = vnet_id
        fill = _VNET_FILL.get(vnet.role, "#f1f5f9")
        stroke = _VNET_STROKE.get(vnet.role, "#475569")
        title = xml_escape(f"{vnet.name} · {vnet.cidr}")
        cells.append(
            f'<mxCell id="{vnet_id}" value="{title}" '
            f'style="rounded=1;whiteSpace=wrap;html=1;fillColor={fill};strokeColor={stroke};'
            f'dashed=1;verticalAlign=top;fontSize=12;fontStyle=1;align=left;spacingLeft=10;'
            f'spacingTop=6;" vertex="1" parent="1">'
            f'<mxGeometry x="{vnet_rect.x}" y="{vnet_rect.y}" '
            f'width="{vnet_rect.w}" height="{vnet_rect.h}" as="geometry" />'
            f'</mxCell>'
        )

        for subnet in vnet.subnets:
            sub_rect = plan.subnets[(vnet.name, subnet.name)]
            sub_id = f"{vnet_id}_sub_{_safe_id(subnet.name)}"
            sub_label = xml_escape(f"{subnet.name} · {subnet.cidr}")
            cells.append(
                f'<mxCell id="{sub_id}" value="{sub_label}" '
                f'style="rounded=0;whiteSpace=wrap;html=1;fillColor=#ffffff;strokeColor=#94a3b8;'
                f'dashed=1;verticalAlign=top;fontSize=10;align=left;spacingLeft=8;spacingTop=4;" '
                f'vertex="1" parent="1">'
                f'<mxGeometry x="{sub_rect.x}" y="{sub_rect.y}" '
                f'width="{sub_rect.w}" height="{sub_rect.h}" as="geometry" />'
                f'</mxCell>'
            )

            for k, svc in enumerate(subnet.services):
                svc_rect = plan.services[(vnet.name, subnet.name, k)]
                svc_id = f"{sub_id}_svc_{k}"
                cells.append(_emit_service_cell(svc_id, svc, svc_rect))

    # External nodes (on-prem / internet)
    for ext_name, ext_rect in plan.externals.items():
        ext_id = f"ext_{_safe_id(ext_name)}"
        vnet_box_id[ext_name] = ext_id
        # Internet uses a cloud shape, on-prem a building/datacenter.
        ext_shape = "shape=mscae/Internet" if ext_name == "internet" else "shape=mscae/Datacenter"
        cells.append(
            f'<mxCell id="{ext_id}" value="{xml_escape(ext_name)}" '
            f'style="{ext_shape};html=1;labelPosition=center;verticalLabelPosition=bottom;'
            f'align=center;verticalAlign=top;fontStyle=1;fontSize=11;" vertex="1" parent="1">'
            f'<mxGeometry x="{ext_rect.x}" y="{ext_rect.y}" '
            f'width="{ext_rect.w}" height="{ext_rect.h}" as="geometry" />'
            f'</mxCell>'
        )

    # Connection edges
    for i, c in enumerate(arch.connections):
        src = vnet_box_id.get(c.from_vnet)
        dst = vnet_box_id.get(c.to_vnet)
        if not src or not dst:
            continue  # validator already flagged
        edge_id = f"edge_{i}"
        label = xml_escape(f"{c.kind} · {c.description}")
        cells.append(
            f'<mxCell id="{edge_id}" value="{label}" '
            f'style="endArrow=classic;html=1;fontSize=9;rounded=1;edgeStyle=orthogonalEdgeStyle;" '
            f'edge="1" parent="1" source="{src}" target="{dst}">'
            f'<mxGeometry relative="1" as="geometry" /></mxCell>'
        )

    body = "\n        ".join(cells)
    page_w = max(plan.canvas_w, 1600)
    page_h = max(plan.canvas_h, 1200)
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<mxfile host="matrix-agentic-devops" agent="MatrixAgenticDevOps/0.1">\n'
        '  <diagram id="mado-network" name="Network architecture">\n'
        '    <mxGraphModel dx="1422" dy="794" grid="1" gridSize="10" guides="1" '
        'tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" '
        f'pageWidth="{page_w}" pageHeight="{page_h}" math="0" shadow="0">\n'
        f'      <root>\n        {body}\n      </root>\n'
        '    </mxGraphModel>\n  </diagram>\n</mxfile>\n'
    )


def _emit_service_cell(svc_id: str, svc, rect) -> str:
    """Render a service icon. Falls back to a rounded rect if catalog miss
    (validator should have flagged that case as UNKNOWN_SERVICE)."""
    sten: StencilDef | None = lookup(svc.name)
    label = xml_escape(svc.name + (" (PE)" if svc.private_endpoint else ""))
    if sten is not None:
        style = (
            f"{sten.shape};html=1;labelPosition=center;verticalLabelPosition=bottom;"
            "align=center;verticalAlign=top;fontSize=10;"
        )
    else:
        style = (
            "rounded=1;whiteSpace=wrap;html=1;fillColor=#f1f5f9;strokeColor=#94a3b8;"
            "dashed=1;fontSize=10;"
        )
    return (
        f'<mxCell id="{svc_id}" value="{label}" style="{style}" vertex="1" parent="1">'
        f'<mxGeometry x="{rect.x}" y="{rect.y}" '
        f'width="{rect.w}" height="{rect.h}" as="geometry" />'
        f'</mxCell>'
    )


def _safe_id(name: str) -> str:
    """Drawio cell IDs must be unique strings; sanitise vnet names."""
    return "".join(c if c.isalnum() else "_" for c in name)
