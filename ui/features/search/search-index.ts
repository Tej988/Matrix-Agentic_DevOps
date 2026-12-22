// Federated search index for the Cmd-K palette. Providers flatten every
// surface the user might want to jump to into a uniform shape; the palette
// filters case-insensitive across title + subtitle + keywords. Add a provider
// by exporting another function and including it in buildIndex() — no other
// code changes.
//
// Beast-Mode Tier A Commit 2 extension: added Findings / Templates / Catalog
// / Recent providers and path-scoped hrefs (/p/:projectId/* — falls back to
// the legacy flat routes for items not yet bound to a project scope).
import type { ComponentType } from "react";
import {
  Sparkles, Network, FolderGit2, Layers, BookMarked, Settings, Building2, CreditCard,
  Users, UsersRound, Plug, ShieldCheck, LifeBuoy, User, AlertTriangle, FilePlus2, Boxes, Clock,
} from "lucide-react";
import { MODULES } from "../../lib/registry";
import {
  listProjects, setActiveProjectId, setActiveArch, getActiveProjectId,
} from "../../lib/projects";
import { listLibrary } from "../architecture-studio/library";
import { TEMPLATES } from "../templates/templates";
import { listEntities } from "../catalog/catalog-store";
import { listAllScansSync, listInventorySync, runFindingRulesSync } from "../../lib/api/cloud-connect";
import { listRecent } from "../../lib/recent";

export type SearchKind =
  | "module" | "project" | "architecture" | "resource"
  | "library" | "settings" | "command"
  | "finding" | "template" | "catalog" | "recent";

export interface SearchItem {
  id: string;
  kind: SearchKind;
  title: string;
  subtitle?: string;
  /** In-app route to navigate to. */
  href?: string;
  /** Optional click-side-effect (e.g. set active project) — runs before navigate. */
  onSelect?: () => void;
  icon: ComponentType<{ className?: string }>;
  keywords?: string[];
}

/** Path-scope helper. Prefers an explicit project id; falls back to the
 *  last-visited active-project pointer so a stray cross-module Link
 *  still resolves somewhere useful instead of 404ing through legacy
 *  routes that aren't going to exist forever. */
function pp(sub: string, projectId?: string): string {
  const trimmed = sub.replace(/^\//, "");
  const pid = projectId ?? getActiveProjectId();
  return pid ? `/p/${pid}/${trimmed}` : `/${trimmed}`;
}

// ─── Providers ──────────────────────────────────────────────────────────────
function modulesProvider(): SearchItem[] {
  return MODULES.map((m) => ({
    id: `mod_${m.id}`,
    kind: "module",
    title: m.label,
    subtitle: m.blurb,
    // Modules live in project scope — palette routes to the active
    // project's instance of that module. Without an active project we
    // gracefully degrade to the legacy flat route (LegacyRedirect
    // catches it and bounces to the project list).
    href: pp(m.route),
    icon: m.icon,
    keywords: [m.group, m.stage, m.feelsLike],
  }));
}
function projectsProvider(): SearchItem[] {
  return listProjects().map((p) => ({
    id: `prj_${p.id}`,
    kind: "project",
    title: p.name,
    subtitle: `${p.cloud.toUpperCase()} project · ${p.environments.length} env${p.environments.length === 1 ? "" : "s"}${p.compliance && p.compliance !== "none" ? " · " + p.compliance : ""}`,
    icon: FolderGit2,
    href: `/p/${p.id}`,
    onSelect: () => setActiveProjectId(p.id),
    keywords: [p.cloud, p.owner ?? "", p.compliance ?? "", p.region ?? ""],
  }));
}
function architecturesProvider(): SearchItem[] {
  const out: SearchItem[] = [];
  for (const p of listProjects()) {
    for (const e of p.environments) {
      for (const a of e.architectures) {
        out.push({
          id: `arch_${a.id}`,
          kind: "architecture",
          title: a.name,
          subtitle: `${p.name} / ${e.name} · ${p.cloud.toUpperCase()}`,
          icon: Network,
          href: `/p/${p.id}/architecture`,
          onSelect: () => setActiveArch(p.id, e.id, a.id),
          keywords: [p.cloud, p.name, e.name, a.prompt ?? ""],
        });
      }
    }
  }
  return out;
}
function resourcesProvider(): SearchItem[] {
  const out: SearchItem[] = [];
  for (const p of listProjects()) {
    for (const e of p.environments) {
      for (const a of e.architectures) {
        if (!a.arch) continue;
        for (const v of a.arch.vnets) {
          for (const s of v.subnets) {
            for (const svc of s.services) {
              out.push({
                id: `svc_${a.id}_${v.name}_${s.name}_${svc.name}`,
                kind: "resource",
                title: svc.name,
                subtitle: `${p.name} / ${a.name} · ${v.name}/${s.name} · ${svc.kind}`,
                icon: Layers,
                href: `/p/${p.id}/architecture`,
                onSelect: () => setActiveArch(p.id, e.id, a.id),
                keywords: [p.cloud, svc.kind, v.name, s.purpose, svc.tfType ?? ""],
              });
            }
          }
        }
      }
    }
  }
  return out;
}
function libraryProvider(): SearchItem[] {
  return listLibrary().map((it) => ({
    id: `lib_${it.id}`,
    kind: "library",
    title: it.name,
    subtitle: it.description,
    icon: BookMarked,
    href: pp("architecture"),
    keywords: [it.cloud, it.builtin ? "blueprint" : "custom"],
  }));
}

// ── Catalog entities (Backstage-style components/systems/APIs) ──
function catalogProvider(): SearchItem[] {
  return listEntities().map((e) => {
    const projectId = e.annotations?.["mado/project-id"];
    return {
      id: `cat_${e.id}`,
      kind: "catalog",
      title: e.name,
      subtitle: `${e.kind}${e.owner ? ` · ${e.owner}` : ""}${e.domain ? ` · ${e.domain}` : ""}`,
      icon: Boxes,
      href: projectId ? `/p/${projectId}/catalog` : "/catalog",
      onSelect: projectId ? (() => setActiveProjectId(projectId)) : undefined,
      keywords: [
        e.kind.toLowerCase(),
        ...(e.tags ?? []),
        e.annotations?.["mado/service-kind"] ?? "",
        e.annotations?.["mado/cloud"] ?? "",
        ...(e.description ? [e.description] : []),
      ],
    };
  });
}

// ── Software Templates (B4 scaffolders) ─────────────────────────
function templatesProvider(): SearchItem[] {
  return TEMPLATES.map((t) => ({
    id: `tpl_${t.id}`,
    kind: "template",
    title: t.name,
    subtitle: `${t.category} · ${t.description.slice(0, 90)}${t.description.length > 90 ? "…" : ""}`,
    icon: FilePlus2,
    href: pp("templates"),
    keywords: t.tags,
  }));
}

// ── Assessment findings (offline-cached across every project's scans)
//
// The cloud-connect findings live behind an async getFindings() call.
// We re-run the same rule pass synchronously against the offline-cached
// inventory so the palette can list findings without flickering — the
// live view recomputes on click. For demos this is the only source of
// findings; with backend up it just means palette results may lag a
// scan-just-completed by one second.
//
// Per-project storage (2026-05-29): we fan out across every project so
// the palette stays cross-cutting even though each project's data lives
// behind its own storage namespace.
function findingsProvider(): SearchItem[] {
  const out: SearchItem[] = [];
  for (const project of listProjects()) {
    for (const scan of listAllScansSync(project.id)) {
      const inv = listInventorySync(project.id, scan.id);
      if (inv.length === 0) continue;
      const report = runFindingRulesSync(scan.id, inv);
      for (const f of report.findings) {
        out.push({
          id: `fnd_${project.id}_${f.id}`,
          kind: "finding",
          title: f.title,
          subtitle: `${project.name} · ${f.severity.toUpperCase()} · ${f.domain} · ${f.resource_id.split(":").pop() ?? f.resource_id}`,
          icon: AlertTriangle,
          // Route to the owning project's Findings tab so the user
          // lands where the finding actually lives.
          href: `/p/${project.id}/cloud-assessment?tab=findings`,
          keywords: [f.severity, f.domain, f.rule_id, f.remediation_hint, project.cloud],
        });
      }
    }
  }
  return out;
}

// ── Recent items (the user's footprint) ─────────────────────────
function recentProvider(): SearchItem[] {
  return listRecent(8).map((r) => ({
    id: `rec_${r.id}`,
    kind: "recent",
    title: r.label,
    subtitle: r.subtitle ?? `Recently visited · ${r.kind}`,
    icon: Clock,
    href: r.path,
    keywords: ["recent", r.kind],
  }));
}

const SETTINGS_SCOPES: { id: string; title: string; subtitle: string; href: string; icon: ComponentType<{ className?: string }> }[] = [
  { id: "set_account",       title: "Account",        subtitle: "Profile, recent architectures, teams", href: "/settings", icon: User },
  { id: "set_organization",  title: "Organization",   subtitle: "Org defaults and SSO",                  href: "/settings", icon: Building2 },
  { id: "set_billing",       title: "Billing",        subtitle: "Plan and usage",                         href: "/settings", icon: CreditCard },
  { id: "set_members",       title: "Members",        subtitle: "People with access",                     href: "/settings", icon: Users },
  { id: "set_teams",         title: "Teams",          subtitle: "Group members and projects",             href: "/settings", icon: UsersRound },
  { id: "set_roles",         title: "Roles",          subtitle: "RBAC and policy packs",                  href: "/admin",    icon: ShieldCheck },
  { id: "set_integrations",  title: "Integrations",   subtitle: "Git providers + AI backend",             href: "/settings", icon: Plug },
  { id: "set_support",       title: "Support",        subtitle: "Docs, status, contact",                  href: "/settings", icon: LifeBuoy },
];

function settingsProvider(): SearchItem[] {
  return SETTINGS_SCOPES.map((s) => ({
    id: s.id, kind: "settings",
    title: s.title, subtitle: s.subtitle, href: s.href, icon: s.icon,
    keywords: ["settings"],
  }));
}

const QUICK_COMMANDS: SearchItem[] = [
  { id: "cmd_new_project", kind: "command", title: "New project", subtitle: "Create a project from a prompt", href: "/", icon: Sparkles, keywords: ["create", "add"] },
  { id: "cmd_settings",    kind: "command", title: "Open Settings", subtitle: "Account and workspace settings", href: "/settings", icon: Settings, keywords: ["preferences"] },
];

/** Build the live, ordered index — recomputed each query (cheap; localStorage). */
export function buildIndex(): SearchItem[] {
  return [
    // "Recent" lives at the top so an empty query surfaces the user's
    // last few touches as the first thing they see.
    ...recentProvider(),
    ...QUICK_COMMANDS,
    ...modulesProvider(),
    ...projectsProvider(),
    ...architecturesProvider(),
    ...resourcesProvider(),
    ...catalogProvider(),
    ...templatesProvider(),
    ...findingsProvider(),
    ...libraryProvider(),
    ...settingsProvider(),
  ];
}

/** Case-insensitive substring match across title + subtitle + keywords.
 *  Score: 3 for title prefix, 2 for title contains, 1 for subtitle/keyword. */
export function searchIndex(query: string, items: SearchItem[]): SearchItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return items.slice(0, 40);
  const tokens = q.split(/\s+/);
  const scored: { item: SearchItem; score: number }[] = [];
  for (const item of items) {
    const title = item.title.toLowerCase();
    const sub = (item.subtitle ?? "").toLowerCase();
    const kw = (item.keywords ?? []).join(" ").toLowerCase();
    let score = 0;
    for (const t of tokens) {
      if (title.startsWith(t)) score += 3;
      else if (title.includes(t)) score += 2;
      else if (sub.includes(t) || kw.includes(t)) score += 1;
      else { score = -1; break; }
    }
    if (score > 0) scored.push({ item, score });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, 40).map((s) => s.item);
}

export const KIND_LABEL: Record<SearchKind, string> = {
  recent: "Recent",
  module: "Modules",
  project: "Projects",
  architecture: "Architectures",
  resource: "Resources",
  catalog: "Catalog",
  template: "Templates",
  finding: "Findings",
  library: "Library",
  settings: "Settings",
  command: "Commands",
};
