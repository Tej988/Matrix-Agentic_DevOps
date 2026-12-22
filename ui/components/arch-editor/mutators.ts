// Pure functions that return a new NetworkArchitecture given an edit.
//
// Keeping these out of the React component lets us call them from anywhere
// (toolbar buttons, edit panel, edge changes) without entangling state with
// rendering. Every mutator clones what it touches and leaves the rest alone.

import type {
  Cloud, Connection, ConnectionKind, NetworkArchitecture, NetworkService,
  Selection, ServiceKind, Subnet, SubnetPurpose, VNet, VNetRole,
} from "./types";

export const CLOUDS: Cloud[] = ["azure", "aws", "gcp"];

export function updateVNet(
  arch: NetworkArchitecture,
  vnetName: string,
  patch: Partial<Pick<VNet, "name" | "cidr" | "region" | "role" | "cloud">>,
): NetworkArchitecture {
  const oldName = vnetName;
  const newName = patch.name ?? oldName;
  return {
    ...arch,
    vnets: arch.vnets.map((v) => (v.name === oldName ? { ...v, ...patch } : v)),
    connections: oldName === newName
      ? arch.connections
      : arch.connections.map((c) => ({
          ...c,
          from_vnet: c.from_vnet === oldName ? newName : c.from_vnet,
          to_vnet: c.to_vnet === oldName ? newName : c.to_vnet,
        })),
  };
}

export function updateSubnet(
  arch: NetworkArchitecture,
  vnetName: string,
  subnetName: string,
  patch: Partial<Pick<Subnet, "name" | "cidr" | "purpose">>,
): NetworkArchitecture {
  return {
    ...arch,
    vnets: arch.vnets.map((v) => v.name !== vnetName ? v : {
      ...v,
      subnets: v.subnets.map((s) => s.name === subnetName ? { ...s, ...patch } : s),
    }),
  };
}

export function updateService(
  arch: NetworkArchitecture,
  vnetName: string,
  subnetName: string,
  serviceIndex: number,
  patch: Partial<NetworkService>,
): NetworkArchitecture {
  return {
    ...arch,
    vnets: arch.vnets.map((v) => v.name !== vnetName ? v : {
      ...v,
      subnets: v.subnets.map((s) => s.name !== subnetName ? s : {
        ...s,
        services: s.services.map((sv, i) => i === serviceIndex ? { ...sv, ...patch } : sv),
      }),
    }),
  };
}

export function updateConnection(
  arch: NetworkArchitecture,
  index: number,
  patch: Partial<Connection>,
): NetworkArchitecture {
  return {
    ...arch,
    connections: arch.connections.map((c, i) => i === index ? { ...c, ...patch } : c),
  };
}

// ─── Adders ─────────────────────────────────────────────────────────

export function addVNet(arch: NetworkArchitecture): NetworkArchitecture {
  const idx = arch.vnets.length;
  // Pick a CIDR that doesn't overlap with existing /16s
  const usedSecondOctets = new Set(
    arch.vnets.map((v) => Number(v.cidr.split(".")[1])).filter((n) => !Number.isNaN(n)),
  );
  let octet = 0;
  while (usedSecondOctets.has(octet)) octet++;
  const region = arch.vnets[0]?.region ?? "UK South";
  const role: VNetRole = idx === 0 ? "hub" : "spoke-app";
  return {
    ...arch,
    vnets: [...arch.vnets, {
      name: uniqueName(arch.vnets.map((v) => v.name), `new-vnet-${idx + 1}`),
      cidr: `10.${octet}.0.0/16`,
      region,
      role,
      subnets: [],
    }],
  };
}


/** Designer redesign D3 · Azure Resource Group.
 *
 * Adds a new VNet pre-assigned to a NEW Resource Group name so dragging
 * "Resource Group" from the palette delivers a coherent unit (RG + an
 * empty VNet inside it) rather than an orphan RG label nothing
 * references. The follow-up commit makes RG a fully-fledged container
 * node that brackets multiple VNets; today the per-VNet ``resource_group``
 * field is enough to surface the RG chip on the VNet header + power the
 * ``azurerm_resource_group`` Terraform emit. */
export function addResourceGroup(arch: NetworkArchitecture): NetworkArchitecture {
  const idx = arch.vnets.length;
  // Same CIDR allocation as addVNet — no overlap with existing /16s.
  const usedSecondOctets = new Set(
    arch.vnets.map((v) => Number(v.cidr.split(".")[1])).filter((n) => !Number.isNaN(n)),
  );
  let octet = 0;
  while (usedSecondOctets.has(octet)) octet++;
  // Existing RG names — append a numeric suffix if "rg-prod" is taken.
  const existingRgs = new Set(
    arch.vnets.map((v) => v.resource_group).filter((s): s is string => !!s),
  );
  let rg = "rg-prod";
  let n = 2;
  while (existingRgs.has(rg)) { rg = `rg-prod-${n}`; n++; }
  const region = arch.vnets[0]?.region ?? "UK South";
  const role: VNetRole = idx === 0 ? "hub" : "spoke-app";
  return {
    ...arch,
    vnets: [...arch.vnets, {
      name: uniqueName(arch.vnets.map((v) => v.name), `vnet-${rg}`),
      cidr: `10.${octet}.0.0/16`,
      region,
      role,
      cloud: "azure",
      resource_group: rg,
      subnets: [],
    }],
  };
}

export function addSubnet(
  arch: NetworkArchitecture, vnetName: string,
): NetworkArchitecture {
  return {
    ...arch,
    vnets: arch.vnets.map((v) => {
      if (v.name !== vnetName) return v;
      const usedThirdOctets = new Set(
        v.subnets.map((s) => Number(s.cidr.split(".")[2])).filter((n) => !Number.isNaN(n)),
      );
      let octet = 1;
      while (usedThirdOctets.has(octet)) octet++;
      const base = v.cidr.split(".").slice(0, 2).join(".");
      const newSub: Subnet = {
        name: uniqueName(v.subnets.map((s) => s.name), `snet-${octet}`),
        cidr: `${base}.${octet}.0/24`,
        purpose: "app",
        services: [],
      };
      return { ...v, subnets: [...v.subnets, newSub] };
    }),
  };
}

export function addService(
  arch: NetworkArchitecture, vnetName: string, subnetName: string,
): NetworkArchitecture {
  return {
    ...arch,
    vnets: arch.vnets.map((v) => v.name !== vnetName ? v : {
      ...v,
      subnets: v.subnets.map((s) => s.name !== subnetName ? s : {
        ...s,
        services: [...s.services, { name: "App Service", kind: "compute", private_endpoint: false }],
      }),
    }),
  };
}

/** G3 #14 — Duplicate node. Returns the next arch + the new
 *  selection refs so the caller can move focus to the clone. The
 *  clone gets a fresh name (``-copy`` suffix) + a unique CIDR for
 *  VNets/Subnets. Services duplicate inside the same subnet. */
export function duplicateNode(
  arch: NetworkArchitecture,
  sel: { kind: "vnet"; vnetName: string }
    | { kind: "subnet"; vnetName: string; subnetName: string }
    | { kind: "service"; vnetName: string; subnetName: string; serviceIndex: number },
): { arch: NetworkArchitecture; selection: Selection | null } {
  if (sel.kind === "vnet") {
    const src = arch.vnets.find((v) => v.name === sel.vnetName);
    if (!src) return { arch, selection: null };
    const newName = uniqueName(arch.vnets.map((v) => v.name), `${src.name}-copy`);
    const used = new Set(arch.vnets.map((v) => Number(v.cidr.split(".")[1])).filter((n) => !Number.isNaN(n)));
    let octet = 0;
    while (used.has(octet)) octet++;
    const clone: VNet = {
      ...src,
      name: newName,
      cidr: `10.${octet}.0.0/16`,
      subnets: src.subnets.map((s) => ({ ...s, services: s.services.map((sv) => ({ ...sv })) })),
    };
    return {
      arch: { ...arch, vnets: [...arch.vnets, clone] },
      selection: { kind: "vnet", vnetName: newName },
    };
  }

  if (sel.kind === "subnet") {
    const vnet = arch.vnets.find((v) => v.name === sel.vnetName);
    const src = vnet?.subnets.find((s) => s.name === sel.subnetName);
    if (!vnet || !src) return { arch, selection: null };
    const newName = uniqueName(vnet.subnets.map((s) => s.name), `${src.name}-copy`);
    const used = new Set(vnet.subnets.map((s) => Number(s.cidr.split(".")[2])).filter((n) => !Number.isNaN(n)));
    let octet = 1;
    while (used.has(octet)) octet++;
    const base = vnet.cidr.split(".").slice(0, 2).join(".");
    const clone: Subnet = {
      ...src,
      name: newName,
      cidr: `${base}.${octet}.0/24`,
      services: src.services.map((sv) => ({ ...sv })),
    };
    return {
      arch: {
        ...arch,
        vnets: arch.vnets.map((v) => v.name === vnet.name ? { ...v, subnets: [...v.subnets, clone] } : v),
      },
      selection: { kind: "subnet", vnetName: vnet.name, subnetName: newName },
    };
  }

  // service
  const vnet = arch.vnets.find((v) => v.name === sel.vnetName);
  const subnet = vnet?.subnets.find((s) => s.name === sel.subnetName);
  const src = subnet?.services[sel.serviceIndex];
  if (!vnet || !subnet || !src) return { arch, selection: null };
  const newName = uniqueName(subnet.services.map((s) => s.name), `${src.name}-copy`);
  const clone: NetworkService = { ...src, name: newName, config: src.config ? { ...src.config } : undefined };
  return {
    arch: {
      ...arch,
      vnets: arch.vnets.map((v) => v.name !== vnet.name ? v : {
        ...v,
        subnets: v.subnets.map((s) => s.name !== subnet.name ? s : {
          ...s,
          services: [...s.services, clone],
        }),
      }),
    },
    selection: {
      kind: "service",
      vnetName: vnet.name,
      subnetName: subnet.name,
      serviceIndex: subnet.services.length, // appended at the end
    },
  };
}


// ─── Removers ───────────────────────────────────────────────────────

export function removeVNet(
  arch: NetworkArchitecture, vnetName: string,
): NetworkArchitecture {
  return {
    ...arch,
    vnets: arch.vnets.filter((v) => v.name !== vnetName),
    connections: arch.connections.filter(
      (c) => c.from_vnet !== vnetName && c.to_vnet !== vnetName,
    ),
  };
}

export function removeSubnet(
  arch: NetworkArchitecture, vnetName: string, subnetName: string,
): NetworkArchitecture {
  return {
    ...arch,
    vnets: arch.vnets.map((v) => v.name !== vnetName ? v : {
      ...v, subnets: v.subnets.filter((s) => s.name !== subnetName),
    }),
  };
}

export function removeService(
  arch: NetworkArchitecture, vnetName: string, subnetName: string, serviceIndex: number,
): NetworkArchitecture {
  return {
    ...arch,
    vnets: arch.vnets.map((v) => v.name !== vnetName ? v : {
      ...v,
      subnets: v.subnets.map((s) => s.name !== subnetName ? s : {
        ...s, services: s.services.filter((_, i) => i !== serviceIndex),
      }),
    }),
  };
}

// ─── Connections ────────────────────────────────────────────────────

export function addConnection(
  arch: NetworkArchitecture, fromVNet: string, toVNet: string, kind: ConnectionKind = "peering",
): NetworkArchitecture {
  // Skip if the same edge already exists
  if (arch.connections.some((c) => c.from_vnet === fromVNet && c.to_vnet === toVNet)) {
    return arch;
  }
  return {
    ...arch,
    connections: [...arch.connections, {
      from_vnet: fromVNet, to_vnet: toVNet, kind, description: "",
    }],
  };
}

export function removeConnection(
  arch: NetworkArchitecture, index: number,
): NetworkArchitecture {
  return { ...arch, connections: arch.connections.filter((_, i) => i !== index) };
}

// ─── Utils ──────────────────────────────────────────────────────────

function uniqueName(taken: string[], base: string): string {
  const set = new Set(taken);
  if (!set.has(base)) return base;
  let i = 2;
  while (set.has(`${base}-${i}`)) i++;
  return `${base}-${i}`;
}

export const SERVICE_KINDS: ServiceKind[] = [
  "compute", "data", "storage", "security", "network", "ai", "integration", "monitoring",
];

export const SUBNET_PURPOSES: SubnetPurpose[] = [
  "app", "data", "private-endpoint", "firewall", "gateway", "ai-foundry", "shared", "management",
];

export const VNET_ROLES: VNetRole[] = [
  "hub", "spoke-data", "spoke-app", "spoke-ai", "spoke-shared", "single",
];

export const CONNECTION_KINDS: ConnectionKind[] = [
  "peering", "expressroute", "vpn", "private-link", "internet",
];
