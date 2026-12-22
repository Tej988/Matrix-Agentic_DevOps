// Software Templates registry — the v1 golden-path scaffolders.
//
// Each template is self-contained: parameters + a `run` function that
// uses the existing platform primitives (createProject, addEnvironment,
// addArchitecture, addService) to produce the output. No new mutators
// are introduced here — templates compose what's already there.
//
// Adding a template = add an entry to TEMPLATES. The browse + run UI is
// fully driven by this list.
import { FolderPlus, Layers, Copy, Boxes } from "lucide-react";
import {
  listProjects, createProject, addEnvironment, addArchitecture, updateArchitecture,
  setActiveArch,
} from "../../lib/projects";
import { buildArchitectureFromKind, type ArchitectureKind } from "../architecture-studio/arch-templates";
import { STENCIL_CATALOG } from "../../components/arch-editor/stencil-catalog";
import { addService } from "../../components/arch-editor/mutators";
import type { NetworkArchitecture, NetworkService } from "../../components/arch-editor/types";
import type { Template } from "./template-types";

// ── 1. New project + initial architecture ─────────────────────────────────
const NEW_PROJECT: Template = {
  id: "new-project-with-arch",
  name: "New project with seed architecture",
  category: "Project",
  description: "Spins up a project, a Development environment, and a seed architecture from a chosen kind (infra / data / cicd / monitoring / security). The fastest way from zero to a usable canvas.",
  icon: FolderPlus,
  tags: ["project", "scaffold", "fast-start"],
  parameters: () => [
    { kind: "text", key: "name", label: "Project name", required: true, placeholder: "e.g. payments-platform" },
    { kind: "cloud", key: "cloud", label: "Cloud", default: "azure" },
    {
      kind: "select", key: "kind", label: "Architecture kind", default: "infrastructure",
      options: [
        { value: "infrastructure", label: "Infrastructure", description: "Hub-spoke baseline · AKS / storage / key vault / observability" },
        { value: "data",           label: "Data & AI",       description: "Lakehouse · object storage + warehouse + ETL + ML endpoints" },
        { value: "cicd",           label: "DevOps CI/CD",    description: "Build + artefact + deploy · registry, runners, scan + sign" },
        { value: "monitoring",     label: "Monitoring",      description: "Logs + metrics + traces + alerts + dashboards" },
        { value: "security",       label: "Security",        description: "Firewall + WAF + bastion + identity + audit" },
      ],
    },
    {
      kind: "select", key: "compliance", label: "Compliance regime", default: "none",
      options: [
        { value: "none",     label: "None" },
        { value: "SOC 2",    label: "SOC 2" },
        { value: "PCI-DSS",  label: "PCI-DSS" },
        { value: "HIPAA",    label: "HIPAA" },
        { value: "GDPR",     label: "GDPR" },
        { value: "FedRAMP",  label: "FedRAMP" },
      ],
    },
    { kind: "text", key: "owner", label: "Owner", description: "Group or email (surfaces in the Catalog).", placeholder: "team-payments" },
    { kind: "text", key: "region", label: "Primary region", placeholder: "East US" },
  ],
  run: (values) => {
    const name = String(values.name ?? "").trim() || "Untitled project";
    const cloud = (values.cloud as "azure" | "aws" | "gcp") ?? "azure";
    const kind = (values.kind as ArchitectureKind) ?? "infrastructure";
    const compliance = values.compliance && values.compliance !== "none" ? String(values.compliance) : undefined;
    const owner = String(values.owner ?? "").trim() || undefined;
    const region = String(values.region ?? "").trim() || undefined;

    const project = createProject(name, cloud, { compliance, owner, region });
    const env = project.environments[0]; // "Development" auto-created
    const seed = buildArchitectureFromKind(cloud, kind);
    const arch = addArchitecture(project.id, env.id, kindLabel(kind), { arch: seed, kind });
    setActiveArch(project.id, env.id, arch.id);
    return {
      message: `Created ${project.name} · ${env.name} · ${arch.name} (seeded ${kindLabel(kind)}).`,
      navigateTo: "/architecture",
      setActive: { projectId: project.id, environmentId: env.id, architectureId: arch.id },
    };
  },
};

// ── 2. Clone an existing architecture into a new environment ──────────────
const CLONE_ARCH: Template = {
  id: "clone-architecture-to-new-env",
  name: "Promote architecture to a new environment",
  category: "Environment",
  description: "Copies an existing architecture into a fresh environment on the same project (e.g. Dev → Staging). Annotations + layout + IaC settings are duplicated so you keep your work.",
  icon: Copy,
  tags: ["clone", "promote", "environment"],
  parameters: () => [
    {
      kind: "select", key: "source", label: "Source architecture",
      description: "Pick an existing project + environment + architecture.",
      required: true,
      options: listArchitectureChoices(),
    },
    { kind: "text", key: "envName", label: "New environment name", required: true, placeholder: "e.g. Staging" },
  ],
  run: (values) => {
    const sourceId = String(values.source ?? "");
    const envName = String(values.envName ?? "").trim();
    if (!sourceId) throw new Error("Pick a source architecture.");
    if (!envName) throw new Error("New environment name is required.");
    const [projectId, srcEnvId, srcArchId] = sourceId.split("/");
    const project = listProjects().find((p) => p.id === projectId);
    const srcEnv = project?.environments.find((e) => e.id === srcEnvId);
    const srcArch = srcEnv?.architectures.find((a) => a.id === srcArchId);
    if (!project || !srcEnv || !srcArch) throw new Error("Source architecture no longer exists.");

    const newEnv = addEnvironment(project.id, envName);
    // Deep-clone the relevant fields. IDs are freshly minted by addArchitecture.
    const cloned = addArchitecture(project.id, newEnv.id, `${srcArch.name} (${envName})`, {
      kind: srcArch.kind,
      arch: srcArch.arch ? cloneArch(srcArch.arch) : null,
      layout: srcArch.layout ? { ...srcArch.layout } : undefined,
      annotations: srcArch.annotations ? srcArch.annotations.map((a) => ({ ...a })) : undefined,
      iacFormat: srcArch.iacFormat,
      settings: srcArch.settings ? { ...srcArch.settings } : undefined,
      prompt: srcArch.prompt,
    });
    setActiveArch(project.id, newEnv.id, cloned.id);
    return {
      message: `Cloned ${srcArch.name} (${srcEnv.name}) → ${newEnv.name} on ${project.name}.`,
      navigateTo: "/architecture",
      setActive: { projectId: project.id, environmentId: newEnv.id, architectureId: cloned.id },
    };
  },
};

// ── 3. Add a service from the stencil catalog to an existing arch ─────────
const ADD_SERVICE: Template = {
  id: "add-service-from-stencil",
  name: "Add a service from the catalog",
  category: "Service",
  description: "Inserts a stencil-backed service (AKS, Postgres, Key Vault, …) into an existing architecture. The service lands in the subnet whose purpose matches its default — same heuristic the AI Architect FAB uses.",
  icon: Boxes,
  tags: ["service", "add"],
  parameters: () => [
    {
      kind: "select", key: "destination", label: "Destination architecture",
      description: "Pick where the service should be added.",
      required: true,
      options: listArchitectureChoices(),
    },
    {
      kind: "select", key: "stencil", label: "Service",
      description: "Cataloged services across Azure / AWS / GCP.",
      required: true,
      options: STENCIL_CATALOG.map((s) => ({
        value: s.key, label: `${s.display} (${s.cloud.toUpperCase()})`, description: s.aliases.join(" · "),
      })),
    },
  ],
  run: (values) => {
    const destId = String(values.destination ?? "");
    const stencilKey = String(values.stencil ?? "");
    if (!destId || !stencilKey) throw new Error("Destination + service are required.");
    const [projectId, envId, archId] = destId.split("/");
    const project = listProjects().find((p) => p.id === projectId);
    const env = project?.environments.find((e) => e.id === envId);
    const archDef = env?.architectures.find((a) => a.id === archId);
    if (!project || !env || !archDef || !archDef.arch) throw new Error("Destination architecture is empty or missing.");
    const stencil = STENCIL_CATALOG.find((s) => s.key === stencilKey);
    if (!stencil) throw new Error(`Unknown stencil ${stencilKey}.`);

    // Pick the subnet whose purpose matches the stencil; fall back to the
    // first subnet of the first spoke (or single VNet).
    let target: { vnet: string; subnet: string } | null = null;
    for (const v of archDef.arch.vnets) {
      const s = v.subnets.find((x) => x.purpose === stencil.defaultSubnetPurpose);
      if (s) { target = { vnet: v.name, subnet: s.name }; break; }
    }
    if (!target) {
      const v = archDef.arch.vnets.find((x) => x.role === "spoke-app" || x.role === "single") ?? archDef.arch.vnets[0];
      const s = v?.subnets[0];
      if (v && s) target = { vnet: v.name, subnet: s.name };
    }
    if (!target) throw new Error("Architecture has no subnets to drop a service into.");

    let next = addService(archDef.arch, target.vnet, target.subnet);
    next = renameLastService(next, target.vnet, target.subnet, stencil.display, stencil.kind);
    updateArchitecture(project.id, env.id, archDef.id, { arch: next });
    setActiveArch(project.id, env.id, archDef.id);
    return {
      message: `Added ${stencil.display} to ${archDef.name} · ${target.vnet}/${target.subnet}.`,
      navigateTo: "/architecture",
      setActive: { projectId: project.id, environmentId: env.id, architectureId: archDef.id },
    };
  },
};

export const TEMPLATES: Template[] = [NEW_PROJECT, CLONE_ARCH, ADD_SERVICE];

// ─── Helpers ────────────────────────────────────────────────────────────────
function kindLabel(kind: ArchitectureKind): string {
  switch (kind) {
    case "infrastructure": return "Infrastructure";
    case "data": return "Data & AI";
    case "cicd": return "DevOps CI/CD";
    case "monitoring": return "Monitoring";
    case "security": return "Security";
    default: return "Architecture";
  }
}

/** Build the select options for "pick an existing project/env/architecture".
 *  Encoded as `${projectId}/${envId}/${archId}` so the template `run`
 *  function can split it cleanly. */
function listArchitectureChoices(): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  for (const p of listProjects()) {
    for (const env of p.environments ?? []) {
      for (const a of env.architectures ?? []) {
        if (!a.arch) continue;
        out.push({ value: `${p.id}/${env.id}/${a.id}`, label: `${p.name} · ${env.name} · ${a.name}` });
      }
    }
  }
  return out;
}

/** Structured clone for the architecture object — JSON round-trip is fine,
 *  shape contains nothing non-serialisable. */
function cloneArch(arch: NetworkArchitecture): NetworkArchitecture {
  return JSON.parse(JSON.stringify(arch));
}

/** Same renamer the AI Architect FAB uses after addService inserts the
 *  default placeholder. */
function renameLastService(
  arch: NetworkArchitecture, vnetName: string, subnetName: string, displayName: string, kind: NetworkService["kind"],
): NetworkArchitecture {
  return {
    ...arch,
    vnets: arch.vnets.map((v) => v.name !== vnetName ? v : {
      ...v,
      subnets: v.subnets.map((s) => s.name !== subnetName ? s : {
        ...s,
        services: s.services.map((sv, i, arr): NetworkService =>
          i === arr.length - 1 ? { ...sv, name: displayName, kind } : sv,
        ),
      }),
    }),
  };
}

// `Layers` import kept so future Environment-targeted templates can use it
// without re-importing. (Tree-shaken if no template references it.)
export const _RESERVED_ICONS = { Layers };
