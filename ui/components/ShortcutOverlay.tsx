// Keyboard-shortcut cheat sheet. Opens when the user types `?` outside
// of any text input, anywhere in the app. Documents every cross-cutting
// keybind the UI exposes so the answer to "what shortcuts are there?"
// is one keystroke away. Single source of truth — when we add a new
// shortcut, this list updates and the user discovers it.
//
// Hosted globally (mounted once in each shell) — the `?` handler lives
// inline alongside the open state because the host shell can decide
// whether the keybind should fire (e.g. ignore when a different modal
// is already open).
import { useEffect, useState } from "react";
import { Command, Keyboard, X } from "lucide-react";
import { AnimatedModal } from "./ui/animated-modal";

interface Shortcut {
  keys: string[];   // each entry rendered as a <kbd>
  label: string;
  description?: string;
}
interface Section {
  title: string;
  items: Shortcut[];
}

const SECTIONS: Section[] = [
  {
    title: "Navigation",
    items: [
      { keys: ["g", "h"], label: "Go home", description: "Project list" },
      { keys: ["g", "a"], label: "Architecture Studio", description: "Within active project" },
      { keys: ["g", "k"], label: "Knowledge Hub", description: "Within active project" },
      { keys: ["g", "c"], label: "Cloud Assessment", description: "Within active project" },
      { keys: ["g", "t"], label: "Templates", description: "Within active project" },
      { keys: ["Esc"],    label: "Close panel or modal" },
    ],
  },
  {
    title: "Search",
    items: [
      { keys: ["⌘", "K"], label: "Open command palette" },
      { keys: ["Ctrl", "K"], label: "Open command palette", description: "Windows / Linux" },
      { keys: ["↑", "↓"], label: "Navigate results" },
      { keys: ["Enter"],  label: "Open the selected result" },
    ],
  },
  {
    title: "Project",
    items: [
      { keys: ["?"],      label: "Show this cheat sheet" },
      { keys: ["⌘", "/"], label: "Toggle sidebar" },
    ],
  },
];

/** Helper — true when the focused element is a text-entry control;
 *  used to suppress global keybinds while the user is typing.
 *  contentEditable counts because rich-text editors (Monaco, Slate)
 *  attach to it. */
function isTextEntryFocused(): boolean {
  const el = document.activeElement as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if ((el as HTMLElement).isContentEditable) return true;
  return false;
}

export function ShortcutOverlay() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // `?` opens the cheat sheet. Use e.key === "?" — that's already
      // shift-+-slash on US layouts; users on other layouts get the
      // shortcut via shift+? equivalents too because we match the
      // produced character, not the physical key.
      if (e.key === "?" && !isTextEntryFocused() && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <AnimatedModal open={open} onClose={() => setOpen(false)}>
      <div className="bg-card border border-border rounded-xl shadow-2xl overflow-hidden max-h-[80vh] flex flex-col">
        <header className="px-5 py-3 border-b border-border flex items-center gap-2 shrink-0">
          <Keyboard className="h-4 w-4 text-status-purple" />
          <div className="flex-1">
            <div className="text-sm font-semibold">Keyboard shortcuts</div>
            <div className="text-[11px] text-muted-foreground">Press <kbd className="font-mono px-1 rounded border border-border">?</kbd> any time to reopen this sheet.</div>
          </div>
          <button onClick={() => setOpen(false)} className="p-1 rounded text-muted-foreground hover:bg-secondary hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto p-5 grid sm:grid-cols-2 gap-x-8 gap-y-5">
          {SECTIONS.map((sec) => (
            <section key={sec.title}>
              <h3 className="text-[10px] uppercase tracking-wider text-muted-foreground mb-2">{sec.title}</h3>
              <ul className="flex flex-col gap-1.5">
                {sec.items.map((it, idx) => (
                  <li key={idx} className="flex items-start gap-3">
                    <div className="flex items-center gap-1 shrink-0">
                      {it.keys.map((k, ki) => (
                        <kbd
                          key={ki}
                          className="font-mono text-[10px] px-1.5 py-0.5 rounded border border-border bg-background text-foreground inline-flex items-center gap-0.5"
                        >
                          {k === "⌘" ? <Command className="h-2.5 w-2.5" /> : k}
                        </kbd>
                      ))}
                    </div>
                    <div className="flex-1 min-w-0 text-xs">
                      <div className="text-foreground/90">{it.label}</div>
                      {it.description && (
                        <div className="text-muted-foreground text-[11px]">{it.description}</div>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>

        <footer className="px-5 py-3 border-t border-border text-[11px] text-muted-foreground shrink-0">
          Two-key sequences (e.g. <kbd className="font-mono px-1 rounded border border-border">g</kbd> then <kbd className="font-mono px-1 rounded border border-border">a</kbd>) reset if the second key is more than ~1s late.
        </footer>
      </div>
    </AnimatedModal>
  );
}
