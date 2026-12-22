"""Deterministic layout engine for the network architecture diagram.

The drawio emitter previously laid VNets out in a flat 2-column grid. This
module replaces that with a hierarchical, pattern-aware layout:

- VNets are grouped by Azure region into rounded region containers.
- Within each region, the hub VNet (if any) sits on top, spokes below.
- External nodes (`internet`, `on-prem`) sit on the diagram's outer edges.

The engine is pure Python with no LLM dependency, so it's cheap to unit-test
and the output is reproducible across runs.

Public API:
    plan = compute_layout(arch)
    plan.region_groups   # list[Rect] — region container backgrounds
    plan.vnets           # dict[vnet_name, Rect]
    plan.subnets         # dict[(vnet_name, subnet_name), Rect]
    plan.services        # dict[(vnet_name, subnet_name, svc_index), Rect]
    plan.externals       # dict[ext_name, Rect]
    plan.region_labels   # dict[region_name, (x, y)]
"""
from __future__ import annotations

from dataclasses import dataclass, field

from .schemas import NetworkArchitecture, VNet

# ─── Layout constants (drawio pixels at 100% zoom) ───────────────────

REGION_PAD = 30
REGION_HEADER_H = 36
REGION_GAP_X = 80
REGION_GAP_Y = 60

VNET_WIDTH = 360
VNET_PAD = 18
VNET_TITLE_H = 30
VNET_GAP_X = 40
VNET_GAP_Y = 50

SUBNET_HEADER_H = 24
SUBNET_PAD = 10

SERVICE_W = 150
SERVICE_H = 56
SERVICE_PAD = 10
SERVICES_PER_ROW = 2

EXTERNAL_W = 140
EXTERNAL_H = 70
EXTERNAL_GAP = 40


@dataclass(frozen=True)
class Rect:
    """A drawio cell's position + size (top-left origin, pixels)."""
    x: int
    y: int
    w: int
    h: int


@dataclass
class LayoutPlan:
    """The full set of coordinates the emitter needs to draw the diagram."""
    region_groups: dict[str, Rect] = field(default_factory=dict)
    region_labels: dict[str, tuple[int, int]] = field(default_factory=dict)
    vnets: dict[str, Rect] = field(default_factory=dict)
    subnets: dict[tuple[str, str], Rect] = field(default_factory=dict)
    services: dict[tuple[str, str, int], Rect] = field(default_factory=dict)
    externals: dict[str, Rect] = field(default_factory=dict)
    canvas_w: int = 0
    canvas_h: int = 0


# ─── Sizing ───────────────────────────────────────────────────────────


def _subnet_inner_h(subnet_services: int) -> int:
    """How tall does a subnet need to be to fit its services in a 2-col grid?"""
    if subnet_services == 0:
        return SUBNET_HEADER_H + SUBNET_PAD
    rows = (subnet_services + SERVICES_PER_ROW - 1) // SERVICES_PER_ROW
    return SUBNET_HEADER_H + SUBNET_PAD + rows * (SERVICE_H + SERVICE_PAD)


def _vnet_size(vnet: VNet) -> tuple[int, int]:
    """Width is fixed; height grows to fit subnets stacked vertically."""
    h = VNET_TITLE_H + VNET_PAD
    for subnet in vnet.subnets:
        h += _subnet_inner_h(len(subnet.services)) + SUBNET_PAD
    return VNET_WIDTH, max(h, 180)


# ─── Region grouping ─────────────────────────────────────────────────


def _group_by_region(arch: NetworkArchitecture) -> list[tuple[str, list[VNet]]]:
    """Preserve VNet order within a region; preserve first-seen region order."""
    order: list[str] = []
    by_region: dict[str, list[VNet]] = {}
    for vnet in arch.vnets:
        if vnet.region not in by_region:
            by_region[vnet.region] = []
            order.append(vnet.region)
        by_region[vnet.region].append(vnet)
    return [(r, by_region[r]) for r in order]


def _split_hub_spokes(vnets: list[VNet]) -> tuple[list[VNet], list[VNet]]:
    hubs = [v for v in vnets if v.role == "hub"]
    spokes = [v for v in vnets if v.role != "hub"]
    return hubs, spokes


# ─── The layout itself ───────────────────────────────────────────────


def compute_layout(arch: NetworkArchitecture) -> LayoutPlan:
    """Lay out a full architecture: regions side-by-side, hub above spokes.

    External nodes (`on-prem`, `internet`) only appear if referenced by a
    Connection; they're placed on the canvas edges.
    """
    plan = LayoutPlan()
    region_x_origin = REGION_PAD
    region_y = REGION_PAD + EXTERNAL_H + EXTERNAL_GAP  # leave room for `internet` strip on top

    region_groups = _group_by_region(arch)

    max_canvas_h = region_y

    for region_name, vnets in region_groups:
        hubs, spokes = _split_hub_spokes(vnets)

        # Decide spokes-per-row based on count (1 spoke -> 1 col, 2 -> 2, 3+ -> 3 cols)
        spoke_cols = min(max(len(spokes), 1), 3) if spokes else 1

        # Region width = max(hub-row-width, spoke-row-width)
        hub_row_w = sum(_vnet_size(h)[0] for h in hubs) + (len(hubs) - 1) * VNET_GAP_X if hubs else 0
        spoke_row_w = (
            spoke_cols * VNET_WIDTH + (spoke_cols - 1) * VNET_GAP_X if spokes else 0
        )
        region_inner_w = max(hub_row_w, spoke_row_w, VNET_WIDTH)
        region_w = region_inner_w + 2 * REGION_PAD

        # Lay out hubs centered at top, spokes in a grid below
        region_inner_x = region_x_origin + REGION_PAD
        cursor_y = region_y + REGION_HEADER_H

        # Hubs row (centered horizontally inside region)
        hub_max_h = 0
        if hubs:
            hub_total_w = sum(_vnet_size(h)[0] for h in hubs) + (len(hubs) - 1) * VNET_GAP_X
            hub_x = region_inner_x + (region_inner_w - hub_total_w) // 2
            for hub in hubs:
                w, h = _vnet_size(hub)
                _place_vnet(plan, hub, hub_x, cursor_y, w, h)
                hub_x += w + VNET_GAP_X
                hub_max_h = max(hub_max_h, h)
            cursor_y += hub_max_h + VNET_GAP_Y

        # Spokes grid
        spoke_max_h_per_row: list[int] = []
        if spokes:
            for i, spoke in enumerate(spokes):
                col = i % spoke_cols
                row = i // spoke_cols
                if col == 0:
                    spoke_max_h_per_row.append(0)
                w, h = _vnet_size(spoke)
                # Center the row if it's not full
                row_count = min(spoke_cols, len(spokes) - row * spoke_cols)
                row_total_w = row_count * VNET_WIDTH + (row_count - 1) * VNET_GAP_X
                row_origin_x = region_inner_x + (region_inner_w - row_total_w) // 2
                x = row_origin_x + col * (VNET_WIDTH + VNET_GAP_X)
                row_y = cursor_y + sum(spoke_max_h_per_row[:row]) + row * VNET_GAP_Y
                _place_vnet(plan, spoke, x, row_y, w, h)
                spoke_max_h_per_row[row] = max(spoke_max_h_per_row[row], h)
            cursor_y += sum(spoke_max_h_per_row) + max(0, len(spoke_max_h_per_row) - 1) * VNET_GAP_Y

        region_h = (cursor_y - region_y) + REGION_PAD
        plan.region_groups[region_name] = Rect(region_x_origin, region_y, region_w, region_h)
        plan.region_labels[region_name] = (region_x_origin + REGION_PAD, region_y + 8)
        max_canvas_h = max(max_canvas_h, region_y + region_h)
        region_x_origin += region_w + REGION_GAP_X

    # External nodes — only those actually referenced
    refs = {c.from_vnet for c in arch.connections} | {c.to_vnet for c in arch.connections}
    canvas_w = region_x_origin - REGION_GAP_X + REGION_PAD
    if "internet" in refs:
        # Top edge, horizontally centered
        x = max(REGION_PAD, (canvas_w - EXTERNAL_W) // 2)
        plan.externals["internet"] = Rect(x, REGION_PAD, EXTERNAL_W, EXTERNAL_H)
    if "on-prem" in refs:
        # Bottom edge, horizontally centered, below the regions
        x = max(REGION_PAD, (canvas_w - EXTERNAL_W) // 2)
        plan.externals["on-prem"] = Rect(x, max_canvas_h + EXTERNAL_GAP, EXTERNAL_W, EXTERNAL_H)
        max_canvas_h += EXTERNAL_GAP + EXTERNAL_H

    plan.canvas_w = canvas_w + REGION_PAD
    plan.canvas_h = max_canvas_h + REGION_PAD
    return plan


def _place_vnet(plan: LayoutPlan, vnet: VNet, x: int, y: int, w: int, h: int) -> None:
    """Record VNet rect + carve out its subnets + services."""
    plan.vnets[vnet.name] = Rect(x, y, w, h)

    sub_y = y + VNET_TITLE_H + VNET_PAD
    sub_x = x + VNET_PAD
    sub_w = w - 2 * VNET_PAD
    for subnet in vnet.subnets:
        sub_h = _subnet_inner_h(len(subnet.services))
        plan.subnets[(vnet.name, subnet.name)] = Rect(sub_x, sub_y, sub_w, sub_h)

        for k, _svc in enumerate(subnet.services):
            col = k % SERVICES_PER_ROW
            row = k // SERVICES_PER_ROW
            svc_x = sub_x + SUBNET_PAD + col * (SERVICE_W + SERVICE_PAD)
            svc_y = sub_y + SUBNET_HEADER_H + row * (SERVICE_H + SERVICE_PAD)
            plan.services[(vnet.name, subnet.name, k)] = Rect(svc_x, svc_y, SERVICE_W, SERVICE_H)

        sub_y += sub_h + SUBNET_PAD
