"""Tests for the network architecture agent.

Two layers:

- The validator and drawio emitter are pure-Python; tested without `live`
  marker so they run on every CI pass.
- `test_generates_full_architecture` is `@live` — hits Foundry (~$0.02/run).

Run all:
    cd backend && uv run pytest -v -s tests/test_network.py

Run only live:
    cd backend && uv run pytest -v -s -m live tests/test_network.py
"""
from __future__ import annotations

import ipaddress

import pytest

from matrix_mado.modules.agents.agents.network import (
    generate_network_architecture,
    to_drawio_xml,
    validate_network,
)
from matrix_mado.modules.agents.schemas import (
    Connection,
    NetworkArchitecture,
    NetworkService,
    StructuredSpec,
    Subnet,
    VNet,
)
from matrix_mado.settings import settings

SAMPLE_SPEC = StructuredSpec(
    client_name="ACME Logistics",
    industry="Logistics & Transportation",
    primary_regions=["UK South"],
    secondary_regions=["Central India"],
    compliance_regimes=["GDPR"],
    workload_kinds=["data-platform", "lakehouse"],
    scale_tier="large",
    target_go_live="2026-11-03",
    budget_band="1M-5M",
    environments=["dev", "staging", "prod"],
    must_haves=[
        "Daily ADF ingestion from SAP BW (50TB)",
        "Integration with SAP S/4HANA on-premise via private network",
    ],
    assumptions=["Customer has Azure AD tenant"],
)


def _good_arch() -> NetworkArchitecture:
    return NetworkArchitecture(
        topology_pattern="hub-spoke",
        vnets=[
            VNet(
                name="hub-vnet", region="UK South", cidr="10.0.0.0/16", role="hub",
                subnets=[
                    Subnet(name="AzureFirewallSubnet", cidr="10.0.1.0/26", purpose="firewall", services=[]),
                    Subnet(name="GatewaySubnet", cidr="10.0.2.0/27", purpose="gateway", services=[]),
                ],
            ),
            VNet(
                name="data-vnet", region="UK South", cidr="10.1.0.0/16", role="spoke-data",
                subnets=[
                    Subnet(
                        name="snet-data", cidr="10.1.1.0/24", purpose="data",
                        services=[
                            NetworkService(name="Azure Data Factory", kind="integration"),
                            NetworkService(name="Azure Databricks", kind="data"),
                            NetworkService(name="ADLS Gen2", kind="storage", private_endpoint=True),
                        ],
                    ),
                    Subnet(name="snet-pe", cidr="10.1.2.0/27", purpose="private-endpoint", services=[]),
                ],
            ),
        ],
        connections=[
            Connection(from_vnet="data-vnet", to_vnet="hub-vnet", kind="peering", description="data spoke ↔ hub"),
            Connection(from_vnet="hub-vnet", to_vnet="on-prem", kind="expressroute", description="hub ↔ on-prem SAP"),
        ],
        dns_strategy="Azure Private DNS zones in hub, linked to all spokes.",
        connectivity_strategy="ExpressRoute from hub to on-prem; hub-spoke peering for east-west.",
        security_controls=["Azure Firewall in hub", "NSG per subnet", "Defender for Cloud (Standard)"],
        assumptions=["ExpressRoute already provisioned"],
    )


# ─── Validator tests (no LLM) ────────────────────────────────────────


def test_validator_accepts_clean_architecture() -> None:
    report = validate_network(_good_arch())
    assert report.ok, f"clean arch should validate, got: {report.issues}"
    assert report.summary == {"vnets": 2, "subnets": 4, "services": 3, "connections": 2}


def test_validator_flags_overlapping_vnets() -> None:
    arch = _good_arch()
    arch.vnets[1].cidr = "10.0.0.0/16"  # same as hub — overlaps
    report = validate_network(arch)
    assert not report.ok
    assert any(i.code == "CIDR_OVERLAP" for i in report.issues)


def test_validator_flags_subnet_outside_vnet() -> None:
    arch = _good_arch()
    arch.vnets[1].subnets[0].cidr = "192.168.99.0/24"  # not inside 10.1.0.0/16
    report = validate_network(arch)
    assert not report.ok
    assert any(i.code == "SUBNET_NOT_IN_VNET" for i in report.issues)


def test_validator_flags_unknown_connection_ref() -> None:
    arch = _good_arch()
    arch.connections[0].to_vnet = "ghost-vnet"
    report = validate_network(arch)
    assert not report.ok
    assert any(i.code == "UNKNOWN_VNET_REF" for i in report.issues)


def test_validator_warns_on_orphan_vnet() -> None:
    arch = _good_arch()
    arch.connections = []  # disconnect everything
    report = validate_network(arch)
    # Orphans are warnings, not errors — ok stays True
    assert report.ok
    assert sum(1 for i in report.issues if i.code == "ORPHAN_VNET") == 2


def test_validator_rejects_unknown_service() -> None:
    arch = _good_arch()
    arch.vnets[1].subnets[0].services.append(
        NetworkService(name="Imaginary Mainframe", kind="compute")
    )
    report = validate_network(arch)
    assert not report.ok
    assert any(i.code == "UNKNOWN_SERVICE" for i in report.issues)


def test_validator_accepts_aliased_service_names() -> None:
    """LLM may emit 'ADF' instead of 'Azure Data Factory'; alias index resolves."""
    arch = _good_arch()
    arch.vnets[1].subnets[0].services[0].name = "ADF"  # alias for data_factory
    report = validate_network(arch)
    assert report.ok, f"alias should resolve, issues: {report.issues}"


# ─── Drawio emitter tests (no LLM) ───────────────────────────────────


def test_drawio_emits_valid_xml_with_all_vnets() -> None:
    xml = to_drawio_xml(_good_arch())
    # Parses (well-formed XML)
    import xml.etree.ElementTree as ET

    ET.fromstring(xml)  # raises if malformed

    # Every VNet name appears
    assert "hub-vnet" in xml
    assert "data-vnet" in xml
    # Service names appear
    assert "Azure Databricks" in xml
    assert "ADLS Gen2 (PE)" in xml  # private_endpoint=True annotates label
    # Connections show up as edges
    assert "expressroute" in xml
    # External nodes are emitted only when referenced
    assert 'value="on-prem"' in xml
    # Diagram now uses real Azure stencil shapes, not just colored rectangles
    assert "shape=mscae/" in xml
    # Region container wraps the VNets
    assert 'value="UK South"' in xml


def test_drawio_groups_vnets_by_region() -> None:
    """Multi-region archs should emit one region container per region."""
    from matrix_mado.modules.agents.schemas import Connection, NetworkArchitecture, VNet
    arch = NetworkArchitecture(
        topology_pattern="multi-region-hub-spoke",
        vnets=[
            VNet(name="hub-uks", region="UK South", cidr="10.0.0.0/16", role="hub"),
            VNet(name="hub-cin", region="Central India", cidr="10.10.0.0/16", role="hub"),
        ],
        connections=[Connection(from_vnet="hub-uks", to_vnet="hub-cin", kind="peering", description="dr")],
        dns_strategy="—", connectivity_strategy="—", security_controls=[],
    )
    xml = to_drawio_xml(arch)
    assert 'value="UK South"' in xml
    assert 'value="Central India"' in xml


def test_drawio_handles_no_subnets() -> None:
    """Empty VNets shouldn't crash the layouter."""
    arch = NetworkArchitecture(
        topology_pattern="single-vnet",
        vnets=[VNet(name="solo-vnet", region="UK South", cidr="10.0.0.0/16", role="single", subnets=[])],
        connections=[],
        dns_strategy="—",
        connectivity_strategy="—",
        security_controls=[],
    )
    xml = to_drawio_xml(arch)
    import xml.etree.ElementTree as ET
    ET.fromstring(xml)


# ─── Live integration test ───────────────────────────────────────────


@pytest.fixture(scope="session")
def _check_creds() -> None:
    have_azure = bool(settings.azure_openai_endpoint and settings.azure_openai_api_key)
    have_anthropic = bool(settings.anthropic_api_key)
    if not (have_azure or have_anthropic):
        pytest.skip("No LLM credentials in backend/.env")


@pytest.mark.live
def test_generates_full_architecture(_check_creds: None) -> None:
    arch, usage = generate_network_architecture(SAMPLE_SPEC)

    print(f"\ntopology      : {arch.topology_pattern}")
    print(f"vnets         : {[v.name for v in arch.vnets]}")
    print(f"connections   : {len(arch.connections)}")

    # Topology is sane for a multi-region GDPR'd workload
    assert arch.topology_pattern in ("hub-spoke", "multi-region-hub-spoke")

    # At least 2 VNets (hub + at least one spoke)
    assert len(arch.vnets) >= 2

    # All CIDRs are parseable
    for v in arch.vnets:
        ipaddress.IPv4Network(v.cidr, strict=False)
        for s in v.subnets:
            ipaddress.IPv4Network(s.cidr, strict=False)

    # GDPR → at least one private_endpoint somewhere
    has_pe = any(svc.private_endpoint for v in arch.vnets for s in v.subnets for svc in s.services)
    assert has_pe, "GDPR'd architecture should use private endpoints"

    # Validator passes (no errors) on the LLM output
    report = validate_network(arch)
    print(f"validator     : ok={report.ok}  issues={len(report.issues)}")
    for issue in report.issues:
        print(f"  [{issue.severity}] {issue.code}: {issue.message}")
    assert report.ok, "LLM-generated architecture should validate clean"

    # Drawio emit succeeds
    xml = to_drawio_xml(arch)
    assert "<mxfile" in xml and "</mxfile>" in xml

    # Cost sanity
    print(f"\ntokens : in={usage.input_tokens}  out={usage.output_tokens}")
    print(f"cost   : ${usage.cost_usd:.4f}")
    assert usage.cost_usd < 1.00
