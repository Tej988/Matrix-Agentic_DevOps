// Federated ⌘K / Ctrl+K command palette. Searches across modules, projects,
// architectures, resources, library blueprints, and settings. Keyboard:
//   ⌘K / Ctrl+K toggle, Esc close, ↑↓ navigate, Enter select.
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Search, ArrowUpDown, CornerDownLeft, X } from "lucide-react";
import { buildIndex, searchIndex, KIND_LABEL, type SearchItem, type SearchKind } from "./search-index";

export function SearchPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [cursor, setCursor] = useState(0);
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);

  // Rebuild index when the palette opens (cheap; reads localStorage stores).
  const index = useMemo(() => (open ? buildIndex() : []), [open]);
  const results = useMemo(() => (open ? searchIndex(q, index) : []), [q, index, open]);

  // Group results by kind, preserving the sorted score order.
  const groups = useMemo(() => {
    const out: { kind: SearchKind; items: SearchItem[] }[] = [];
    for (const r of results) {
      let g = out.find((x) => x.kind === r.kind);
      if (!g) { g = { kind: r.kind, items: [] }; out.push(g); }
      g.items.push(r);
    }
    return out;
  }, [results]);

  // Reset state on open; focus input.
  useEffect(() => {
    if (!open) return;
    setQ("");
    setCursor(0);
    const t = setTimeout(() => inputRef.current?.focus(), 30);
    return () => clearTimeout(t);
  }, [open]);

  // Keep cursor in range when results change.
  useEffect(() => {
    if (cursor >= results.length) setCursor(Math.max(0, results.length - 1));
  }, [results.length, cursor]);

  if (!open) return null;

  const select = (item: SearchItem) => {
    item.onSelect?.();
    if (item.href) navigate(item.href);
    onClose();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); onClose(); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); setCursor((c) => Math.min(c + 1, results.length - 1)); return; }
    if (e.key === "ArrowUp") { e.preventDefault(); setCursor((c) => Math.max(c - 1, 0)); return; }
    if (e.key === "Enter") {
      e.preventDefault();
      const item = results[cursor];
      if (item) select(item);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center pt-[10vh] px-4" role="dialog" aria-label="Search">
      <div className="absolute inset-0 bg-black/40 backdrop-blur-[2px]" onClick={onClose} />
      <div className="relative w-full max-w-2xl rounded-xl border border-border bg-card shadow-2xl flex flex-col max-h-[70vh] overflow-hidden">
        <div className="flex items-center gap-2 px-4 py-3 border-b border-border shrink-0">
          <Search className="h-4 w-4 text-muted-foreground shrink-0" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => { setQ(e.target.value); setCursor(0); }}
            onKeyDown={onKey}
            placeholder="Search modules, projects, architectures, resources, library…"
            className="flex-1 bg-transparent border-0 outline-hidden text-sm placeholder:text-muted-foreground"
          />
          <kbd className="hidden sm:inline-flex text-[10px] font-mono px-1.5 py-0.5 rounded border border-border text-muted-foreground">Esc</kbd>
          <button onClick={onClose} className="p-1 rounded text-muted-foreground hover:bg-secondary hover:text-foreground" title="Close">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto">
          {results.length === 0 ? (
            <div className="px-6 py-10 text-center text-xs text-muted-foreground">
              {q.trim() ? "No results." : "Start typing to search MATRIX."}
            </div>
          ) : (
            <div>
              {groups.map((g) => (
                <div key={g.kind} className="py-1.5">
                  <div className="px-4 py-1 text-[10px] uppercase tracking-wider text-muted-foreground">{KIND_LABEL[g.kind]}</div>
                  {g.items.map((item) => {
                    const idx = results.indexOf(item);
                    const active = idx === cursor;
                    return (
                      <button
                        key={item.id}
                        onClick={() => select(item)}
                        onMouseEnter={() => setCursor(idx)}
                        className={`w-full flex items-center gap-3 px-4 py-2 text-left transition-colors ${active ? "bg-secondary" : "hover:bg-accent/40"}`}
                      >
                        <span className={`h-7 w-7 rounded-md flex items-center justify-center shrink-0 ${active ? "bg-status-purple/20 text-status-purple" : "bg-secondary text-muted-foreground"}`}>
                          <item.icon className="h-3.5 w-3.5" />
                        </span>
                        <div className="flex-1 min-w-0">
                          <div className="text-sm font-medium truncate">{item.title}</div>
                          {item.subtitle && <div className="text-xs text-muted-foreground truncate">{item.subtitle}</div>}
                        </div>
                        {active && <CornerDownLeft className="h-3.5 w-3.5 text-muted-foreground shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="px-3 py-2 border-t border-border shrink-0 text-[10px] text-muted-foreground flex items-center gap-3">
          <span className="inline-flex items-center gap-1"><ArrowUpDown className="h-3 w-3" /> navigate</span>
          <span className="inline-flex items-center gap-1"><CornerDownLeft className="h-3 w-3" /> select</span>
          <span className="ml-auto inline-flex items-center gap-1">
            <kbd className="font-mono px-1 rounded border border-border">⌘K</kbd> / <kbd className="font-mono px-1 rounded border border-border">Ctrl+K</kbd>
          </span>
        </div>
      </div>
    </div>
  );
}
