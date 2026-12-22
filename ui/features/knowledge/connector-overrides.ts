// Local overlay on top of the backend's connector list.
//
// The backend (Phase 1a) returns a static catalog of disconnected
// connectors. Real OAuth + indexing lands in Phase 2; until then this
// store lets the user mock-connect a source so the rest of the
// Knowledge experience (sources tab, Phase 3 graph view) can show a
// "connected" state with believable doc counts.
//
// Listener-pattern + localStorage. Org-scoped (Knowledge sources are
// tenant-wide capabilities). The Sources view merges this overlay
// with the backend's listConnectors() result.
import { useEffect, useState } from "react";
import type { ConnectorInfo, SourceKind, ConnectorStatus } from "./knowledge-types";

export interface ConnectorOverride {
  kind: SourceKind;
  label?: string;          // user-set friendly label
  endpoint: string;        // e.g. "https://github.com/yourcorp"
  account?: string;        // service-account / token name
  status: ConnectorStatus; // typically "connected" or "indexing"
  /** Synthesised doc count — small mock so the row reads alive. */
  docCount: number;
  /** ISO; bumped on connect + on the "Re-index" affordance. */
  lastIndexedAt: string;
  /** Free-form detail line shown under the connector row. */
  detail: string;
}

const LKEY = "matrix.knowledge.connectorOverrides.v1";

type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

function read(): Record<SourceKind, ConnectorOverride | undefined> {
  if (typeof localStorage === "undefined") return {} as Record<SourceKind, ConnectorOverride | undefined>;
  try {
    const raw = localStorage.getItem(LKEY);
    if (!raw) return {} as Record<SourceKind, ConnectorOverride | undefined>;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed as Record<SourceKind, ConnectorOverride | undefined> : {} as Record<SourceKind, ConnectorOverride | undefined>;
  } catch { return {} as Record<SourceKind, ConnectorOverride | undefined>; }
}
function write(v: Record<SourceKind, ConnectorOverride | undefined>): void {
  try { localStorage.setItem(LKEY, JSON.stringify(v)); }
  catch (err) { console.error("Failed to persist connector overrides:", err); return; }
  emit();
}

export interface ConnectInput {
  kind: SourceKind;
  label?: string;
  endpoint: string;
  account?: string;
}

export function connectSource(input: ConnectInput): ConnectorOverride {
  const cur = read();
  const now = new Date().toISOString();
  // Synthesise a believable doc count — small enough to feel like the
  // first crawl, large enough to read as real.
  const docCount = 80 + Math.floor(Math.random() * 240);
  const o: ConnectorOverride = {
    kind: input.kind,
    label: input.label?.trim() || undefined,
    endpoint: input.endpoint.trim(),
    account: input.account?.trim() || undefined,
    status: "connected",
    docCount,
    lastIndexedAt: now,
    detail: `Indexed ${docCount} documents from ${input.endpoint.trim()}.`,
  };
  cur[input.kind] = o;
  write(cur);
  return o;
}

export function disconnectSource(kind: SourceKind): void {
  const cur = read();
  delete cur[kind];
  write(cur);
}

/** Bumps lastIndexedAt + tweaks doc count so the row reads as
 *  freshly re-indexed. Stays connected. */
export function reindexSource(kind: SourceKind): ConnectorOverride | undefined {
  const cur = read();
  const o = cur[kind];
  if (!o) return undefined;
  const delta = Math.floor(Math.random() * 30) - 5; // -5..+24
  const docCount = Math.max(10, o.docCount + delta);
  const next: ConnectorOverride = {
    ...o,
    status: "connected",
    docCount,
    lastIndexedAt: new Date().toISOString(),
    detail: `Re-indexed · ${docCount} documents from ${o.endpoint}.`,
  };
  cur[kind] = next;
  write(cur);
  return next;
}

export function getOverride(kind: SourceKind): ConnectorOverride | undefined {
  return read()[kind];
}

export function useConnectorOverrides(): Record<SourceKind, ConnectorOverride | undefined> {
  const [v, setV] = useState(read);
  useEffect(() => {
    const l = () => setV(read());
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  return v;
}

/** Merge the backend's connector list with the local overrides. The
 *  override wins on every field the user controls. */
export function mergeWithOverrides(
  backendConnectors: ConnectorInfo[],
  overrides: Record<SourceKind, ConnectorOverride | undefined>,
): ConnectorInfo[] {
  return backendConnectors.map((c) => {
    const o = overrides[c.kind];
    if (!o) return c;
    return {
      ...c,
      label: o.label ?? c.label,
      status: o.status,
      doc_count: o.docCount,
      last_indexed_at: o.lastIndexedAt,
      detail: o.detail,
    };
  });
}
