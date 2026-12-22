// Client-side dispatcher for approved Matrix AI write tools.
//
// Architecture mutations live in localStorage (lib/projects.ts) so
// they execute in the browser. Each ``arch.*`` tool maps to an
// existing mutator from ``components/arch-editor/mutators`` + a save
// through ``updateArchitecture()`` on the active arch.
//
// Server-side tools (``apply_iac_plan``, ``execute_cloud_op``,
// ``open_pull_request``) aren't wired here yet — they return
// ``ok=false`` with an "unsupported" message so the audit row still
// closes cleanly.
//
// All executors return an ``ExecutionResult`` that the caller POSTs
// to ``/api/matrix-ai/approvals/{id}/execution`` to close the audit
// trail.
import type {
  Cloud, Connection, ConnectionKind, NetworkArchitecture,
  ServiceKind, SubnetPurpose, VNet, VNetRole,
} from "../../components/arch-editor/types";
import {
  addConnection, addResourceGroup, addService, addSubnet, addVNet, updateVNet,
} from "../../components/arch-editor/mutators";
import {
  addArchitecture, archiveProject, createProject, getActiveArchitecture, getProject,
  listProjects, setActiveArch, setActiveProjectId, updateArchitecture, updateProject,
} from "../../lib/projects";
import { buildArchitectureFromKind, type ArchitectureKind } from "../architecture-studio/arch-templates";
import { generateIacBundle } from "../architecture-studio/iac-gen";
import { generateArchitectureFromPlan } from "../../lib/api/architecture";
import { setStagedIacBundle, readStagedIacBundle } from "../../lib/api/infra-composer";
import { pushToProvider } from "../../lib/api/gitops";
import type { IacFormat } from "../../lib/projects";
import type { ToolArg } from "../../lib/api/matrix-ai";

export interface ExecutionResult {
  ok: boolean;
  summary: string;
  /** Free-form extras for the audit row (e.g. before/after counts). */
  details?: Record<string, unknown>;
}

/** Resolve a tool_args list to a typed argmap. Missing args → null. */
function argMap(args: ToolArg[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of args) out[a.name] = a.value;
  return out;
}

const VALID_SERVICE_KIND: ServiceKind[] = [
  "compute", "data", "storage", "security",
  "network", "ai", "integration", "monitoring",
];

const VALID_SUBNET_PURPOSE: SubnetPurpose[] = [
  "app", "data", "private-endpoint", "firewall",
  "gateway", "ai-foundry", "shared", "management",
];

const VALID_CLOUDS: Cloud[] = ["azure", "aws", "gcp"];

const VALID_VNET_ROLE: VNetRole[] = [
  "hub", "spoke-data", "spoke-app", "spoke-ai", "spoke-shared", "single",
];

const VALID_CONNECTION_KIND: ConnectionKind[] = [
  "peering", "expressroute", "vpn", "private-link", "internet",
];

const VALID_ARCH_KIND: ArchitectureKind[] = [
  "blank", "infrastructure", "data", "cicd", "monitoring", "security",
];

const VALID_IAC_FORMAT: IacFormat[] = [
  "terraform", "arm", "cloudformation", "deployment-manager",
];

const VALID_GIT_PROVIDER = ["github", "gitlab", "bitbucket", "azure_devops"] as const;

/** Look up the active architecture + return a typed save fn. The
 *  returned function applies ``next`` to the same project / env /
 *  arch slot. Returns null if there's no active arch (the tool
 *  can't run). */
function activeArchHandle():
  | { arch: NetworkArchitecture; save: (next: NetworkArchitecture) => void }
  | null {
  const sel = getActiveArchitecture();
  if (!sel) return null;
  const arch = sel.architecture.arch;
  if (!arch) return null;
  const save = (next: NetworkArchitecture) =>
    updateArchitecture(sel.project.id, sel.environment.id, sel.architecture.id, { arch: next });
  return { arch, save };
}

/** Dispatch one approved tool call. Pure: doesn't touch the backend. */
export async function executeApprovedTool(
  toolId: string,
  toolArgs: ToolArg[],
): Promise<ExecutionResult> {
  const args = argMap(toolArgs);

  switch (toolId) {
    // ── IaC + Git tools (Layer 3) ─────────────────────────────────
    case "iac.generate_terraform": {
      const sel = getActiveArchitecture();
      if (!sel) return fail("No active architecture to generate IaC from.");
      const arch = sel.architecture.arch;
      if (!arch) return fail(`Architecture '${sel.architecture.name}' is empty — add VNets/services first.`);
      const formatArg = args.format || sel.architecture.iacFormat || sel.project.iacFormat || "terraform";
      if (!VALID_IAC_FORMAT.includes(formatArg as IacFormat)) {
        return fail(`Unsupported format '${formatArg}'. Use terraform | cloudformation | arm | deployment-manager.`);
      }
      const bundle = generateIacBundle(arch, sel.project.cloud, "PROD", formatArg as IacFormat);
      setStagedIacBundle({
        files: bundle.files,
        format: formatArg as IacFormat,
        archRef: {
          projectId: sel.project.id,
          environmentId: sel.environment.id,
          architectureId: sel.architecture.id,
          projectName: sel.project.name,
          architectureName: sel.architecture.name,
          cloud: sel.project.cloud,
        },
      });
      return ok(
        `Generated ${formatArg} bundle for '${sel.architecture.name}' (${bundle.files.length} file(s)) and staged it for the Composer.`,
        { format: formatArg, fileCount: bundle.files.length, files: bundle.files.map((f) => f.path) },
      );
    }

    case "gh.open_pr": {
      const staged = readStagedIacBundle();
      if (!staged) {
        return fail("No staged IaC bundle to push. Run `iac.generate_terraform` first.");
      }
      const provider = (args.provider || "github").toLowerCase();
      if (!VALID_GIT_PROVIDER.includes(provider as typeof VALID_GIT_PROVIDER[number])) {
        return fail(`Unsupported provider '${provider}'. Use github | gitlab | bitbucket | azure_devops.`);
      }
      const title = args.title || `infra: ${staged.archRef.architectureName}`;
      const result = await pushToProvider({
        provider,
        files: staged.files.map((f) => ({ path: f.path, content: f.content })),
        branch: args.branch || "",
        base_branch: args.base_branch || "main",
        path_prefix: args.path_prefix || "infra",
        commit_message: args.commit_message || title,
        create_pr: true,
      });
      if (!result.ok) {
        const reason = result.configured
          ? (result.detail || "push failed")
          : `'${provider}' is not configured server-side — set the matching token in backend/.env`;
        return fail(`Could not open PR: ${reason}`);
      }
      return ok(
        result.pr_url
          ? `Opened PR on ${result.provider}: ${result.pr_url}`
          : `Pushed to ${result.provider} branch '${result.branch}'.`,
        { provider: result.provider, branch: result.branch, pr_url: result.pr_url, commit_url: result.commit_url },
      );
    }

    // ── App-level refactor tools (Layer 2) ────────────────────────
    case "arch.duplicate_into_env": {
      const projectId = resolveProjectId(args.projectId);
      if (!projectId) return fail("No active project to duplicate within.");
      const project = getProject(projectId);
      if (!project) return fail(`Project '${projectId}' not found.`);
      const { sourceArchId, newName } = args;
      if (!sourceArchId) return fail("Missing sourceArchId.");
      const sourceArch = findArchInProject(project, sourceArchId);
      if (!sourceArch) return fail(`Architecture '${sourceArchId}' not found in project '${project.name}'.`);
      const targetEnvId = args.targetEnvId && args.targetEnvId !== "default"
        ? args.targetEnvId
        : project.environments[0]?.id;
      if (!targetEnvId) return fail("No target environment to duplicate into.");
      const created = addArchitecture(
        projectId, targetEnvId,
        newName || `${sourceArch.arch.name} (copy)`,
        {
          kind: sourceArch.arch.kind,
          arch: sourceArch.arch.arch ? structuredClone(sourceArch.arch.arch) : null,
          layout: sourceArch.arch.layout ? structuredClone(sourceArch.arch.layout) : undefined,
          annotations: sourceArch.arch.annotations ? structuredClone(sourceArch.arch.annotations) : undefined,
          iacFormat: sourceArch.arch.iacFormat,
        },
      );
      setActiveArch(projectId, targetEnvId, created.id);
      return ok(
        `Duplicated '${sourceArch.arch.name}' → '${created.name}' in ${project.name}.`,
        { sourceArchId, targetEnvId, newArchId: created.id },
      );
    }

    case "arch.merge": {
      const projectId = resolveProjectId(args.projectId);
      if (!projectId) return fail("No active project.");
      const project = getProject(projectId);
      if (!project) return fail(`Project '${projectId}' not found.`);
      const { sourceEnvId, sourceArchId, targetEnvId, targetArchId, strategy = "into-target" } = args;
      if (!sourceArchId || !targetArchId) return fail("Missing sourceArchId or targetArchId.");
      const source = findArchInProject(project, sourceArchId, sourceEnvId);
      const target = findArchInProject(project, targetArchId, targetEnvId);
      if (!source) return fail(`Source arch '${sourceArchId}' not found.`);
      if (!target) return fail(`Target arch '${targetArchId}' not found.`);
      const srcArch = source.arch.arch;
      const tgtArch = target.arch.arch;
      if (!srcArch) return fail(`Source arch '${source.arch.name}' has no canvas yet.`);
      if (!tgtArch) return fail(`Target arch '${target.arch.name}' has no canvas yet.`);
      const preferSource = strategy === "into-target-prefer-source";

      const tgtByName = new Map(tgtArch.vnets.map((v) => [v.name, v]));
      const mergedVnets: VNet[] = tgtArch.vnets.map((v) => {
        const srcMatch = srcArch.vnets.find((s) => s.name === v.name);
        return srcMatch && preferSource ? srcMatch : v;
      });
      for (const sv of srcArch.vnets) {
        if (!tgtByName.has(sv.name)) mergedVnets.push(sv);
      }
      // Connections — dedupe by (from, to, kind).
      const connKey = (c: Connection) => `${c.from_vnet}|${c.to_vnet}|${c.kind}`;
      const seen = new Set(tgtArch.connections.map(connKey));
      const mergedConnections: Connection[] = [...tgtArch.connections];
      for (const sc of srcArch.connections) {
        if (!seen.has(connKey(sc))) mergedConnections.push(sc);
      }
      const next: NetworkArchitecture = {
        ...tgtArch,
        vnets: mergedVnets,
        connections: mergedConnections,
      };
      updateArchitecture(projectId, target.envId, target.arch.id, { arch: next });
      return ok(
        `Merged '${source.arch.name}' → '${target.arch.name}' (${mergedVnets.length} VNets, ${mergedConnections.length} connections; strategy=${strategy}).`,
        { sourceArchId, targetArchId, strategy, mergedVnets: mergedVnets.length },
      );
    }

    case "project.migrate_cloud": {
      const projectId = resolveProjectId(args.projectId);
      if (!projectId) return fail("No active project.");
      const project = getProject(projectId);
      if (!project) return fail(`Project '${projectId}' not found.`);
      const { targetCloud } = args;
      if (!targetCloud || !VALID_CLOUDS.includes(targetCloud as Cloud)) {
        return fail(`Unsupported targetCloud '${targetCloud}'. Use azure | aws | gcp.`);
      }
      if (project.cloud === targetCloud) {
        return ok(`Project '${project.name}' is already on ${targetCloud}; no change needed.`);
      }
      updateProject(projectId, { cloud: targetCloud as Cloud });
      // Walk every arch in every env and update per-VNet cloud labels.
      let touched = 0;
      for (const env of project.environments) {
        for (const a of env.architectures) {
          if (!a.arch) continue;
          const next: NetworkArchitecture = {
            ...a.arch,
            vnets: a.arch.vnets.map((v) => ({ ...v, cloud: targetCloud as Cloud })),
          };
          updateArchitecture(projectId, env.id, a.id, { arch: next });
          touched++;
        }
      }
      return ok(
        `Migrated project '${project.name}' from ${project.cloud} → ${targetCloud} (${touched} arch(s) touched). Cloud-specific resource kinds were NOT translated.`,
        { projectId, from: project.cloud, to: targetCloud, archs_touched: touched },
      );
    }

    case "workspace.archive_project": {
      const projectId = resolveProjectId(args.projectId);
      if (!projectId) return fail("Missing projectId.");
      const project = getProject(projectId);
      if (!project) return fail(`Project '${projectId}' not found.`);
      archiveProject(projectId);
      return ok(`Archived project '${project.name}'.`, { projectId });
    }

    case "arch.rename_service_everywhere": {
      const projectId = resolveProjectId(args.projectId);
      if (!projectId) return fail("No active project.");
      const project = getProject(projectId);
      if (!project) return fail(`Project '${projectId}' not found.`);
      const { oldName, newName } = args;
      if (!oldName || !newName) return fail("Missing oldName or newName.");
      let renamedCount = 0;
      let archsTouched = 0;
      for (const env of project.environments) {
        for (const a of env.architectures) {
          if (!a.arch) continue;
          let archChanged = false;
          const next: NetworkArchitecture = {
            ...a.arch,
            vnets: a.arch.vnets.map((v) => ({
              ...v,
              subnets: v.subnets.map((s) => ({
                ...s,
                services: s.services.map((svc) => {
                  if (svc.name === oldName) {
                    archChanged = true;
                    renamedCount++;
                    return { ...svc, name: newName };
                  }
                  return svc;
                }),
              })),
            })),
          };
          if (archChanged) {
            updateArchitecture(projectId, env.id, a.id, { arch: next });
            archsTouched++;
          }
        }
      }
      if (renamedCount === 0) {
        return ok(
          `No services named '${oldName}' found in project '${project.name}'.`,
          { projectId, oldName, newName, renamed: 0 },
        );
      }
      return ok(
        `Renamed '${oldName}' → '${newName}' on ${renamedCount} service(s) across ${archsTouched} architecture(s) in '${project.name}'.`,
        { projectId, oldName, newName, renamed: renamedCount, archs_touched: archsTouched },
      );
    }

    // ── Portal-level write tools ──────────────────────────────────
    case "portal.create_project": {
      const { name, cloud = "azure", owner, region, dataClass, iacFormat } = args;
      if (!name) return fail("Missing project name.");
      if (!VALID_CLOUDS.includes(cloud as Cloud)) {
        return fail(`Unsupported cloud '${cloud}'. Use azure | aws | gcp.`);
      }
      const proj = createProject(name, cloud as Cloud, {
        owner: owner || undefined,
        region: region || undefined,
        dataClass: (dataClass as never) || undefined,
        iacFormat: (iacFormat as never) || undefined,
      });
      return ok(
        `Created project '${proj.name}' (${cloud}) and selected it as active.`,
        { projectId: proj.id, cloud },
      );
    }

    case "portal.create_architecture": {
      const projectIdArg = args.projectId ?? "active";
      const envIdArg = args.envId ?? "default";
      const { name = "Architecture", kind, brief } = args;
      const projectId = projectIdArg === "active"
        ? (getActiveArchitecture()?.project.id ?? listProjects()[0]?.id ?? "")
        : projectIdArg;
      if (!projectId) return fail("No active project to create the architecture under. Run portal.create_project first.");
      const project = getProject(projectId);
      if (!project) return fail(`Project '${projectId}' not found.`);
      const envId = envIdArg === "default"
        ? (project.environments[0]?.id ?? "")
        : envIdArg;
      if (!envId) return fail(`No environment found on project '${project.name}'.`);

      // Pick the seed source. Two paths, in priority order:
      //   1. `brief` present  → real /api/agents/intent + /api/agents/network
      //      chain. Used when the user actually said *what* they want
      //      ("databricks + open ai", "small web app on AKS", etc.).
      //      This is the only way to honour user intent rather than
      //      slapping down a generic hub-spoke template.
      //   2. `kind` only       → static starter from arch-templates.
      //      Kept for fast scaffolding when the user just wants a
      //      shape (blank/data/cicd) without specifics.
      let seed: NetworkArchitecture | undefined;
      let sourceLabel = "";
      if (brief && brief.trim()) {
        try {
          seed = await generateArchitectureFromPlan(brief.trim(), project.cloud);
          sourceLabel = " (generated from your brief)";
        } catch (err) {
          // Fall back to the kind template — better to seed *something*
          // than to leave the architecture blank on a backend hiccup.
          if (kind && VALID_ARCH_KIND.includes(kind as ArchitectureKind)) {
            seed = buildArchitectureFromKind(project.cloud, kind as ArchitectureKind);
            sourceLabel = ` (brief generation failed; seeded as ${kind})`;
          } else {
            return fail(
              `Architecture generation failed: ${
                err instanceof Error ? err.message : String(err)
              }. Pass a 'kind' fallback (blank, infrastructure, data, cicd, monitoring, security) or check the backend.`,
            );
          }
        }
      } else if (kind && VALID_ARCH_KIND.includes(kind as ArchitectureKind)) {
        seed = buildArchitectureFromKind(project.cloud, kind as ArchitectureKind);
        sourceLabel = ` (seeded as ${kind})`;
      }

      const created = addArchitecture(projectId, envId, name, {
        kind: (kind as ArchitectureKind) || undefined,
        arch: seed,
      });
      setActiveArch(projectId, envId, created.id);
      return ok(
        `Created architecture '${created.name}' under project '${project.name}'${sourceLabel}.`,
        { projectId, envId, archId: created.id, kind: kind || null, fromBrief: !!brief },
      );
    }

    case "portal.navigate": {
      let { path } = args;
      if (!path) return fail("Missing navigation path.");
      // ``"active"`` is the agent's projectId placeholder — swap it
      // for the current active project id before navigating.
      const activeProjectId = getActiveArchitecture()?.project.id ?? listProjects()[0]?.id;
      if (activeProjectId) {
        path = path.replace(/\/p\/active\b/, `/p/${activeProjectId}`);
      }
      if (activeProjectId) setActiveProjectId(activeProjectId);
      // Dispatch a CustomEvent the launcher consumes via useNavigate
      // — keeps tool-executor decoupled from react-router hooks.
      window.dispatchEvent(
        new CustomEvent("matrix-ai:navigate", { detail: { path } }),
      );
      return ok(`Navigating to ${path}.`, { path });
    }

    // ── Architecture canvas tools ────────────────────────────────
    case "arch.add_vnet": {
      const handle = activeArchHandle();
      if (!handle) return fail("No active architecture to mutate.");
      const { vnetName, cidr, region, role } = args;
      if (role && !VALID_VNET_ROLE.includes(role as VNetRole)) {
        return fail(`Unsupported role '${role}'. Use one of: ${VALID_VNET_ROLE.join(", ")}.`);
      }
      // Use the existing mutator's defaults, then override with the
      // agent's chosen name/cidr/region/role on the last VNet.
      const interim = addVNet(handle.arch);
      const next: NetworkArchitecture = {
        ...interim,
        vnets: interim.vnets.map((v, idx, all) =>
          idx === all.length - 1
            ? {
                ...v,
                name: vnetName || v.name,
                cidr: cidr || v.cidr,
                region: region || v.region,
                role: (role as VNetRole) || v.role,
              }
            : v),
      };
      handle.save(next);
      return ok(
        `Added VNet '${vnetName ?? "(default)"}'${cidr ? ` (${cidr})` : ""}.`,
        { vnetName, cidr, role },
      );
    }

    case "arch.add_connection": {
      const handle = activeArchHandle();
      if (!handle) return fail("No active architecture to mutate.");
      const { fromVNet, toVNet, kind = "peering" } = args;
      if (!fromVNet || !toVNet) return fail("Missing fromVNet or toVNet.");
      if (!VALID_CONNECTION_KIND.includes(kind as ConnectionKind)) {
        return fail(`Unsupported kind '${kind}'. Use one of: ${VALID_CONNECTION_KIND.join(", ")}.`);
      }
      const known = new Set(handle.arch.vnets.map((v) => v.name));
      if (!known.has(fromVNet)) return fail(`VNet '${fromVNet}' not found.`);
      if (!known.has(toVNet)) return fail(`VNet '${toVNet}' not found.`);
      const next = addConnection(handle.arch, fromVNet, toVNet, kind as ConnectionKind);
      handle.save(next);
      return ok(`Connected ${fromVNet} ↔ ${toVNet} via ${kind}.`, { fromVNet, toVNet, kind });
    }

    case "arch.add_resource_group": {
      const handle = activeArchHandle();
      if (!handle) return fail("No active architecture to mutate.");
      const { rgName, vnetName } = args;
      // The base mutator picks defaults; we rewrite the last VNet
      // with the agent's chosen rgName + vnetName.
      const interim = addResourceGroup(handle.arch);
      const next: NetworkArchitecture = {
        ...interim,
        vnets: interim.vnets.map((v, idx, all) =>
          idx === all.length - 1
            ? {
                ...v,
                name: vnetName || v.name,
                resource_group: rgName || v.resource_group,
              }
            : v),
      };
      handle.save(next);
      return ok(`Added resource group '${rgName ?? "(default)"}'.`, { rgName, vnetName });
    }

    case "arch.add_service": {
      const handle = activeArchHandle();
      if (!handle) return fail("No active architecture to mutate.");
      const { vnetName, subnetName, serviceKind = "compute", serviceName } = args;
      if (!vnetName || !subnetName) return fail("Missing vnetName or subnetName.");
      if (!VALID_SERVICE_KIND.includes(serviceKind as ServiceKind)) {
        return fail(`Unsupported serviceKind '${serviceKind}'. Use one of: ${VALID_SERVICE_KIND.join(", ")}.`);
      }
      // The base ``addService`` mutator appends a default-named
      // service; we apply the agent's chosen ``serviceName`` +
      // ``serviceKind`` by mutating the last service post-add.
      const interim = addService(handle.arch, vnetName, subnetName);
      const next: NetworkArchitecture = {
        ...interim,
        vnets: interim.vnets.map((v) => v.name !== vnetName ? v : {
          ...v,
          subnets: v.subnets.map((s) => s.name !== subnetName ? s : {
            ...s,
            services: s.services.map((svc, idx, all) =>
              idx === all.length - 1
                ? { ...svc, name: serviceName || svc.name, kind: serviceKind as ServiceKind }
                : svc),
          }),
        }),
      };
      handle.save(next);
      return ok(
        `Added ${serviceKind} service '${serviceName ?? "(unnamed)"}' to ${vnetName}/${subnetName}.`,
        { vnetName, subnetName, serviceKind, serviceName },
      );
    }

    case "arch.add_subnet": {
      const handle = activeArchHandle();
      if (!handle) return fail("No active architecture to mutate.");
      const { vnetName, subnetName, purpose = "app" } = args;
      if (!vnetName) return fail("Missing vnetName.");
      if (!VALID_SUBNET_PURPOSE.includes(purpose as SubnetPurpose)) {
        return fail(`Unsupported purpose '${purpose}'. Use one of: ${VALID_SUBNET_PURPOSE.join(", ")}.`);
      }
      const interim = addSubnet(handle.arch, vnetName);
      // The base mutator names the new subnet ``snet-N`` + sets
      // purpose=app. Rewrite the last subnet with the agent's
      // chosen name + purpose.
      const next: NetworkArchitecture = {
        ...interim,
        vnets: interim.vnets.map((v) => {
          if (v.name !== vnetName) return v;
          return {
            ...v,
            subnets: v.subnets.map((s, idx, all) =>
              idx === all.length - 1
                ? { ...s, name: subnetName || s.name, purpose: purpose as SubnetPurpose }
                : s),
          };
        }),
      };
      handle.save(next);
      return ok(
        `Added subnet '${subnetName ?? "(unnamed)"}' (${purpose}) to ${vnetName}.`,
        { vnetName, subnetName, purpose },
      );
    }

    case "arch.rename_vnet": {
      const handle = activeArchHandle();
      if (!handle) return fail("No active architecture to mutate.");
      const { oldName, newName } = args;
      if (!oldName || !newName) return fail("Missing oldName or newName.");
      const exists = handle.arch.vnets.some((v) => v.name === oldName);
      if (!exists) return fail(`VNet '${oldName}' not found on active architecture.`);
      const next = updateVNet(handle.arch, oldName, { name: newName });
      handle.save(next);
      return ok(`Renamed VNet '${oldName}' → '${newName}'.`, { oldName, newName });
    }

    // ── Server-side write tools — not wired in C4 ──
    case "apply_iac_plan":
    case "execute_cloud_op":
    case "open_pull_request":
      return fail(`Tool '${toolId}' isn't wired client-side yet — coming in a later commit.`);

    default:
      return fail(`Unknown tool '${toolId}'.`);
  }
}

function ok(summary: string, details?: Record<string, unknown>): ExecutionResult {
  return { ok: true, summary, details };
}

function fail(summary: string): ExecutionResult {
  return { ok: false, summary };
}

/** Resolve the agent's projectId placeholder. ``"active"`` → the
 *  currently-active project's id; anything else → returned as-is.
 *  Falls back to the first project in the workspace when there's
 *  no active selection but the agent passed ``"active"`` anyway. */
function resolveProjectId(raw: string | undefined): string {
  if (!raw || raw === "active") {
    return getActiveArchitecture()?.project.id ?? listProjects()[0]?.id ?? "";
  }
  return raw;
}

/** Locate an architecture inside a project by id, optionally
 *  scoped to a known env. Returns the env id alongside so callers
 *  can write back via ``updateArchitecture(projectId, envId, archId)``. */
function findArchInProject(
  project: ReturnType<typeof getProject>,
  archId: string,
  envIdHint?: string,
): { envId: string; arch: NonNullable<ReturnType<typeof getProject>>["environments"][number]["architectures"][number] } | null {
  if (!project) return null;
  const envs = envIdHint && envIdHint !== "default"
    ? project.environments.filter((e) => e.id === envIdHint)
    : project.environments;
  for (const env of envs) {
    const a = env.architectures.find((x) => x.id === archId);
    if (a) return { envId: env.id, arch: a };
  }
  // If envIdHint was supplied but missed, fall back to scanning all envs.
  if (envIdHint && envIdHint !== "default") {
    for (const env of project.environments) {
      const a = env.architectures.find((x) => x.id === archId);
      if (a) return { envId: env.id, arch: a };
    }
  }
  return null;
}
