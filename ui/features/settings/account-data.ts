// Account / settings data derived from the live project store. There's no auth
// layer yet (see the enterprise roadmap P0), so the current identity + org are
// a single known principal; everything else (stats, recent architectures, teams)
// is computed from the projects the user has actually created.
import type { Project } from "../../lib/projects";

export interface CurrentUser {
  name: string;
  email: string;
  role: string;        // OWNER | ADMIN | MEMBER
  twoFactor: boolean;
  memberSince: string; // ISO
}

export interface CurrentOrg {
  name: string;
  scope: string;       // e.g. "Internal"
  plan: string;        // e.g. "Enterprise"
}

// First user of the workspace. When SSO/Entra lands (roadmap P0) this comes from
// the identity provider instead of a constant.
export const CURRENT_USER: CurrentUser = {
  name: "Alex Rivera",
  email: "alex.rivera@northwindtech.com",
  role: "OWNER",
  twoFactor: false,
  memberSince: "2026-05-27",
};

export const CURRENT_ORG: CurrentOrg = {
  name: "Northwind",
  scope: "Internal",
  plan: "Enterprise",
};

export const CURRENT_TEAM = "Platform Team";

/** Initials for the avatar fallback. */
export function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase() ?? "").join("");
}

export interface AccountStats { teams: number; projects: number; architectures: number }
export function accountStats(projects: Project[]): AccountStats {
  const architectures = projects.reduce(
    (sum, p) => sum + p.environments.reduce((s, e) => s + e.architectures.length, 0),
    0,
  );
  return { teams: 1, projects: projects.length, architectures };
}

export interface RecentArch {
  projectId: string;
  environmentId: string;
  architectureId: string;
  name: string;
  description: string;
  projectName: string;
  environmentName: string;
  cloud: Project["cloud"];
  updatedAt: string;
}

/** Flatten projects → environments → architectures, newest first. */
export function recentArchitectures(projects: Project[], limit = 6): RecentArch[] {
  const all: RecentArch[] = [];
  for (const p of projects) {
    for (const e of p.environments) {
      for (const a of e.architectures) {
        all.push({
          projectId: p.id, environmentId: e.id, architectureId: a.id,
          name: a.name,
          description: a.prompt?.trim() || p.plan?.objective?.trim() || "No description available.",
          projectName: p.name, environmentName: e.name, cloud: p.cloud,
          updatedAt: a.updatedAt,
        });
      }
    }
  }
  return all.sort((x, y) => y.updatedAt.localeCompare(x.updatedAt)).slice(0, limit);
}

/** Compact relative time ("5 minutes ago", "3 hours ago", "2 days ago"). */
export function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "—";
  const diff = Date.now() - then;
  const min = Math.round(diff / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} minute${min > 1 ? "s" : ""} ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr} hour${hr > 1 ? "s" : ""} ago`;
  const day = Math.round(hr / 24);
  if (day < 30) return `${day} day${day > 1 ? "s" : ""} ago`;
  const mo = Math.round(day / 30);
  return `${mo} month${mo > 1 ? "s" : ""} ago`;
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}
