// Shared empty-state primitive — replaces the ad-hoc "No data yet"
// divs that crept into every module. Two-action footprint (primary +
// secondary) covers the common shape; minimal layout so each module's
// container can decide whether to box it in a Card or render it inline.
//
// Convention:
//   <EmptyState icon={X} title="..." description="..."
//               primaryAction={{ label: "Create", onClick }}
//               secondaryAction={{ label: "Docs", onClick }} />
//
// For navigation actions, consumers wire `onClick: () => navigate(...)`
// at the call site (keeps this component free of router coupling).
//
// Variant `good` flips the iconCircle tint to status-pass — useful for
// "zero findings = healthy" or "all caught up" states where the empty
// state is genuinely positive rather than blocked.
import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Button } from "./button";
import { cn } from "../../lib/utils";

interface EmptyAction {
  label: string;
  onClick: () => void;
  /** Optional leading icon shown to the left of the label. */
  leadingIcon?: LucideIcon;
}

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description?: ReactNode;
  primaryAction?: EmptyAction;
  secondaryAction?: EmptyAction;
  /** "good" = status-pass tint for healthy zero-states; default = purple. */
  variant?: "default" | "good";
  /** Tighter padding for inline use (inside an existing Card). */
  compact?: boolean;
  className?: string;
}

export function EmptyState({
  icon: Icon, title, description, primaryAction, secondaryAction,
  variant = "default", compact = false, className,
}: EmptyStateProps) {
  const tint = variant === "good"
    ? "bg-status-pass/10 text-status-pass"
    : "bg-status-purple/10 text-status-purple";
  return (
    <div
      className={cn(
        "flex flex-col items-center text-center gap-3",
        compact ? "py-6 px-4" : "py-12 px-6",
        className,
      )}
    >
      <div className={cn("h-14 w-14 rounded-full flex items-center justify-center", tint)}>
        <Icon className="h-6 w-6" />
      </div>
      <div className="max-w-md">
        <div className="text-base font-semibold tracking-tight">{title}</div>
        {description && (
          <p className="text-sm text-muted-foreground mt-1.5 leading-relaxed">{description}</p>
        )}
      </div>
      {(primaryAction || secondaryAction) && (
        <div className="flex flex-wrap items-center justify-center gap-2 mt-1">
          {primaryAction && (
            <Button variant="primary" size="sm" onClick={primaryAction.onClick}>
              {primaryAction.leadingIcon && <primaryAction.leadingIcon className="h-3.5 w-3.5" />}
              {primaryAction.label}
            </Button>
          )}
          {secondaryAction && (
            <Button variant="ghost" size="sm" onClick={secondaryAction.onClick}>
              {secondaryAction.leadingIcon && <secondaryAction.leadingIcon className="h-3.5 w-3.5" />}
              {secondaryAction.label}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
