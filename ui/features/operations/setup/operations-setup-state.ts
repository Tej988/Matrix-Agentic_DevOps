// Per-project Operations wiring — ticket-source + on-call config
// captured by the setup screen and read by the IncidentAnalyzer +
// the future webhook intake (L5). Today it's localStorage-only; the
// backend gains a real ``project_integrations`` table when L5 lands.
import { useEffect, useState } from "react";

export interface OperationsConfig {
  /** ServiceNow webhook intake URL — empty when manual-only. */
  servicenowUrl: string;
  /** HMAC shared secret the webhook must sign with. Empty when off. */
  servicenowSecret: string;
  /** Engineer handle for the current on-call shift. Empty when
   *  shifts aren't wired yet. */
  onCallHandle: string;
  /** ISO timestamp this config was last updated. */
  updatedAt: string;
}

const KEY = "mado.operations.config.v1";

type Map = Record<string, OperationsConfig>;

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
    console.error("Failed to persist operations config:", err);
    return;
  }
  emit();
}

export function getOperationsConfig(projectId: string): OperationsConfig | null {
  return readMap()[projectId] ?? null;
}

export function setOperationsConfig(
  projectId: string,
  patch: Partial<Omit<OperationsConfig, "updatedAt">>,
): OperationsConfig {
  const map = readMap();
  const existing = map[projectId] ?? {
    servicenowUrl: "", servicenowSecret: "", onCallHandle: "",
    updatedAt: new Date().toISOString(),
  };
  const next: OperationsConfig = {
    ...existing,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  map[projectId] = next;
  writeMap(map);
  return next;
}

export function useOperationsConfig(projectId: string | null | undefined): OperationsConfig | null {
  const [v, setV] = useState<OperationsConfig | null>(() =>
    projectId ? getOperationsConfig(projectId) : null,
  );
  useEffect(() => {
    setV(projectId ? getOperationsConfig(projectId) : null);
    const l = () => setV(projectId ? getOperationsConfig(projectId) : null);
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, [projectId]);
  return v;
}
