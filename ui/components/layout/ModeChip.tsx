// ModeChip — persistent journey indicator in the topbar.
//
// Build / Operate were a one-shot pick at /welcome/mode with no in-app
// reminder of which world you were in. ModeChip makes the active mode
// always visible (color-dot + label + chevron) and clickable to switch.
//
// Colors map to agent identity tokens — build = --color-agent-infra
// (sky blue), operate = --color-agent-l1ops (fuchsia). Matches the
// 3px left edge stripe in SidebarLayout for "shell-wide mode signal".
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronDown, Check } from "lucide-react";

import { useActive } from "../../features/orgs/org-store";
import {
  setWorkspaceMode, useWorkspaceMode, type WorkspaceMode,
} from "../../features/orgs/workspace-mode";

interface ModeDef {
  id: WorkspaceMode;
  label: string;
  /** CSS variable for the dot + border tint. */
  accent: string;
  modules: string;
}

const MODES: ModeDef[] = [
  { id: "build",   label: "Build",
    accent: "var(--color-agent-infra)",
    modules: "Architecture · Infra · Pipeline" },
  { id: "operate", label: "Operate",
    accent: "var(--color-agent-l1ops)",
    modules: "Operations · IT Mgmt · FinOps" },
];

export function ModeChip() {
  const navigate = useNavigate();
  const { workspace } = useActive();
  const mode = useWorkspaceMode(workspace?.id);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);

  // ⌘B toggles the mode picker — gives keyboard users a no-click path.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === "b" || e.key === "B")) {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!workspace) return null;

  const current = MODES.find((m) => m.id === mode) ?? MODES[0];
  const other = MODES.find((m) => m.id !== mode)!;

  const pick = (next: WorkspaceMode) => {
    if (!workspace.id || next === mode) { setOpen(false); return; }
    setWorkspaceMode(workspace.id, next);
    setOpen(false);
    // Land the user on the mode-appropriate Command Center.
    navigate(next === "operate" ? "/operations" : "/");
  };

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        title="Switch journey (⌘B)"
        className="inline-flex items-center gap-2 rounded-md border bg-card px-2.5 py-1.5 text-[11px] font-bold uppercase tracking-[0.16em] transition-colors hover:brightness-110"
        style={{
          borderColor: `color-mix(in oklab, ${current.accent} 40%, transparent)`,
          color: current.accent,
        }}
      >
        <span
          aria-hidden
          className="h-2 w-2 rounded-full"
          style={{ background: current.accent }}
        />
        {current.label}
        <ChevronDown className="h-3 w-3" />
      </button>

      {open && (
        <div className="absolute left-0 top-full mt-1 w-72 rounded-md border border-border bg-card shadow-xl z-30 overflow-hidden">
          {/* Current */}
          <div className="px-3 pt-3 pb-2 border-b border-border">
            <div className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground mb-1.5">
              You are in
            </div>
            <ModeRow def={current} current onClick={() => setOpen(false)} />
          </div>

          {/* Switch to */}
          <div className="px-3 pt-3 pb-3">
            <div className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground mb-1.5">
              Switch to
            </div>
            <ModeRow def={other} onClick={() => pick(other.id)} />
          </div>

          <div className="border-t border-border px-3 py-2 text-[10.5px] text-muted-foreground">
            ⌘B switches mode anytime · manage in settings
          </div>
        </div>
      )}
    </div>
  );
}


function ModeRow({
  def, current, onClick,
}: { def: ModeDef; current?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full flex items-center gap-3 rounded-md border px-3 py-2 text-left transition-colors hover:bg-accent/30"
      style={{
        borderColor: current
          ? def.accent
          : "var(--color-border)",
        background: current
          ? `color-mix(in oklab, ${def.accent} 8%, transparent)`
          : undefined,
      }}
    >
      <span
        aria-hidden
        className="h-2.5 w-2.5 rounded-full shrink-0"
        style={{ background: def.accent }}
      />
      <span className="flex-1 min-w-0 leading-tight">
        <span className="block text-[13px] font-semibold text-foreground">{def.label}</span>
        <span className="block text-[11px] text-muted-foreground truncate">{def.modules}</span>
      </span>
      {current && (
        <span
          className="inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-[9px] font-bold tracking-[0.14em]"
          style={{
            background: `color-mix(in oklab, ${def.accent} 16%, transparent)`,
            color: def.accent,
          }}
        >
          <Check className="h-2.5 w-2.5" />
          CURRENT
        </span>
      )}
    </button>
  );
}


/** Accent CSS variable for the active workspace's mode — consumed by
 *  SidebarLayout's left-edge stripe. */
export function useModeAccent(): string {
  const { workspace } = useActive();
  const mode = useWorkspaceMode(workspace?.id);
  return mode === "operate"
    ? "var(--color-agent-l1ops)"
    : "var(--color-agent-infra)";
}
