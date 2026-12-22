// Skeleton primitive — the "shape of content, greyed out" affordance
// every premium SaaS uses while the real data loads. Drop one wherever
// a spinner would otherwise live; the user sees a hint of the layout
// instead of a blank pane.
//
// Three building blocks ship here:
//   • <Skeleton />      — a single rounded block with a shimmer
//   • <SkeletonText />  — N rows of varying width (for paragraphs)
//   • <SkeletonRow />   — avatar + two-line block (for list rows /
//                         user-row patterns)
//
// The shimmer animation uses a CSS gradient that sweeps across the
// element; ``prefers-reduced-motion`` mutes it to a static muted
// background. No framer-motion dependency — keeps the bundle small
// and renders before any JS-heavy library has hydrated.
import { cn } from "../../lib/utils";


export interface SkeletonProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Optional shape — defaults to a rounded rect (the workhorse). */
  shape?: "rect" | "circle" | "text";
}


export function Skeleton({
  className, shape = "rect", ...rest
}: SkeletonProps) {
  return (
    <div
      aria-busy
      aria-live="polite"
      className={cn(
        "relative overflow-hidden bg-secondary/60 select-none",
        shape === "circle" ? "rounded-full aspect-square" :
        shape === "text"   ? "rounded h-3"                :
                             "rounded-md",
        "after:absolute after:inset-0 after:-translate-x-full",
        "after:bg-gradient-to-r after:from-transparent after:via-foreground/[0.05] after:to-transparent",
        "after:animate-[shimmer_1.6s_ease-in-out_infinite]",
        "motion-reduce:after:hidden",
        className,
      )}
      {...rest}
    />
  );
}


/** Multi-line text skeleton. Last row is intentionally shorter so the
 *  blocks read as a paragraph at a glance — Microsoft Teams + Linear
 *  both use this exact pattern. */
export function SkeletonText({
  lines = 3, className,
}: { lines?: number; className?: string }) {
  return (
    <div className={cn("space-y-2", className)}>
      {Array.from({ length: lines }).map((_, i) => (
        <Skeleton
          key={i}
          shape="text"
          className={i === lines - 1 ? "w-3/5" : "w-full"}
        />
      ))}
    </div>
  );
}


/** Avatar + two-line list-row skeleton — for project rows, org rows,
 *  ticket rows, member rows, etc. Drop a stack of these inside any
 *  list-shaped component. */
export function SkeletonRow({
  className,
}: { className?: string }) {
  return (
    <div className={cn("flex items-center gap-3", className)}>
      <Skeleton shape="circle" className="h-9 w-9 shrink-0" />
      <div className="flex-1 space-y-1.5">
        <Skeleton shape="text" className="w-2/5" />
        <Skeleton shape="text" className="w-3/4 h-2" />
      </div>
    </div>
  );
}


/** Stat-tile skeleton — used by Command Center while project counts
 *  + activity are loading. Matches the StatTile dimensions so the
 *  layout doesn't shift when real data lands. */
export function SkeletonStatTile() {
  return (
    <div className="rounded-lg border border-border bg-card p-3.5">
      <div className="flex items-start justify-between">
        <div className="flex flex-col leading-tight space-y-2 flex-1">
          <Skeleton shape="text" className="w-1/3" />
          <Skeleton shape="text" className="w-1/2 h-6" />
          <Skeleton shape="text" className="w-2/5 h-2" />
        </div>
        <Skeleton className="h-7 w-7 shrink-0" />
      </div>
    </div>
  );
}


/** Card skeleton — the generic outline used for any tile/card while
 *  its children load. Picks up its parent's padding + border so the
 *  swap to real content is invisible to the user's eye. */
export function SkeletonCard({
  className, lines = 3,
}: { className?: string; lines?: number }) {
  return (
    <div className={cn("rounded-xl border border-border bg-card p-5 space-y-3", className)}>
      <Skeleton shape="text" className="w-1/4" />
      <SkeletonText lines={lines} />
    </div>
  );
}
