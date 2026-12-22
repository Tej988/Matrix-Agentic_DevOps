// Studio focus mode — hide the app shell (Sidebar + Topbar) while editing,
// so the canvas + ResourceDrawer fill the viewport. Listener-pattern store
// mirroring features/notifications/notifications-store.ts: localStorage-
// backed, single boolean, React hook for subscribers.
//
// SidebarLayout reads the flag; StudioTopBar toggles it; ArchitectureStudio
// binds Esc to exit. Persisting in localStorage means a reload preserves
// the user's choice — focus survives F5.
import { useEffect, useState } from "react";

const LKEY = "mado.studio.focus.v1";

type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

function read(): boolean {
  try { return localStorage.getItem(LKEY) === "1"; } catch { return false; }
}
function write(v: boolean) {
  try { localStorage.setItem(LKEY, v ? "1" : "0"); }
  catch (err) { console.error("Failed to persist focus mode:", err); return; }
  emit();
}

export function setFocus(v: boolean): void { write(v); }
export function toggleFocus(): void { write(!read()); }

export function useFocus(): boolean {
  const [v, setV] = useState<boolean>(read);
  useEffect(() => {
    const l = () => setV(read());
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  return v;
}
