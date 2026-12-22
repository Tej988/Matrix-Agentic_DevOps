// Recently-visited items store. Listener-pattern + localStorage, same
// shape as projects.ts / notifications-store. Feeds the ⌘K palette's
// "Recent" group with the last N items the user touched, so re-finding
// a finding or a catalog entity is one keystroke + one click.
//
// Intentionally cross-cutting: any entry-point that wants "I was here
// before" can call `markRecent({...})`. The store dedupes by id +
// caps the list at MAX_ITEMS — so high-velocity events (e.g. clicking
// 20 catalog entries in a row) don't push out the project tile the
// user opened five minutes ago.
import { useEffect, useState } from "react";

export type RecentKind =
  | "project" | "architecture" | "catalog-entity" | "finding" | "template" | "module";

export interface RecentItem {
  /** Stable id — same item touched twice replaces the prior entry. */
  id: string;
  kind: RecentKind;
  /** Human label shown in the palette ("payments-platform"). */
  label: string;
  /** Short context line ("Azure project · PCI-DSS", "payments-platform · Findings"). */
  subtitle?: string;
  /** In-app path to navigate to on select. */
  path: string;
  /** ISO timestamp of the most recent touch. */
  ts: string;
}

const LKEY = "matrix.recent.v1";
const MAX_ITEMS = 12;

type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

function read(): RecentItem[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(LKEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as RecentItem[]) : [];
  } catch { return []; }
}

function write(items: RecentItem[]): void {
  try { localStorage.setItem(LKEY, JSON.stringify(items.slice(0, MAX_ITEMS))); }
  catch (err) { console.error("Failed to persist recent items:", err); return; }
  emit();
}

/** Push or refresh an item at the head of the list. Same-id items are
 *  deduped so the recent list shows each surface at most once. */
export function markRecent(input: Omit<RecentItem, "ts">): void {
  const next: RecentItem = { ...input, ts: new Date().toISOString() };
  const cur = read().filter((x) => x.id !== input.id);
  write([next, ...cur]);
}

export function listRecent(limit = MAX_ITEMS): RecentItem[] {
  return read().slice(0, limit);
}

export function clearRecent(): void { write([]); }

/** React hook — re-renders when the recent list changes anywhere. */
export function useRecent(limit = MAX_ITEMS): RecentItem[] {
  const [v, setV] = useState<RecentItem[]>(() => listRecent(limit));
  useEffect(() => {
    const l = () => setV(listRecent(limit));
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, [limit]);
  return v;
}
