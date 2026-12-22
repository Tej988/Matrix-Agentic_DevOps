// App-wide keyboard shortcut layer. Mounted once inside the
// BrowserRouter so useNavigate works. Two responsibilities:
//
//   1. The `?` cheat sheet — handled by ShortcutOverlay (rendered).
//   2. Vim-style two-key navigation sequences: `g h`, `g a`, `g k`,
//      `g c`, `g t`. The first key arms a 1.2-second window; the
//      second key (if matched) triggers the route. Anything else
//      cancels the sequence. Single-key fallbacks (`g` alone) are
//      a no-op so the user doesn't accidentally jump on the first
//      stroke.
//
// Suppressed when a text-entry control is focused, so typing "g" in
// the search box doesn't hijack the keystroke.
import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { getActiveProjectId } from "../lib/projects";
import { ShortcutOverlay } from "./ShortcutOverlay";

function isTextEntryFocused(): boolean {
  const el = document.activeElement as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if ((el as HTMLElement).isContentEditable) return true;
  return false;
}

const SEQ_TIMEOUT_MS = 1200;

export function GlobalShortcuts() {
  const navigate = useNavigate();
  // Holds the first-letter timestamp; we don't need state here because
  // re-renders aren't part of the contract — pure side-effect chain.
  const pendingPrefix = useRef<string | null>(null);
  const pendingExpiresAt = useRef<number>(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTextEntryFocused()) return;

      const k = e.key.toLowerCase();

      // Stage 1 — arm the `g` prefix.
      if (pendingPrefix.current === null) {
        if (k === "g") {
          pendingPrefix.current = "g";
          pendingExpiresAt.current = Date.now() + SEQ_TIMEOUT_MS;
          e.preventDefault();
        }
        return;
      }

      // Stage 2 — within the window? Else reset and treat as fresh stroke.
      if (Date.now() > pendingExpiresAt.current) {
        pendingPrefix.current = null;
      }

      if (pendingPrefix.current === "g") {
        const pid = getActiveProjectId();
        const projectScoped = (sub: string) =>
          pid ? `/p/${pid}/${sub}` : `/${sub}`;
        const dest = (() => {
          switch (k) {
            case "h": return "/";
            case "a": return projectScoped("architecture");
            case "k": return projectScoped("knowledge");
            case "c": return projectScoped("cloud-assessment");
            case "t": return projectScoped("templates");
            default:  return null;
          }
        })();
        // Always reset after the second key so a typo doesn't linger.
        pendingPrefix.current = null;
        if (dest) {
          e.preventDefault();
          navigate(dest);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate]);

  return <ShortcutOverlay />;
}
