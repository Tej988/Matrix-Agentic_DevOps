// TypeScript port of backend/matrix_mado/modules/pre_sales/layout.py.
//
// Keep the constants synchronised with the Python file — they govern how
// VNets/subnets/services are sized, and the drawio export uses the same
// numbers so the on-screen and exported layouts agree visually.

import type { NetworkArchitecture, VNet } from "./types";

export const REGION_PAD = 30;
export const REGION_HEADER_H = 36;
export const REGION_GAP_X = 80;

export const VNET_WIDTH = 360;
export const VNET_PAD = 18;
export const VNET_TITLE_H = 30;
export const VNET_GAP_X = 40;
export const VNET_GAP_Y = 50;

export const SUBNET_HEADER_H = 24;
export const SUBNET_PAD = 10;

export const SERVICE_W = 150;
export const SERVICE_H = 56;
export const SERVICE_PAD = 10;
export const SERVICES_PER_ROW = 2;

export const EXTERNAL_W = 140;
export const EXTERNAL_H = 70;
export const EXTERNAL_GAP = 40;

export type Rect = { x: number; y: number; w: number; h: number };

export type LayoutPlan = {
  regionGroups: Record<string, Rect>;
  vnets: Record<string, Rect>;
  subnets: Record<string, Rect>;          // key = `${vnet}::${subnet}`
  services: Record<string, Rect>;          // key = `${vnet}::${subnet}::${index}`
  externals: Record<string, Rect>;
  canvasW: number;
  canvasH: number;
};

export function subnetKey(vnet: string, subnet: string): string {
  return `${vnet}::${subnet}`;
}

export function serviceKey(vnet: string, subnet: string, idx: number): string {
  return `${vnet}::${subnet}::${idx}`;
}

function subnetInnerH(serviceCount: number): number {
  if (serviceCount === 0) return SUBNET_HEADER_H + SUBNET_PAD;
  const rows = Math.ceil(serviceCount / SERVICES_PER_ROW);
  return SUBNET_HEADER_H + SUBNET_PAD + rows * (SERVICE_H + SERVICE_PAD);
}

function vnetSize(vnet: VNet): { w: number; h: number } {
  let h = VNET_TITLE_H + VNET_PAD;
  for (const s of vnet.subnets) {
    h += subnetInnerH(s.services.length) + SUBNET_PAD;
  }
  return { w: VNET_WIDTH, h: Math.max(h, 180) };
}

function groupByRegion(arch: NetworkArchitecture): Array<[string, VNet[]]> {
  const order: string[] = [];
  const byRegion: Record<string, VNet[]> = {};
  for (const v of arch.vnets) {
    if (!(v.region in byRegion)) {
      byRegion[v.region] = [];
      order.push(v.region);
    }
    byRegion[v.region].push(v);
  }
  return order.map((r) => [r, byRegion[r]]);
}

export function computeLayout(arch: NetworkArchitecture): LayoutPlan {
  const plan: LayoutPlan = {
    regionGroups: {},
    vnets: {},
    subnets: {},
    services: {},
    externals: {},
    canvasW: 0,
    canvasH: 0,
  };

  let regionXOrigin = REGION_PAD;
  const regionY = REGION_PAD + EXTERNAL_H + EXTERNAL_GAP;
  let maxCanvasH = regionY;

  for (const [regionName, vnets] of groupByRegion(arch)) {
    const hubs = vnets.filter((v) => v.role === "hub");
    const spokes = vnets.filter((v) => v.role !== "hub");

    const spokeCols = spokes.length === 0 ? 1 : Math.min(Math.max(spokes.length, 1), 3);
    const hubRowW = hubs.length
      ? hubs.reduce((sum, h) => sum + vnetSize(h).w, 0) + (hubs.length - 1) * VNET_GAP_X
      : 0;
    const spokeRowW = spokes.length
      ? spokeCols * VNET_WIDTH + (spokeCols - 1) * VNET_GAP_X
      : 0;
    const regionInnerW = Math.max(hubRowW, spokeRowW, VNET_WIDTH);
    const regionW = regionInnerW + 2 * REGION_PAD;

    const regionInnerX = regionXOrigin + REGION_PAD;
    let cursorY = regionY + REGION_HEADER_H;

    let hubMaxH = 0;
    if (hubs.length) {
      const hubTotalW = hubs.reduce((sum, h) => sum + vnetSize(h).w, 0)
        + (hubs.length - 1) * VNET_GAP_X;
      let hubX = regionInnerX + Math.floor((regionInnerW - hubTotalW) / 2);
      for (const hub of hubs) {
        const { w, h } = vnetSize(hub);
        placeVNet(plan, hub, hubX, cursorY, w, h);
        hubX += w + VNET_GAP_X;
        hubMaxH = Math.max(hubMaxH, h);
      }
      cursorY += hubMaxH + VNET_GAP_Y;
    }

    const spokeMaxHPerRow: number[] = [];
    if (spokes.length) {
      for (let i = 0; i < spokes.length; i++) {
        const col = i % spokeCols;
        const row = Math.floor(i / spokeCols);
        if (col === 0) spokeMaxHPerRow.push(0);
        const { w, h } = vnetSize(spokes[i]);
        const rowCount = Math.min(spokeCols, spokes.length - row * spokeCols);
        const rowTotalW = rowCount * VNET_WIDTH + (rowCount - 1) * VNET_GAP_X;
        const rowOriginX = regionInnerX + Math.floor((regionInnerW - rowTotalW) / 2);
        const x = rowOriginX + col * (VNET_WIDTH + VNET_GAP_X);
        const sliceSum = spokeMaxHPerRow.slice(0, row).reduce((a, b) => a + b, 0);
        const rowY = cursorY + sliceSum + row * VNET_GAP_Y;
        placeVNet(plan, spokes[i], x, rowY, w, h);
        spokeMaxHPerRow[row] = Math.max(spokeMaxHPerRow[row], h);
      }
      const rowsSum = spokeMaxHPerRow.reduce((a, b) => a + b, 0);
      cursorY += rowsSum + Math.max(0, spokeMaxHPerRow.length - 1) * VNET_GAP_Y;
    }

    const regionH = (cursorY - regionY) + REGION_PAD;
    plan.regionGroups[regionName] = { x: regionXOrigin, y: regionY, w: regionW, h: regionH };
    maxCanvasH = Math.max(maxCanvasH, regionY + regionH);
    regionXOrigin += regionW + REGION_GAP_X;
  }

  // Externals — internet on top, on-prem on bottom, only if referenced.
  const refs = new Set<string>();
  for (const c of arch.connections) {
    refs.add(c.from_vnet);
    refs.add(c.to_vnet);
  }
  const canvasW = regionXOrigin - REGION_GAP_X + REGION_PAD;
  if (refs.has("internet")) {
    const x = Math.max(REGION_PAD, Math.floor((canvasW - EXTERNAL_W) / 2));
    plan.externals["internet"] = { x, y: REGION_PAD, w: EXTERNAL_W, h: EXTERNAL_H };
  }
  if (refs.has("on-prem")) {
    const x = Math.max(REGION_PAD, Math.floor((canvasW - EXTERNAL_W) / 2));
    plan.externals["on-prem"] = { x, y: maxCanvasH + EXTERNAL_GAP, w: EXTERNAL_W, h: EXTERNAL_H };
    maxCanvasH += EXTERNAL_GAP + EXTERNAL_H;
  }

  plan.canvasW = canvasW + REGION_PAD;
  plan.canvasH = maxCanvasH + REGION_PAD;
  return plan;
}

function placeVNet(plan: LayoutPlan, vnet: VNet, x: number, y: number, w: number, h: number): void {
  plan.vnets[vnet.name] = { x, y, w, h };

  let subY = y + VNET_TITLE_H + VNET_PAD;
  const subX = x + VNET_PAD;
  const subW = w - 2 * VNET_PAD;

  for (const subnet of vnet.subnets) {
    const subH = subnetInnerH(subnet.services.length);
    plan.subnets[subnetKey(vnet.name, subnet.name)] = { x: subX, y: subY, w: subW, h: subH };

    for (let k = 0; k < subnet.services.length; k++) {
      const col = k % SERVICES_PER_ROW;
      const row = Math.floor(k / SERVICES_PER_ROW);
      const svcX = subX + SUBNET_PAD + col * (SERVICE_W + SERVICE_PAD);
      const svcY = subY + SUBNET_HEADER_H + row * (SERVICE_H + SERVICE_PAD);
      plan.services[serviceKey(vnet.name, subnet.name, k)] =
        { x: svcX, y: svcY, w: SERVICE_W, h: SERVICE_H };
    }
    subY += subH + SUBNET_PAD;
  }
}
