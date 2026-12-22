import * as React from "react";
import { cn } from "../../lib/utils";

interface PageHeaderProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}

export function PageHeader({ title, description, actions, className }: PageHeaderProps) {
  return (
    <div className={cn("flex items-start justify-between gap-4 pb-6 border-b border-border", className)}>
      <div className="flex flex-col gap-1.5 min-w-0">
        <h1 className="text-2xl font-semibold tracking-tight flex items-center gap-2 flex-wrap">{title}</h1>
        {description && <p className="text-sm text-muted-foreground max-w-2xl">{description}</p>}
      </div>
      {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
    </div>
  );
}

export function PageContainer({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn("flex flex-col gap-6 p-8 max-w-7xl mx-auto", className)}>{children}</div>;
}

export function StatCard({
  label,
  value,
  delta,
  positive = true,
  hint,
}: {
  label: React.ReactNode;
  value: React.ReactNode;
  delta?: React.ReactNode;
  positive?: boolean;
  hint?: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-border bg-card p-4 flex flex-col gap-1">
      <div className="text-xs text-muted-foreground uppercase tracking-wider">{label}</div>
      <div className="text-2xl font-semibold tabular-nums">{value}</div>
      {delta && (
        <div className={cn("text-xs", positive ? "text-status-pass" : "text-status-fail")}>
          {delta}
        </div>
      )}
      {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}
