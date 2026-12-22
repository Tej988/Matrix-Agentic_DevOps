// Persistent in-app notifications inbox. The existing toast system
// (components/ui/toast.tsx) is transient — this is the durable, unread-tracked,
// channel-tagged complement. Listener-pattern + localStorage, mirroring
// lib/projects.ts so the same React hook contract applies. Capped at 100 newest.
//
// To emit: import { pushNotification } and call alongside a toast. To consume:
// useNotifications() in any component (e.g. the Topbar Bell panel).
import { useEffect, useState } from "react";

export type NotificationChannel =
  | "system" | "ai" | "gitops" | "validation" | "deploy" | "code-quality" | "agents";

export interface Notification {
  id: string;
  ts: string;                 // ISO
  channel: NotificationChannel;
  title: string;
  body?: string;
  link?: string;              // in-app route (e.g. "/architecture", "/gitops")
  read: boolean;
}

const LKEY = "mado.notifications.v1";
const CAP = 100;

type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

function rid(): string { return "n_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8); }

function rawRead(): Notification[] {
  const raw = (typeof localStorage !== "undefined" && localStorage.getItem(LKEY)) || null;
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Notification[]) : [];
  } catch {
    return [];
  }
}
function write(ns: Notification[]) {
  try { localStorage.setItem(LKEY, JSON.stringify(ns.slice(0, CAP))); }
  catch (err) { console.error("Failed to persist notifications:", err); return; }
  emit();
}

export function listNotifications(): Notification[] {
  return rawRead().sort((a, b) => b.ts.localeCompare(a.ts));
}

export interface NewNotification {
  channel: NotificationChannel;
  title: string;
  body?: string;
  link?: string;
}
export function pushNotification(n: NewNotification): Notification {
  const created: Notification = { id: rid(), ts: new Date().toISOString(), read: false, ...n };
  const cur = rawRead();
  write([created, ...cur]);
  return created;
}
export function markRead(id: string): void {
  write(rawRead().map((n) => (n.id === id ? { ...n, read: true } : n)));
}
export function markAllRead(): void {
  write(rawRead().map((n) => ({ ...n, read: true })));
}
export function removeNotification(id: string): void {
  write(rawRead().filter((n) => n.id !== id));
}
export function clearAll(): void {
  write([]);
}

export function unreadCount(): number {
  return rawRead().reduce((acc, n) => acc + (n.read ? 0 : 1), 0);
}

/** React hook — subscribes to the store and re-renders on any change. */
export function useNotifications(): { items: Notification[]; unread: number } {
  const compute = () => ({ items: listNotifications(), unread: unreadCount() });
  const [v, setV] = useState(compute);
  useEffect(() => {
    const l = () => setV(compute());
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  return v;
}

/** Compact human-readable timestamp ("just now", "5m", "3h", "2d"). */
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

/** Visual config per channel — color + label. Add channels here, no other code changes. */
export const CHANNEL_META: Record<NotificationChannel, { label: string; color: string }> = {
  system:        { label: "System",        color: "text-muted-foreground" },
  ai:            { label: "AI",            color: "text-status-purple" },
  gitops:        { label: "GitOps",        color: "text-status-info" },
  validation:    { label: "Validation",    color: "text-status-warning" },
  deploy:        { label: "Deploy",        color: "text-status-pass" },
  "code-quality":{ label: "Code Quality",  color: "text-status-info" },
  agents:        { label: "Agents",        color: "text-status-purple" },
};
