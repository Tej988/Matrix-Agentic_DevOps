"""Tests for the deterministic layout engine.

Pure Python — no LLM calls.
"""
from __future__ import annotations

from matrix_mado.modules.agents.layout import Rect, compute_layout
from matrix_mado.modules.agents.schemas import (
    Connection,
    NetworkArchitecture,
    NetworkService,
    Subnet,
    VNet,
)


def _hub() -> VNet:
    return VNet(
        name="hub-vnet", region="UK South", cidr="10.0.0.0/16", role="hub",
        subnets=[
            Subnet(name="AzureFirewallSubnet", cidr="10.0.1.0/26", purpose="firewall"),
            Subnet(name="GatewaySubnet", cidr="10.0.2.0/27", purpose="gateway"),
        ],
    )


def _spoke_data() -> VNet:
    return VNet(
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
            Subnet(name="snet-pe", cidr="10.1.2.0/27", purpose="private-endpoint"),
        ],
    )


def _spoke_app() -> VNet:
    return VNet(
        name="app-vnet", region="UK South", cidr="10.2.0.0/16", role="spoke-app",
        subnets=[Subnet(name="snet-app", cidr="10.2.1.0/24", purpose="app")],
    )


def _arch_single_region() -> NetworkArchitecture:
    return NetworkArchitecture(
        topology_pattern="hub-spoke",
        vnets=[_hub(), _spoke_data(), _spoke_app()],
        connections=[
            Connection(from_vnet="data-vnet", to_vnet="hub-vnet", kind="peering", description="peer"),
            Connection(from_vnet="app-vnet", to_vnet="hub-vnet", kind="peering", description="peer"),
            Connection(from_vnet="hub-vnet", to_vnet="on-prem", kind="expressroute", description="er"),
            Connection(from_vnet="internet", to_vnet="app-vnet", kind="internet", description="ingress"),
        ],
        dns_strategy="—",
        connectivity_strategy="—",
        security_controls=[],
    )


def _no_overlap(a: Rect, b: Rect) -> bool:
    return a.x + a.w <= b.x or b.x + b.w <= a.x or a.y + a.h <= b.y or b.y + b.h <= a.y


def test_hub_sits_above_spokes() -> None:
    plan = compute_layout(_arch_single_region())
    hub = plan.vnets["hub-vnet"]
    data = plan.vnets["data-vnet"]
    app = plan.vnets["app-vnet"]
    # Hub's bottom edge is above (lower y) spokes' top edge
    assert hub.y + hub.h <= data.y
    assert hub.y + hub.h <= app.y


def test_region_container_wraps_all_vnets_in_region() -> None:
    plan = compute_layout(_arch_single_region())
    region = plan.region_groups["UK South"]
    for vnet_rect in plan.vnets.values():
        assert region.x <= vnet_rect.x
        assert region.y <= vnet_rect.y
        assert vnet_rect.x + vnet_rect.w <= region.x + region.w
        assert vnet_rect.y + vnet_rect.h <= region.y + region.h


def test_vnets_do_not_overlap() -> None:
    plan = compute_layout(_arch_single_region())
    rects = list(plan.vnets.values())
    for i, a in enumerate(rects):
        for b in rects[i + 1 :]:
            assert _no_overlap(a, b), f"VNet rects overlap: {a} vs {b}"


def test_subnets_fit_inside_their_vnet() -> None:
    plan = compute_layout(_arch_single_region())
    for (vnet_name, _), sub in plan.subnets.items():
        v = plan.vnets[vnet_name]
        assert v.x <= sub.x and v.y <= sub.y
        assert sub.x + sub.w <= v.x + v.w
        assert sub.y + sub.h <= v.y + v.h


def test_services_fit_inside_their_subnet() -> None:
    plan = compute_layout(_arch_single_region())
    for (vnet_name, subnet_name, _), svc in plan.services.items():
        s = plan.subnets[(vnet_name, subnet_name)]
        assert s.x <= svc.x and s.y <= svc.y
        assert svc.x + svc.w <= s.x + s.w
        assert svc.y + svc.h <= s.y + s.h


def test_externals_only_appear_when_referenced() -> None:
    plan = compute_layout(_arch_single_region())
    assert "on-prem" in plan.externals
    assert "internet" in plan.externals


def test_externals_omitted_when_not_referenced() -> None:
    arch = _arch_single_region()
    arch.connections = [
        Connection(from_vnet="data-vnet", to_vnet="hub-vnet", kind="peering", description="peer"),
    ]
    plan = compute_layout(arch)
    assert "on-prem" not in plan.externals
    assert "internet" not in plan.externals


def test_multi_region_lays_out_side_by_side() -> None:
    arch = NetworkArchitecture(
        topology_pattern="multi-region-hub-spoke",
        vnets=[
            VNet(name="hub-uks", region="UK South", cidr="10.0.0.0/16", role="hub"),
            VNet(name="spoke-uks", region="UK South", cidr="10.1.0.0/16", role="spoke-app"),
            VNet(name="hub-cin", region="Central India", cidr="10.10.0.0/16", role="hub"),
            VNet(name="spoke-cin", region="Central India", cidr="10.11.0.0/16", role="spoke-app"),
        ],
        connections=[
            Connection(from_vnet="hub-uks", to_vnet="hub-cin", kind="peering", description="dr"),
        ],
        dns_strategy="—",
        connectivity_strategy="—",
        security_controls=[],
    )
    plan = compute_layout(arch)
    uks = plan.region_groups["UK South"]
    cin = plan.region_groups["Central India"]
    # Two distinct regions, side by side, non-overlapping.
    assert uks.x + uks.w <= cin.x


def test_handles_arch_with_no_subnets() -> None:
    arch = NetworkArchitecture(
        topology_pattern="single-vnet",
        vnets=[VNet(name="solo", region="UK South", cidr="10.0.0.0/16", role="single", subnets=[])],
        connections=[],
        dns_strategy="—",
        connectivity_strategy="—",
        security_controls=[],
    )
    plan = compute_layout(arch)
    assert "solo" in plan.vnets
    assert plan.canvas_w > 0 and plan.canvas_h > 0
