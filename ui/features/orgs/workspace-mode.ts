// Per-workspace mode storage.
//
// The backend column lands in alembic 0007 (workspaces.mode), but the
// FE wires the persistence layer locally for now: the picker writes
// here on choose, the sidebar + Command Center + Matrix AI persona
// selector read here on render. A follow-up commit replaces this with
// a real PATCH /api/orgs/{org_id}/workspaces/{ws_id} call.
//
// Same listener pattern as projects.ts so any store subscriber re-
// renders the moment the mode flips.
import { useEffect, useState } from "react";

// Two journeys only. ``hybrid`` was removed per founder direction —
// users pick Build or Operate at /welcome/mode and switch via the
// profile menu. Legacy workspaces (cached with mode='hybrid') are
// migrated to Build at read time below.
export type WorkspaceMode = "build" | "operate";

const KEY = "mado.workspace.modes.v1";

type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

function readMap(): Record<string, WorkspaceMode> {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Record<string, WorkspaceMode>) : {};
  } catch {
    return {};
  }
}

function writeMap(map: Record<string, WorkspaceMode>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(map));
  } catch (err) {
    console.error("Failed to persist workspace modes:", err);
    return;
  }
  emit();
}

export function getWorkspaceMode(workspaceId: string | null | undefined): WorkspaceMode {
  if (!workspaceId) return "build";
  const stored = readMap()[workspaceId];
  // Legacy ``hybrid`` cache values + missing entries default to
  // ``build``. The login flow redirects unpicked workspaces to
  // ``/welcome/mode`` before this fallback is observable.
  if (!stored || (stored as string) === "hybrid") return "build";
  return stored;
}

export function setWorkspaceMode(workspaceId: string, mode: WorkspaceMode): void {
  const next = { ...readMap(), [workspaceId]: mode };
  writeMap(next);
}

export function clearWorkspaceMode(workspaceId: string): void {
  const map = readMap();
  if (!(workspaceId in map)) return;
  delete map[workspaceId];
  writeMap(map);
}

/** Returns true iff this workspace has had its mode set explicitly.
 *  Drives whether the picker auto-shows on first visit. */
export function hasWorkspaceModeBeenPicked(workspaceId: string | null | undefined): boolean {
  if (!workspaceId) return false;
  return workspaceId in readMap();
}

export function useWorkspaceMode(workspaceId: string | null | undefined): WorkspaceMode {
  const [v, setV] = useState<WorkspaceMode>(() => getWorkspaceMode(workspaceId));
  useEffect(() => {
    setV(getWorkspaceMode(workspaceId));
    const l = () => setV(getWorkspaceMode(workspaceId));
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, [workspaceId]);
  return v;
}
