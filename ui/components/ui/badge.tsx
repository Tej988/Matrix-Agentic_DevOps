import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../../lib/utils";

const badgeVariants = cva(
  "inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium transition-colors",
  {
    variants: {
      variant: {
        default: "border-transparent bg-secondary text-secondary-foreground",
        outline: "border-border text-foreground",
        pass: "border-transparent bg-status-pass/15 text-status-pass",
        fail: "border-transparent bg-status-fail/15 text-status-fail",
        warning: "border-transparent bg-status-warning/15 text-status-warning",
        info: "border-transparent bg-status-info/15 text-status-info",
        purple: "border-transparent bg-status-purple/15 text-status-purple",
        suggest: "border-transparent bg-mode-suggest/15 text-mode-suggest",
        approve: "border-transparent bg-mode-approve/15 text-mode-approve",
        apply: "border-transparent bg-mode-apply/15 text-mode-apply",
        t0: "border-transparent bg-tier-t0/15 text-tier-t0",
        t1: "border-transparent bg-tier-t1/15 text-tier-t1",
        t2: "border-transparent bg-tier-t2/15 text-tier-t2",
        t3: "border-transparent bg-tier-t3/15 text-tier-t3",
        t4: "border-transparent bg-tier-t4/15 text-tier-t4",
      },
    },
    defaultVariants: { variant: "default" },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <div className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export const tierVariant = (tier: string): BadgeProps["variant"] =>
  ({ T0: "t0", T1: "t1", T2: "t2", T3: "t3", T4: "t4" } as const)[tier as "T0"] ?? "default";

export const modeVariant = (mode: string): BadgeProps["variant"] =>
  ({ suggest: "suggest", approve: "approve", apply: "apply" } as const)[mode as "suggest"] ?? "default";
