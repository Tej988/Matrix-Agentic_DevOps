import * as React from "react";
import { Info } from "lucide-react";
import { cn } from "../../lib/utils";

interface InfoTooltipProps {
  /** Short title shown bold at the top of the popover. */
  title?: string;
  /** Longer explanation. */
  children: React.ReactNode;
  /** Optional link displayed at the bottom. */
  learnMoreHref?: string;
  /** Where to anchor the popover. */
  side?: "top" | "right" | "bottom" | "left";
  /** Tailwind class for the icon. */
  iconClassName?: string;
  className?: string;
}

/**
 * Lightweight tooltip / popover triggered by an "i" icon.
 *
 * No external dep — uses native focus/hover. Click the icon to lock-open
 * (helps on touch + keyboard); hover-open for desktop pointer.
 */
export function InfoTooltip({
  title, children, learnMoreHref, side = "top", iconClassName, className,
}: InfoTooltipProps) {
  const [pinned, setPinned] = React.useState(false);
  const [hovered, setHovered] = React.useState(false);
  const open = pinned || hovered;
  const ref = React.useRef<HTMLDivElement>(null);

  // Click-outside to close pinned state
  React.useEffect(() => {
    if (!pinned) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setPinned(false);
    };
    window.addEventListener("mousedown", handler);
    return () => window.removeEventListener("mousedown", handler);
  }, [pinned]);

  const positionClass = {
    top: "bottom-full left-1/2 -translate-x-1/2 mb-2",
    right: "left-full top-1/2 -translate-y-1/2 ml-2",
    bottom: "top-full left-1/2 -translate-x-1/2 mt-2",
    left: "right-full top-1/2 -translate-y-1/2 mr-2",
  }[side];

  return (
    <span
      ref={ref}
      className={cn("relative inline-flex items-center align-middle", className)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setPinned((p) => !p); }}
        className={cn(
          "inline-flex items-center justify-center rounded-full transition-colors",
          "h-3.5 w-3.5 text-muted-foreground hover:text-foreground focus:outline-none focus:ring-1 focus:ring-ring",
          open && "text-foreground",
          iconClassName
        )}
        aria-label={typeof title === "string" ? title : "More info"}
      >
        <Info className="h-3.5 w-3.5" />
      </button>

      {open && (
        <span
          role="tooltip"
          className={cn(
            "absolute z-50 w-72 max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-popover text-popover-foreground shadow-lg p-3 text-left",
            "animate-in fade-in-0 zoom-in-95 duration-150",
            positionClass
          )}
          // prevent the parent's onMouseLeave from firing while hovering the popover
          onMouseEnter={() => setHovered(true)}
        >
          {title && <div className="text-sm font-semibold mb-1">{title}</div>}
          <div className="text-xs text-muted-foreground leading-relaxed">{children}</div>
          {learnMoreHref && (
            <a
              href={learnMoreHref}
              className="text-xs text-status-info hover:underline mt-2 inline-block"
              onClick={(e) => e.stopPropagation()}
            >
              Learn more →
            </a>
          )}
        </span>
      )}
    </span>
  );
}
