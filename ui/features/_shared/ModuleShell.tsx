import type { ComponentType, CSSProperties, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { SurfaceHero } from "../../components/layout/SurfaceHero";

/** Icon prop shape used by ShellSection + the title bar's icon slot.
 *  Accepts `style` so the title-bar icon can be tinted by the hero
 *  accent without wrapping it in a span. Lucide icons already accept
 *  every SVG prop; the type is just kept narrow so non-Lucide icons
 *  also slot in. */
type IconLike = ComponentType<{ className?: string; style?: CSSProperties }>;

export interface ShellSection {
  id: string;
  label: string;
  icon: IconLike;
  badge?: string | number;
  group?: string;
}

/** Optional hero strip rendered above the content area. When supplied,
 *  ModuleShell uses the canonical SurfaceHero (eyebrow + title +
 *  description + accent icon bubble + actions slot). Callers that
 *  don't pass `hero` get the legacy header-right-only layout. */
export interface ModuleHero {
  eyebrow: string;
  title: string;
  description?: string;
  icon: LucideIcon;
  /** CSS variable / hex for the icon bubble + accent dot. Defaults
   *  to brand purple. Pass an agent identity colour for surfaces
   *  that belong to a specific agent. */
  accent?: string;
}

/** Mission-control module layout: left sub-nav + scrollable content
 *  area. Shared by the larger modules (Code Quality Center, Pipeline
 *  Studio, Cloud Assessment, Operations) so they stay visually
 *  consistent and cheap to extend.
 *
 *  The content area sits inside `.surface-premium` so the radial
 *  purple wash flows behind every page; combined with the SurfaceHero
 *  strip at the top each surface reads as part of one product
 *  rather than a stack of independent dashboards. */
export function ModuleShell({
  title, icon: Icon, sections, active, onSelect, headerRight, hero, children,
}: {
  title: string;
  icon: IconLike;
  sections: ShellSection[];
  active: string;
  onSelect: (id: string) => void;
  /** Legacy right-side header slot. Still works; prefer composing
   *  it via `hero.actions` (when a hero is supplied) so the right-
   *  side controls sit inside the canonical hero strip. */
  headerRight?: ReactNode;
  /** Canonical hero block — eyebrow + title + description + icon. */
  hero?: ModuleHero;
  children: ReactNode;
}) {
  let lastGroup: string | undefined;
  return (
    <div className="h-[calc(100vh-3.5rem)] flex">
      <aside className="w-56 shrink-0 border-r border-border bg-card/40 flex flex-col overflow-y-auto">
        <div className="px-3 h-12 flex items-center gap-2 text-sm font-semibold border-b border-border shrink-0">
          <Icon
            className="h-4 w-4"
            style={{ color: hero?.accent ?? "var(--color-status-purple)" }}
          />
          {title}
        </div>
        <nav className="p-2 flex flex-col gap-0.5">
          {sections.map((s) => {
            const showGroup = s.group && s.group !== lastGroup;
            lastGroup = s.group ?? lastGroup;
            const isActive = s.id === active;
            return (
              <div key={s.id}>
                {showGroup && <div className="px-2 pt-3 pb-1 text-[10px] uppercase tracking-wider text-muted-foreground/70">{s.group}</div>}
                <button
                  onClick={() => onSelect(s.id)}
                  className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-md text-sm transition-colors ${isActive ? "bg-secondary text-foreground font-medium" : "text-muted-foreground hover:text-foreground hover:bg-accent"}`}
                >
                  <s.icon className="h-4 w-4 shrink-0" />
                  <span className="flex-1 text-left truncate">{s.label}</span>
                  {s.badge != null && <span className="text-[10px] tabular-nums px-1.5 rounded bg-background text-muted-foreground">{s.badge}</span>}
                </button>
              </div>
            );
          })}
        </nav>
      </aside>
      <main className="flex-1 min-w-0 overflow-y-auto surface-premium">
        {hero ? (
          <SurfaceHero
            eyebrow={hero.eyebrow}
            title={hero.title}
            description={hero.description}
            icon={hero.icon}
            accent={hero.accent}
            topRight={headerRight}
          />
        ) : headerRight ? (
          <div className="sticky top-0 z-10 bg-background/80 backdrop-blur border-b border-border px-6 py-2 flex justify-end">{headerRight}</div>
        ) : null}
        <div className="p-6 lg:p-8">{children}</div>
      </main>
    </div>
  );
}
