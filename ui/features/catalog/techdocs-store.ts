// TechDocs store — component-attached markdown docs. Backstage's
// TechDocs is "docs lives next to the component" — here we honour the
// same shape without the build pipeline: a doc is just markdown
// content pinned to an entity ref (e.g. `component:checkout-api`).
//
// Sources:
//   sre-runbook — written by Operations → Save to TechDocs.
//   manual      — written by the user from the entity drawer.
//
// Stored in localStorage; listener-pattern mirrors notifications-store.
import { useEffect, useState } from "react";

export type TechDocSource = "sre-runbook" | "manual";

export interface TechDoc {
  id: string;                 // stable: `${entityRef}::${slug}`
  entityRef: string;          // e.g. "component:checkout-api"
  slug: string;               // url-safe identifier (e.g. "runbook-503-spikes")
  title: string;
  content: string;            // markdown
  source: TechDocSource;
  /** ISO timestamps. */
  createdAt: string;
  updatedAt: string;
}

const LKEY = "mado.techdocs.v1";

type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

function read(): TechDoc[] {
  try {
    const raw = localStorage.getItem(LKEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as TechDoc[]) : [];
  } catch { return []; }
}
function write(v: TechDoc[]) {
  try { localStorage.setItem(LKEY, JSON.stringify(v)); }
  catch (err) { console.error("Failed to persist techdocs:", err); return; }
  emit();
}

export function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "doc";
}

/** Add or replace a doc. Returns the persisted record. */
export function upsertDoc(input: Omit<TechDoc, "id" | "createdAt" | "updatedAt"> & { id?: string }): TechDoc {
  const now = new Date().toISOString();
  const id = input.id ?? `${input.entityRef}::${input.slug}`;
  const cur = read();
  const existing = cur.find((d) => d.id === id);
  const persisted: TechDoc = {
    ...input,
    id,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  write([persisted, ...cur.filter((d) => d.id !== id)]);
  return persisted;
}
export function removeDoc(id: string): void {
  write(read().filter((d) => d.id !== id));
}
export function listDocs(entityRef?: string): TechDoc[] {
  const all = read();
  return entityRef ? all.filter((d) => d.entityRef === entityRef) : all;
}

export function useTechDocs(entityRef?: string): TechDoc[] {
  const [v, setV] = useState<TechDoc[]>(() => listDocs(entityRef));
  useEffect(() => {
    const l = () => setV(listDocs(entityRef));
    l();
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, [entityRef]);
  return v;
}
