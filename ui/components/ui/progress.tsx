import * as React from "react";
import { cn } from "../../lib/utils";

interface ProgressProps extends React.HTMLAttributes<HTMLDivElement> {
  value: number; // 0..100
  variant?: "default" | "info" | "pass" | "warning";
}

export function Progress({ value, variant = "default", className, ...props }: ProgressProps) {
  const colorClass = {
    default: "bg-primary",
    info: "bg-status-info",
    pass: "bg-status-pass",
    warning: "bg-status-warning",
  }[variant];

  return (
    <div className={cn("h-2 w-full overflow-hidden rounded-full bg-secondary", className)} {...props}>
      <div
        className={cn("h-full transition-all duration-500", colorClass)}
        style={{ width: `${Math.min(100, Math.max(0, value))}%` }}
      />
    </div>
  );
}
