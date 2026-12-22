// Per-architecture IaC edits store. The Composer generates fresh
// Terraform/ARM/CFN every render from the architecture — but once a user
// touches the editor, those edits MUST survive a re-render or a tab
// change. This store keeps the edit overlay keyed by
// `${archId}::${filePath}` so:
//
//   • Multiple architectures coexist without leaking edits across them.
//   • Switching files inside the editor preserves prior edits.
//   • Edits round-trip a page reload (localStorage).
//
// The Composer reads via `useIacEdits(archId)`, layers the overlay on top
// of the live bundle (or staged bundle) before render, and writes back
// via `saveIacEdit` on the editor's Save button.
//
// Listener-pattern mirrors notifications-store + infra-composer stores.
import { useEffect, useState } from "react";

export interface IacEditMap { [archIdAndPath: string]: string }

const LKEY = "mado.composer.edits.v1";

type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

function read(): IacEditMap {
  try {
    const raw = localStorage.getItem(LKEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as IacEditMap) : {};
  } catch { return {}; }
}
function write(v: IacEditMap) {
  try { localStorage.setItem(LKEY, JSON.stringify(v)); }
  catch (err) { console.error("Failed to persist IaC edits:", err); return; }
  emit();
}

const key = (archId: string, path: string) => `${archId}::${path}`;

export function getIacEdit(archId: string, path: string): string | undefined {
  return read()[key(archId, path)];
}
export function saveIacEdit(archId: string, path: string, content: string): void {
  const cur = read();
  cur[key(archId, path)] = content;
  write(cur);
}
export function discardIacEdit(archId: string, path: string): void {
  const cur = read();
  delete cur[key(archId, path)];
  write(cur);
}
/** Drop every edit for one architecture — Revert all in the Composer. */
export function discardAllIacEdits(archId: string): void {
  const cur = read();
  const prefix = `${archId}::`;
  let touched = false;
  for (const k of Object.keys(cur)) {
    if (k.startsWith(prefix)) { delete cur[k]; touched = true; }
  }
  if (touched) write(cur);
}

/** All edits for one architecture, keyed by path. Returns a *new* object
 *  per change so React's reference equality fires. */
export function listIacEdits(archId: string): Record<string, string> {
  const out: Record<string, string> = {};
  const cur = read();
  const prefix = `${archId}::`;
  for (const k of Object.keys(cur)) {
    if (k.startsWith(prefix)) out[k.slice(prefix.length)] = cur[k];
  }
  return out;
}

export function useIacEdits(archId: string | undefined): Record<string, string> {
  const [v, setV] = useState<Record<string, string>>(() => archId ? listIacEdits(archId) : {});
  useEffect(() => {
    if (!archId) { setV({}); return; }
    const l = () => setV(listIacEdits(archId));
    l();
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, [archId]);
  return v;
}
