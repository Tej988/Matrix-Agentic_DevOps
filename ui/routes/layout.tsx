import { useState } from "react";
import { Outlet } from "react-router-dom";
import { Sidebar } from "../components/layout/sidebar";
import { Topbar } from "../components/layout/topbar";
import { useModeAccent } from "../components/layout/ModeChip";
import { ProjectFlowStepper } from "../components/layout/ProjectFlowStepper";
import { useFocus } from "../features/architecture-studio/focus-mode";

const COLLAPSE_KEY = "mado.sidebar.collapsed.v1";

export function SidebarLayout() {
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(COLLAPSE_KEY) === "1"; } catch { return false; }
  });
  const toggle = () => {
    setCollapsed((c) => {
      const next = !c;
      try { localStorage.setItem(COLLAPSE_KEY, next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });
  };

  // Studio focus mode — when on, hide the Sidebar + Topbar so the canvas + the
  // Studio's own top bar fill the viewport. Toggled from StudioTopBar; persists.
  const focus = useFocus();
  if (focus) {
    return (
      <div className="min-h-screen">
        <main className="overflow-x-hidden">
          <Outlet />
        </main>
      </div>
    );
  }

  // Mode accent stripe — 3px bar on the absolute-left edge of the
  // shell that tints to the active journey (Build = infra blue,
  // Operate = l1ops fuchsia). Pair with <ModeChip> in the topbar so
  // the active journey is signaled in two places at all times.
  const modeAccent = useModeAccent();

  return (
    <div className="relative flex min-h-screen">
      <span
        aria-hidden
        className="pointer-events-none fixed left-0 top-0 bottom-0 w-[3px] z-30"
        style={{ background: modeAccent }}
      />
      <Sidebar collapsed={collapsed} />
      <div className="flex-1 flex flex-col min-w-0">
        <Topbar onToggleSidebar={toggle} sidebarCollapsed={collapsed} />
        {/* Magic Flow stepper — visible on every project route,
            computes its state from project + active-arch shape. */}
        <ProjectFlowStepper />
        <main className="flex-1 overflow-x-hidden">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
