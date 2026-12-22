// Per-module setup completion tracking.
//
// Setup screens auto-show on first visit to a module whose prereqs
// aren't met. Once the user picks one of the setup paths OR clicks
// "Skip setup" we set a flag so subsequent visits drop them straight
// into the module. Reset is exposed for the in-product "Restart
// setup" affordance.
//
// Scoping is per (moduleId, projectId) so:
//   • the user re-onboards each new project's Architecture Studio
//   • cross-project state doesn't bleed
//   • Cloud Assessment uses ``projectId='_workspace'`` since it's
//     workspace-scope, not project-scope
import { useEffect, useState } from "react";

const KEY = "mado.module-setup.state.v1";

type Status = "fresh" | "skipped" | "completed";

type Map = Record<string, Status>;

type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

function readMap(): Map {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Map) : {};
  } catch {
    return {};
  }
}

function writeMap(map: Map): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(map));
  } catch (err) {
    console.error("Failed to persist module-setup state:", err);
    return;
  }
  emit();
}

function k(moduleId: string, projectId: string): string {
  return `${moduleId}::${projectId || "_workspace"}`;
}

export function getModuleSetupStatus(moduleId: string, projectId: string | null | undefined): Status {
  return readMap()[k(moduleId, projectId || "")] ?? "fresh";
}

export function markModuleSetup(
  moduleId: string,
  projectId: string | null | undefined,
  status: Status,
): void {
  const next = { ...readMap(), [k(moduleId, projectId || "")]: status };
  writeMap(next);
}

export function clearModuleSetup(
  moduleId: string,
  projectId: string | null | undefined,
): void {
  const map = readMap();
  delete map[k(moduleId, projectId || "")];
  writeMap(map);
}

export function useModuleSetupStatus(
  moduleId: string,
  projectId: string | null | undefined,
): Status {
  const [v, setV] = useState<Status>(() => getModuleSetupStatus(moduleId, projectId));
  useEffect(() => {
    setV(getModuleSetupStatus(moduleId, projectId));
    const l = () => setV(getModuleSetupStatus(moduleId, projectId));
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, [moduleId, projectId]);
  return v;
}
