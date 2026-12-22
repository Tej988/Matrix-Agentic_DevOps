// Org + workspace store — server-backed.
//
// Phase 1 · Postgres-orgs (c). Replaces the localStorage-as-source-of-
// truth model with calls to ``/api/orgs/*``. The consumer-facing
// interface is unchanged — components keep calling ``useOrgs()``,
// ``useActive()``, ``createOrg()``, ``setActive()`` as before. What
// changes underneath:
//
//   • ``orgs`` are loaded from the server. A localStorage shadow is
//     kept so a returning user sees their orgs immediately on first
//     paint without waiting for the network round-trip.
//
//   • ``active`` selection (which org + workspace the user is in)
//     remains a pure client-side preference — there's no server
//     equivalent and we don't want the back-end deciding focus.
//
//   • ``ensureSeedForCurrentUser()`` GOES AWAY. A new user lands at
//     the empty state in OrgSelector → routes to /welcome →
//     onboarding wizard creates their first org via the API. The
//     "you logged in, here's a seed org" magic is replaced with a
//     deliberate setup flow.
//
//   • ``createOrg()`` POSTs to the API. The optional first-workspace
//     name is shipped in the same request so org + workspace lands
//     atomically. Cache + listeners refresh on success.
//
// Errors: API errors surface to the caller, who decides whether to
// toast / retry / fall back. The store's internal refresh swallows
// errors quietly so a 401 right after sign-out doesn't crash a render.
import { useEffect, useState } from "react";

import { api, ApiError } from "../../lib/api/client";
import { getSession } from "../auth/auth-store";

export type OrgRole = "owner" | "admin" | "member";

export interface Workspace {
  id: string;
  name: string;
  /** Optional short subtitle the picker renders under the workspace name. */
  description?: string;
  /** Project count snapshot — comes from the projects-Postgres migration
   *  once that lands. Today the backend doesn't return it; we synthesise
   *  zero so the existing UI doesn't crash. */
  projectCount: number;
  /** ISO timestamp. Renders as "4h ago" / "2d ago" on the picker. */
  lastActivityAt: string;
}

export interface Org {
  id: string;
  name: string;
  slug: string;
  initials?: string;
  role: OrgRole;
  plan: "free" | "team" | "enterprise";
  workspaces: Workspace[];
  updatedAt: string;
}

// ── Storage shape ────────────────────────────────────────────────


/** localStorage cache — last-known orgs from the server. Cleared on
 *  sign-out. Refreshed on every useOrgs() mount.
 *
 *  The cache records the session email at write-time. On read, if the
 *  current session is for a DIFFERENT user (signed out + signed back
 *  in as someone else on the same browser) the cache is treated as
 *  empty — prevents a brief data leak between the new sign-in and
 *  the first background refresh. */
interface PersistedCache {
  orgs: Record<string, Org>;
  /** ISO timestamp of the last successful refresh. Drives the
   *  "use cache or block on network?" decision on mount. */
  fetchedAt: string | null;
  /** Lowercase email of the session that produced this cache.
   *  Mismatch → caller treats cache as empty. */
  ownerEmail: string | null;
}

const CACHE_KEY = "mado.orgs.cache.v2";
const ACTIVE_KEY = "mado.orgs.active.v2";


/** Lower-cased current session email, or null when signed out. The
 *  cache reader uses this to detect user-switched-on-same-browser. */
function currentEmail(): string | null {
  return getSession()?.email?.toLowerCase() ?? null;
}


interface PersistedActive {
  orgId: string | null;
  workspaceId: string | null;
}


type Listener = () => void;
const listeners = new Set<Listener>();
const emit = (): void => listeners.forEach((l) => l());


function _emptyCache(): PersistedCache {
  return { orgs: {}, fetchedAt: null, ownerEmail: null };
}


function readCache(): PersistedCache {
  if (typeof localStorage === "undefined") return _emptyCache();
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return _emptyCache();
    const parsed = JSON.parse(raw) as Partial<PersistedCache>;
    const cache: PersistedCache = {
      orgs: parsed.orgs ?? {},
      fetchedAt: parsed.fetchedAt ?? null,
      ownerEmail: parsed.ownerEmail ?? null,
    };
    // Session-mismatch guard: a cache written by a different user
    // on this browser is treated as empty. The next refresh() call
    // will repopulate for the current user (or leave it empty if
    // signed out).
    const me = currentEmail();
    if (me && cache.ownerEmail && cache.ownerEmail !== me) {
      return _emptyCache();
    }
    return cache;
  } catch {
    return _emptyCache();
  }
}


function writeCache(v: PersistedCache): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(v));
  } catch (err) {
    console.error("Failed to persist orgs cache:", err);
    return;
  }
  emit();
}


function readActive(): PersistedActive {
  if (typeof localStorage === "undefined") return { orgId: null, workspaceId: null };
  try {
    const raw = localStorage.getItem(ACTIVE_KEY);
    if (!raw) return { orgId: null, workspaceId: null };
    const parsed = JSON.parse(raw) as Partial<PersistedActive>;
    return {
      orgId: parsed.orgId ?? null,
      workspaceId: parsed.workspaceId ?? null,
    };
  } catch {
    return { orgId: null, workspaceId: null };
  }
}


function writeActive(v: PersistedActive): void {
  try {
    localStorage.setItem(ACTIVE_KEY, JSON.stringify(v));
  } catch (err) {
    console.error("Failed to persist active org:", err);
    return;
  }
  emit();
}


// ── Wire-format projection ───────────────────────────────────────


interface ApiWorkspace {
  id: string;
  org_id: string;
  name: string;
  description: string | null;
  created_at: string;
  updated_at: string;
}


interface ApiOrg {
  id: string;
  name: string;
  slug: string;
  plan: "free" | "team" | "enterprise";
  initials: string | null;
  role: OrgRole;
  workspaces: ApiWorkspace[];
  created_at: string;
  updated_at: string;
}


function apiToOrg(o: ApiOrg): Org {
  return {
    id: o.id,
    name: o.name,
    slug: o.slug,
    plan: o.plan,
    initials: o.initials ?? undefined,
    role: o.role,
    workspaces: o.workspaces.map((w) => ({
      id: w.id,
      name: w.name,
      description: w.description ?? undefined,
      // Project count + last-activity come from the upcoming
      // projects-Postgres migration. For now synthesise so the
      // picker doesn't crash on missing fields.
      projectCount: 0,
      lastActivityAt: w.updated_at,
    })),
    updatedAt: o.updated_at,
  };
}


// ── Public API ───────────────────────────────────────────────────


/** Return the cached orgs synchronously. Refresh happens behind the
 *  scenes via ``refresh()`` — listeners fire when fresh data lands. */
export function listOrgs(): Org[] {
  const { orgs } = readCache();
  return Object.values(orgs).sort((a, b) => a.name.localeCompare(b.name));
}


export function getOrg(id: string): Org | undefined {
  return readCache().orgs[id];
}


export function getActive(): { org: Org | null; workspace: Workspace | null } {
  const cache = readCache();
  const active = readActive();
  const org = active.orgId ? cache.orgs[active.orgId] ?? null : null;
  const workspace =
    org && active.workspaceId
      ? org.workspaces.find((w) => w.id === active.workspaceId) ?? null
      : null;
  return { org, workspace };
}


export function setActive(orgId: string, workspaceId: string): void {
  const cache = readCache();
  const org = cache.orgs[orgId];
  if (!org) return;
  if (!org.workspaces.some((w) => w.id === workspaceId)) return;
  writeActive({ orgId, workspaceId });
}


export function clearActive(): void {
  writeActive({ orgId: null, workspaceId: null });
}


/** Refresh the orgs cache from the server. Quiet on errors — the
 *  caller is rendering, not waiting on the result. Returns true on
 *  success so explicit fetchers can branch on it. */
export async function refresh(): Promise<boolean> {
  const me = currentEmail();
  if (!me) {
    // No session = no API access. Clear cache so a stale signed-in
    // experience doesn't leak across sign-outs.
    writeCache(_emptyCache());
    return false;
  }
  try {
    const data = await api.get<ApiOrg[]>("/api/orgs");
    const orgs: Record<string, Org> = {};
    for (const o of data) orgs[o.id] = apiToOrg(o);
    writeCache({ orgs, fetchedAt: new Date().toISOString(), ownerEmail: me });

    // If the active selection points at an org we no longer belong to,
    // clear it. (Could happen after being removed from an org.)
    const active = readActive();
    if (active.orgId && !orgs[active.orgId]) {
      writeActive({ orgId: null, workspaceId: null });
    }
    return true;
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      // Identity went bad — nuke cache so the next refresh starts clean.
      writeCache(_emptyCache());
    } else {
      console.warn("[orgs] refresh failed:", err);
    }
    return false;
  }
}


export interface CreateOrgInput {
  name: string;
  workspaceName?: string;
  plan?: "free" | "team" | "enterprise";
  initials?: string;
}


/** Create an org server-side. Throws on failure so the wizard can
 *  show a toast / surface the validation error. The created org is
 *  refreshed into the cache before the promise resolves. */
export async function createOrg(input: CreateOrgInput): Promise<Org> {
  const created = await api.post<ApiOrg>("/api/orgs", {
    name: input.name,
    plan: input.plan ?? "enterprise",
    initials: input.initials,
    first_workspace_name: input.workspaceName,
  });
  const org = apiToOrg(created);
  // Splice the new org into the cache + emit. Avoids a second round-trip.
  const cache = readCache();
  writeCache({
    orgs: { ...cache.orgs, [org.id]: org },
    fetchedAt: new Date().toISOString(),
    ownerEmail: currentEmail() ?? cache.ownerEmail,
  });
  return org;
}


/** Stamp activity on a workspace. Currently a no-op against the
 *  server (the workspace touch endpoint lands with projects-Postgres);
 *  this helper exists so callers don't break + so the FE can drop
 *  in real wiring later without changing call sites. */
export function touchWorkspace(_orgId: string, _workspaceId: string): void {
  // Intentionally empty — server-side workspace activity tracking
  // lands with the projects migration. Kept as a stable API surface
  // so existing call sites compile.
}


// ── React hooks ──────────────────────────────────────────────────


export function useOrgs(): Org[] {
  const [v, setV] = useState<Org[]>(listOrgs);
  useEffect(() => {
    const l = (): void => setV(listOrgs());
    listeners.add(l);
    // Kick off a background refresh on every mount so a stale tab
    // catches up before the user interacts with it. The result lands
    // via the listener, no further state work needed.
    void refresh();
    return () => { listeners.delete(l); };
  }, []);
  return v;
}


export function useActive(): { org: Org | null; workspace: Workspace | null } {
  const [v, setV] = useState(getActive);
  useEffect(() => {
    const l = (): void => setV(getActive());
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  return v;
}


// ── Display helpers (unchanged from the localStorage version) ────


export function orgInitials(org: Org): string {
  if (org.initials) return org.initials.slice(0, 2).toUpperCase();
  const parts = org.name.trim().split(/\s+/);
  const first = parts[0]?.[0] ?? "";
  const last = parts.length > 1 ? parts[parts.length - 1][0] : (parts[0]?.[1] ?? "");
  return (first + last).toUpperCase() || "M";
}


/** "2026-05-30T..." → "4h ago" / "yesterday" / "3 May" */
export function formatRelative(iso: string): string {
  try {
    const t = new Date(iso).getTime();
    const now = Date.now();
    const diffMs = now - t;
    const min = Math.floor(diffMs / 60_000);
    if (min < 1) return "just now";
    if (min < 60) return `${min}m ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h ago`;
    const day = Math.floor(hr / 24);
    if (day === 1) return "yesterday";
    if (day < 7) return `${day}d ago`;
    return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  } catch {
    return "—";
  }
}
