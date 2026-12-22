// Comments + @-mentions store. Listener-pattern + localStorage,
// matching the shape every other store in the app uses so the
// React hook contract is identical.
//
// Comments are pinned to a `targetRef` — a stable string that points
// at the thing being discussed:
//   project:<id>                    — project-level
//   arch-node:<projectId>:<archId>:<nodeName>  — a node on an architecture
//   finding:<scanId>:<findingId>    — a Cloud Assessment finding
//   catalog-entity:<entityId>       — a Backstage-style catalog row
//
// The mentions[] field holds resolved handles (e.g. ["priya", "raj"])
// extracted from the body at write time, so consumers can render
// them as chips without re-parsing.
import { useEffect, useState } from "react";

export interface Comment {
  id: string;
  targetRef: string;
  author: string;            // current-user display name
  body: string;              // markdown-lite (plain text + @mentions + URLs)
  mentions: string[];        // handles parsed out of body
  createdAt: string;
  resolved: boolean;
}

const LKEY = "matrix.comments.v1";
const MAX_ITEMS = 500;       // generous, but capped so the store can't OOM

type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

function rid(): string {
  return "c_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
}

function read(): Comment[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(LKEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Comment[]) : [];
  } catch { return []; }
}

function write(items: Comment[]): void {
  try { localStorage.setItem(LKEY, JSON.stringify(items.slice(0, MAX_ITEMS))); }
  catch (err) { console.error("Failed to persist comments:", err); return; }
  emit();
}

/** Extract @handles from a body string. Lenient — allows letters,
 *  digits, hyphens, underscores. Deduped + lowercased so a "@Priya"
 *  and "@priya" don't both show as mentions. */
export function parseMentions(body: string): string[] {
  const matches = body.matchAll(/(^|\s)@([A-Za-z0-9_-]+)/g);
  const found = new Set<string>();
  for (const m of matches) found.add(m[2].toLowerCase());
  return Array.from(found);
}

export interface NewComment {
  targetRef: string;
  author: string;
  body: string;
}

export function addComment(input: NewComment): Comment {
  const c: Comment = {
    id: rid(),
    targetRef: input.targetRef,
    author: input.author,
    body: input.body,
    mentions: parseMentions(input.body),
    createdAt: new Date().toISOString(),
    resolved: false,
  };
  write([c, ...read()]);
  return c;
}

export function removeComment(id: string): void {
  write(read().filter((c) => c.id !== id));
}

export function resolveComment(id: string, resolved = true): void {
  write(read().map((c) => (c.id === id ? { ...c, resolved } : c)));
}

export function listCommentsFor(targetRef: string): Comment[] {
  // Newest-first for chat-style threads; caller can reverse if needed.
  return read()
    .filter((c) => c.targetRef === targetRef)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function listAllComments(): Comment[] {
  return read().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** React hook — subscribes to the entire store, returns the slice for
 *  a single targetRef. Re-renders when any comment changes (cheap
 *  because the list filter is sub-millisecond at our cap). */
export function useComments(targetRef: string): Comment[] {
  const [v, setV] = useState<Comment[]>(() => listCommentsFor(targetRef));
  useEffect(() => {
    const l = () => setV(listCommentsFor(targetRef));
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, [targetRef]);
  return v;
}

/** React hook — subscribes to the entire comments store and returns
 *  every comment. Useful for cross-cutting consumers that need to
 *  group / count by targetRef (e.g. the Architecture Studio computes
 *  per-node badges from this). */
export function useAllComments(): Comment[] {
  const [v, setV] = useState<Comment[]>(listAllComments);
  useEffect(() => {
    const l = () => setV(listAllComments());
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  return v;
}

/** Relative timestamp ("just now", "5m", "3h", "2d") — same logic as
 *  notifications-store.relativeTs but kept inline so this file is
 *  fully standalone. */
export function relativeTs(iso: string): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "—";
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 30) return "just now";
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.round(h / 24);
  return `${d}d`;
}
