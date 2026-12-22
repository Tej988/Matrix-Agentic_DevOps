// Studio → Composer hand-off store. When the user clicks Publish in the
// Architecture Studio, the generated IaC bundle + a reference back to the
// source architecture are staged here, and the user is navigated to
// /infrastructure where the Composer reads this store and renders the
// scripts. Listener-pattern + localStorage so the staged bundle survives a
// reload and round-trips through the router cleanly.
//
// Mirrors features/notifications/notifications-store.ts.
import { useEffect, useState } from "react";
import type { IacFile } from "../../features/architecture-studio/iac-gen";
import type { Cloud, IacFormat } from "../projects";

export interface StagedArchRef {
  projectId: string;
  environmentId: string;
  architectureId: string;
  projectName: string;
  architectureName: string;
  cloud: Cloud;
}

export interface StagedIacBundle {
  files: IacFile[];
  format: IacFormat;
  archRef: StagedArchRef;
  stagedAt: string;       // ISO
}

const LKEY = "mado.composer.staged.v1";

type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

function read(): StagedIacBundle | null {
  try {
    const raw = localStorage.getItem(LKEY);
    if (!raw) return null;
    return JSON.parse(raw) as StagedIacBundle;
  } catch {
    return null;
  }
}
function write(v: StagedIacBundle | null) {
  try {
    if (v) localStorage.setItem(LKEY, JSON.stringify(v));
    else localStorage.removeItem(LKEY);
  } catch (err) { console.error("Failed to persist staged IaC bundle:", err); return; }
  emit();
}

export function setStagedIacBundle(bundle: Omit<StagedIacBundle, "stagedAt">): void {
  write({ ...bundle, stagedAt: new Date().toISOString() });
}
export function clearStagedIacBundle(): void { write(null); }
/** Read-only access for cascade cleanup paths in other stores (e.g.
 *  removeProject in lib/projects.ts) — returns null when nothing is
 *  staged or the key is missing. */
export function readStagedIacBundle(): StagedIacBundle | null { return read(); }

export function useStagedIacBundle(): StagedIacBundle | null {
  const [v, setV] = useState<StagedIacBundle | null>(read);
  useEffect(() => {
    const l = () => setV(read());
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  return v;
}
