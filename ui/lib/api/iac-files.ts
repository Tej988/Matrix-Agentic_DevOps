// File-tree mutations for the Infrastructure Composer.
//
// The Composer rebuilds the canonical Terraform bundle every render
// from the architecture; `iac-edits.ts` already overlays per-file
// content edits on top of that. This store adds the next layer:
// FILE-LEVEL mutations the user makes — new files they create, files
// they rename, files they delete.
//
// Two storage layers (both per-architecture):
//   • added files  — `mado.composer.added.v1`. Map { archId → AddedFile[] }.
//                    User-created files that don't exist in the
//                    canonical bundle. Survive a re-render because they
//                    live here, not in the generator output.
//   • deleted paths — `mado.composer.deleted.v1`. Map { archId → string[] }.
//                     Tombstones for canonical files the user has
//                     hidden. The file vanishes from the file list but
//                     can be restored by clearing the tombstone.
//
// Renames are modeled as (delete-canonical OR delete-added) + add-new,
// which keeps the primitives minimal.
//
// Same listener pattern as iac-edits.ts so the Composer re-renders on
// any change.
import { useEffect, useState } from "react";

export type IacLanguage = "hcl" | "markdown" | "yaml" | "json" | "plaintext";

export interface AddedFile {
  path: string;
  content: string;
  language: IacLanguage;
}

const ADDED_KEY = "mado.composer.added.v1";
const DELETED_KEY = "mado.composer.deleted.v1";

type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

function readMap<T>(key: string): Record<string, T> {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, T>) : {};
  } catch { return {}; }
}
function writeMap<T>(key: string, value: Record<string, T>): void {
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch (err) { console.error(`Failed to persist ${key}:`, err); return; }
  emit();
}

// ── Added files ────────────────────────────────────────────────────
export function listAddedFiles(archId: string): AddedFile[] {
  const cur = readMap<AddedFile[]>(ADDED_KEY);
  return cur[archId] ?? [];
}

export function addFile(archId: string, file: AddedFile): void {
  const cur = readMap<AddedFile[]>(ADDED_KEY);
  const existing = cur[archId] ?? [];
  // Overwrite same-path entries so add-then-add-same-path is a replace.
  cur[archId] = [...existing.filter((f) => f.path !== file.path), file];
  writeMap(ADDED_KEY, cur);
}

export function removeAddedFile(archId: string, path: string): void {
  const cur = readMap<AddedFile[]>(ADDED_KEY);
  const filtered = (cur[archId] ?? []).filter((f) => f.path !== path);
  if (filtered.length === 0) delete cur[archId];
  else cur[archId] = filtered;
  writeMap(ADDED_KEY, cur);
}

export function updateAddedFileContent(archId: string, path: string, content: string): void {
  const cur = readMap<AddedFile[]>(ADDED_KEY);
  const files = cur[archId] ?? [];
  const idx = files.findIndex((f) => f.path === path);
  if (idx < 0) return;
  cur[archId] = files.map((f, i) => i === idx ? { ...f, content } : f);
  writeMap(ADDED_KEY, cur);
}

// ── Deleted (tombstoned) paths ─────────────────────────────────────
export function listDeletedPaths(archId: string): string[] {
  const cur = readMap<string[]>(DELETED_KEY);
  return cur[archId] ?? [];
}

export function markPathDeleted(archId: string, path: string): void {
  const cur = readMap<string[]>(DELETED_KEY);
  const existing = new Set(cur[archId] ?? []);
  existing.add(path);
  cur[archId] = Array.from(existing);
  writeMap(DELETED_KEY, cur);
}

export function unmarkPathDeleted(archId: string, path: string): void {
  const cur = readMap<string[]>(DELETED_KEY);
  const filtered = (cur[archId] ?? []).filter((p) => p !== path);
  if (filtered.length === 0) delete cur[archId];
  else cur[archId] = filtered;
  writeMap(DELETED_KEY, cur);
}

/** Drop every file-tree mutation for an architecture — used by the
 *  Composer's 'Reset file tree' affordance and by the project-delete
 *  cascade in lib/projects.ts. */
export function clearFileTreeMutations(archId: string): void {
  const added = readMap<AddedFile[]>(ADDED_KEY);
  const deleted = readMap<string[]>(DELETED_KEY);
  let touched = false;
  if (archId in added) { delete added[archId]; touched = true; writeMap(ADDED_KEY, added); }
  if (archId in deleted) { delete deleted[archId]; touched = true; writeMap(DELETED_KEY, deleted); }
  if (touched) emit();
}

// ── React hook — subscribes to both stores ─────────────────────────
export function useIacFileTree(archId: string | undefined): {
  added: AddedFile[];
  deleted: Set<string>;
} {
  const compute = () => archId
    ? { added: listAddedFiles(archId), deleted: new Set(listDeletedPaths(archId)) }
    : { added: [], deleted: new Set<string>() };
  const [v, setV] = useState(compute);
  useEffect(() => {
    if (!archId) { setV({ added: [], deleted: new Set() }); return; }
    const l = () => setV(compute());
    l();
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, [archId]);
  return v;
}

// ── Helpers ────────────────────────────────────────────────────────
/** Infer Monaco language from a file extension. */
export function languageFromPath(path: string): IacLanguage {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "tf" || ext === "hcl") return "hcl";
  if (ext === "md") return "markdown";
  if (ext === "yml" || ext === "yaml") return "yaml";
  if (ext === "json") return "json";
  return "plaintext";
}

/** Validate a new filename. Returns null on success or an error
 *  message. Names cannot be empty, contain newlines, or duplicate
 *  an existing path in the file tree. */
export function validateFilename(name: string, existingPaths: Set<string>): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "Filename cannot be empty.";
  if (/[\r\n]/.test(trimmed)) return "Filename cannot contain line breaks.";
  if (trimmed.length > 200) return "Filename is too long.";
  if (existingPaths.has(trimmed)) return `'${trimmed}' already exists in this tree.`;
  return null;
}
