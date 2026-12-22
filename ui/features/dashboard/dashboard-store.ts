// Per-project dashboard layout — which widgets are shown and in what
// order, scoped to a single projectId. Mirrors the listener-pattern in
// features/notifications/notifications-store.ts: localStorage-backed,
// React hook for subscribers, no third-party state lib.
//
// Storage key is `mado.dashboard.<projectId>.v2`. v1 was a single
// org-wide config (`mado.dashboard.v1`); v2 partitions per-project so
// each project workspace can carry its own widget mix. v1 storage is
// left in place untouched — the migration is implicit: the next time
// a user lands on a project's Dashboard they get the default layout,
// and v1 effectively becomes orphaned legacy.
//
// Extend by adding a widget id to ALL_WIDGETS (and a matching renderer
// in Dashboard.tsx) — no other code changes.
import { useEffect, useState } from "react";

export type WidgetId =
  | "kpi" | "patterns" | "validation" | "cost" | "recent" | "tips";

export const ALL_WIDGETS: { id: WidgetId; label: string; desc: string }[] = [
  { id: "kpi",        label: "Project KPI",         desc: "Environments, architectures, services in this project." },
  { id: "patterns",   label: "Detected patterns",   desc: "Hub-spoke, zero-trust, medallion across this project's architectures." },
  { id: "validation", label: "Validation summary",  desc: "High/medium/low findings across this project." },
  { id: "cost",       label: "Cost summary",        desc: "Estimated monthly spend for this project." },
  { id: "recent",     label: "Recent architectures", desc: "Most recently updated architectures in this project." },
  { id: "tips",       label: "AI tips",             desc: "Top Copilot suggestions for this project." },
];

const DEFAULT_ORDER: WidgetId[] = ["kpi", "patterns", "validation", "cost", "recent", "tips"];
const KEY_PREFIX = "mado.dashboard";
const KEY_VERSION = "v2";

/** Resolve the localStorage key for a specific project. */
function keyFor(projectId: string): string {
  return `${KEY_PREFIX}.${projectId}.${KEY_VERSION}`;
}

export interface DashboardConfig {
  order: WidgetId[];
  hidden: WidgetId[];
}

type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

function read(projectId: string): DashboardConfig {
  if (typeof localStorage === "undefined") return { order: DEFAULT_ORDER, hidden: [] };
  try {
    const raw = localStorage.getItem(keyFor(projectId));
    if (!raw) return { order: DEFAULT_ORDER, hidden: [] };
    const parsed = JSON.parse(raw);
    const order = Array.isArray(parsed.order)
      ? (parsed.order.filter((id: string) => DEFAULT_ORDER.includes(id as WidgetId)) as WidgetId[])
      : DEFAULT_ORDER;
    // Ensure newly-added widget ids appear at the end so users don't lose them on upgrade.
    for (const id of DEFAULT_ORDER) if (!order.includes(id)) order.push(id);
    const hidden = Array.isArray(parsed.hidden) ? (parsed.hidden as WidgetId[]) : [];
    return { order, hidden };
  } catch {
    return { order: DEFAULT_ORDER, hidden: [] };
  }
}
function write(projectId: string, cfg: DashboardConfig): void {
  try { localStorage.setItem(keyFor(projectId), JSON.stringify(cfg)); }
  catch (err) { console.error("Failed to persist dashboard config:", err); return; }
  emit();
}

export function hideWidget(projectId: string, id: WidgetId): void {
  const cfg = read(projectId);
  if (cfg.hidden.includes(id)) return;
  write(projectId, { ...cfg, hidden: [...cfg.hidden, id] });
}
export function showWidget(projectId: string, id: WidgetId): void {
  const cfg = read(projectId);
  write(projectId, { ...cfg, hidden: cfg.hidden.filter((x) => x !== id) });
}
/** Reorder widget by moving `id` to a new index in the visible list.
 *  Caller computes the new index from a drag-drop; we just persist it. */
export function moveWidget(projectId: string, id: WidgetId, newIndex: number): void {
  const cfg = read(projectId);
  const order = cfg.order.filter((x) => x !== id);
  const clamped = Math.max(0, Math.min(order.length, newIndex));
  order.splice(clamped, 0, id);
  write(projectId, { ...cfg, order });
}
export function resetDashboard(projectId: string): void {
  write(projectId, { order: DEFAULT_ORDER, hidden: [] });
}

export function useDashboard(projectId: string): DashboardConfig {
  const [v, setV] = useState<DashboardConfig>(() => read(projectId));
  useEffect(() => {
    setV(read(projectId));
    const l = () => setV(read(projectId));
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, [projectId]);
  return v;
}
