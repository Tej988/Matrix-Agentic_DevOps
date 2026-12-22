// Catalog store. Two sources of truth, layered:
//
//   1. Auto-derived  — every Architecture Studio service becomes a Component
//                      entity; every Project becomes a System. Recomputed on
//                      every projects-store change so a rename in the Studio
//                      surfaces here instantly. No persistence — derived
//                      entities are stateless.
//
//   2. Registered    — entities the user pasted via catalog-info.yaml (B3
//                      phase 2). Persisted in localStorage and unioned with
//                      the derived layer at render time.
//
// React hook (useCatalogEntities) combines both layers and listens to BOTH
// the projects store and the registered-entities store so the UI updates
// when either changes. Mirrors the listener pattern used everywhere else.
import { useEffect, useMemo, useState } from "react";
import { listProjects, getProject } from "../../lib/projects";
import type { Project } from "../../lib/projects";
import type { NetworkService, ServiceKind, VNet } from "../../components/arch-editor/types";
import { type CatalogEntity, type EntityRelation, refOf } from "./catalog-types";

// ── Registered entities (manual + discovered) — persisted ──────────────────
const LKEY = "mado.catalog.entities.v1";

type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

function readRegistered(): CatalogEntity[] {
  try {
    const raw = localStorage.getItem(LKEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CatalogEntity[]) : [];
  } catch { return []; }
}
function writeRegistered(v: CatalogEntity[]) {
  try { localStorage.setItem(LKEY, JSON.stringify(v)); }
  catch (err) { console.error("Failed to persist catalog:", err); return; }
  emit();
}

/** Add or upsert a registered entity. Replaces by id. */
export function upsertEntity(e: CatalogEntity): void {
  const cur = readRegistered().filter((x) => x.id !== e.id);
  writeRegistered([...cur, e]);
}
export function removeEntity(id: string): void {
  writeRegistered(readRegistered().filter((x) => x.id !== id));
}
export function listRegistered(): CatalogEntity[] { return readRegistered(); }

// ── Auto-derive Components + Systems from the projects store ───────────────
/** Map a ServiceKind to a tag set so filtering picks them up. */
const KIND_TAGS: Record<ServiceKind, string[]> = {
  compute: ["compute"],
  data: ["data-tier", "data"],
  storage: ["storage"],
  security: ["security"],
  network: ["network"],
  ai: ["ai", "ml"],
  integration: ["integration"],
  monitoring: ["monitoring", "observability"],
};

function deriveFromProject(p: Project): CatalogEntity[] {
  const out: CatalogEntity[] = [];
  const systemRef = refOf("System", p.name);
  // 1. The project → System.
  out.push({
    id: systemRef, kind: "System", name: p.name,
    description: `Project · ${p.cloud.toUpperCase()}${p.region ? ` · ${p.region}` : ""}`,
    owner: p.owner || undefined,
    domain: p.compliance && p.compliance !== "none" ? p.compliance : undefined,
    annotations: {
      "mado/project-id": p.id,
      "mado/cloud": p.cloud,
      ...(p.dataClass ? { "mado/data-class": p.dataClass } : {}),
      ...(p.compliance ? { "mado/compliance": p.compliance } : {}),
    },
    tags: [p.cloud, ...(p.compliance ? [p.compliance] : []), ...(p.dataClass ? [p.dataClass] : [])].filter(Boolean),
    relations: [],
    source: "derived",
    updatedAt: p.updatedAt,
  });

  // 2. Every NetworkService → Component.
  for (const env of p.environments ?? []) {
    for (const archDef of env.architectures ?? []) {
      const arch = archDef.arch;
      if (!arch) continue;
      const vnets: VNet[] = arch.vnets ?? [];
      for (const v of vnets) {
        for (const s of v.subnets ?? []) {
          for (const svc of s.services ?? []) {
            const compRef = refOf("Component", svc.name);
            const relations: EntityRelation[] = [{ type: "partOf", ref: systemRef }];
            if (p.owner) relations.push({ type: "ownedBy", ref: `group:${p.owner}`, label: p.owner });
            out.push({
              id: compRef, kind: "Component", name: svc.name,
              description: `${prettyKind(svc.kind)} in ${v.name}/${s.name}${svc.private_endpoint ? " · private endpoint" : ""}`,
              owner: p.owner || undefined,
              domain: p.compliance && p.compliance !== "none" ? p.compliance : undefined,
              componentType: componentTypeFor(svc),
              lifecycle: env.name.toLowerCase().includes("prod") ? "production" : "experimental",
              annotations: {
                "mado/project-id": p.id,
                "mado/environment-id": env.id,
                "mado/environment": env.name,
                "mado/architecture-id": archDef.id,
                "mado/architecture": archDef.name,
                "mado/vnet": v.name,
                "mado/subnet": s.name,
                "mado/cloud": (v.cloud ?? p.cloud),
                "mado/service-kind": svc.kind,
                ...(svc.tfType ? { "mado/tf-type": svc.tfType } : {}),
              },
              tags: Array.from(new Set([
                ...(KIND_TAGS[svc.kind] ?? []),
                v.cloud ?? p.cloud,
                ...(svc.private_endpoint ? ["private"] : []),
              ])),
              relations,
              source: "derived",
              updatedAt: env.architectures.find((a) => a.id === archDef.id)?.updatedAt ?? p.updatedAt,
            });
          }
        }
      }
    }
  }
  return out;
}

const prettyKind = (k: ServiceKind) => k === "ai" ? "AI service" : k.charAt(0).toUpperCase() + k.slice(1) + " service";

function componentTypeFor(svc: NetworkService): "service" | "website" | "library" {
  if (/website|web|static|gateway|cdn/i.test(svc.name)) return "website";
  return "service";
}

/** Merge derived + registered, registered wins on id conflict so manual
 *  edits override the auto-pulled defaults. */
export function listEntities(): CatalogEntity[] {
  const derived = listProjects().flatMap(deriveFromProject);
  const registered = readRegistered();
  const byId = new Map<string, CatalogEntity>();
  for (const e of derived) byId.set(e.id, e);
  for (const e of registered) byId.set(e.id, e); // override
  return Array.from(byId.values()).sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
}

export function getEntity(id: string): CatalogEntity | undefined {
  return listEntities().find((e) => e.id === id);
}

/** Resolve a ref to an entity if it exists; otherwise return undefined
 *  so the UI can render an "unresolved ref" hint. */
export function resolveRef(ref: string): CatalogEntity | undefined {
  return listEntities().find((e) => e.id === ref);
}

/** Look up the human-readable Project name for a derived entity, if any. */
export function projectForEntity(e: CatalogEntity): Project | null {
  const pid = e.annotations["mado/project-id"];
  if (!pid) return null;
  return getProject(pid) ?? null;
}

// ── Hook — listens to BOTH the projects store and the catalog store ────────
import { useProjects } from "../../lib/projects";

export function useCatalogEntities(): CatalogEntity[] {
  // useProjects() already wires into the projects listener pattern.
  const projects = useProjects();
  // Local listener for the registered-entities store so we re-derive when
  // a catalog-info.yaml is pasted.
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const l = () => setTick((t) => t + 1);
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  // Re-derive whenever either source changes. useMemo keeps identity stable
  // across renders that don't actually mutate anything.
  return useMemo(() => listEntities(), [projects, tick]);
}
