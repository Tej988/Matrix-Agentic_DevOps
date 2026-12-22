// SurfaceHero — the canonical page-header strip every product
// surface uses. Lifts the visual language from the post-login
// WorkspaceModePicker (the "fantastic" screen) and makes it
// reusable so every surface reads as part of one product.
//
// Structure:
//   ┌─────────────────────────────────────────────────────────┐
//   │ [icon] EYEBROW · CATEGORY                               │
//   │        Big page title                                   │
//   │        Subtitle paragraph, max ~70ch                    │
//   │                                            [actions...] │
//   └─────────────────────────────────────────────────────────┘
//
// The icon bubble accepts a colour token so every surface can
// flag its identity (security red, infra blue, l1ops purple,
// etc.) — same accent system as the module launcher tiles.
//
// Sits inside .surface-premium so the radial purple wash flows
// behind every hero strip; the strip itself doesn't draw any
// background of its own.
import type { CSSProperties, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

export interface SurfaceHeroProps {
  /** Brand-purple eyebrow text — e.g. "WORKSPACE · APPROVALS". */
  eyebrow: string;
  /** The H1. Keep it short and declarative. */
  title: string;
  /** Optional supporting paragraph below the title (≤2 lines). */
  description?: string;
  /** Icon shown in the tinted bubble on the left. */
  icon: LucideIcon;
  /** CSS variable name (`--color-agent-infra` etc.) or hex — drives
   *  the icon bubble's tint + the eyebrow accent dot. Default is
   *  brand purple. */
  accent?: string;
  /** Right-side action slot (buttons, dropdowns, badges). */
  actions?: ReactNode;
  /** Right-side ABOVE the title — used by ModuleShell for the
   *  agent-banner / pending-count chip pattern. Renders as a small
   *  inline strip beneath the eyebrow on small screens. */
  topRight?: ReactNode;
}

export function SurfaceHero({
  eyebrow, title, description, icon: Icon,
  accent = "var(--brand-violet)",
  actions, topRight,
}: SurfaceHeroProps) {
  return (
    <header className="relative px-6 lg:px-8 pt-7 pb-6 flex items-start gap-4 flex-wrap border-b border-border bg-card/40 backdrop-blur-sm overflow-hidden">
      {/* Soft corner-glow tint on the hero strip — picks up the
          accent colour so each module's header reads as its own
          surface without the colour bathing the whole page. */}
      <div
        aria-hidden
        className="absolute inset-0 pointer-events-none"
        style={{
          background: `radial-gradient(45% 100% at 0% 0%, color-mix(in oklab, ${accent} 10%, transparent) 0%, transparent 70%), radial-gradient(35% 100% at 100% 0%, color-mix(in oklab, var(--brand-fuchsia) 6%, transparent) 0%, transparent 70%)`,
        }}
      />
      {/* Identity icon bubble — solid gradient face when the accent
          can carry it; the gradient ends in fuchsia so the bubble
          reads as part of the brand even when modules carry their
          own identity colour. Drop shadow grounds it. */}
      <span
        className="relative h-11 w-11 rounded-xl flex items-center justify-center shrink-0 text-white shadow-lg"
        style={{
          background: `linear-gradient(135deg, ${accent} 0%, color-mix(in oklab, ${accent} 55%, var(--brand-fuchsia)) 100%)`,
          boxShadow: `0 8px 22px -8px color-mix(in oklab, ${accent} 55%, transparent)`,
        } as CSSProperties}
      >
        <Icon className="h-5 w-5" />
      </span>

      <div className="relative flex-1 min-w-0">
        <div
          className="flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.20em] mb-1.5"
          style={{ color: accent }}
        >
          <span
            aria-hidden
            className="h-1.5 w-1.5 rounded-full"
            style={{ background: accent }}
          />
          {eyebrow}
        </div>
        <h1 className="text-[22px] sm:text-[24px] font-semibold tracking-tight leading-tight">
          {title}
        </h1>
        {description && (
          <p className="mt-1.5 text-[13px] text-muted-foreground leading-relaxed max-w-prose">
            {description}
          </p>
        )}
        {topRight && (
          <div className="mt-3 lg:hidden">
            {topRight}
          </div>
        )}
      </div>

      {(actions || topRight) && (
        <div className="relative flex items-center gap-2 shrink-0">
          {topRight && <div className="hidden lg:block">{topRight}</div>}
          {actions}
        </div>
      )}
    </header>
  );
}
