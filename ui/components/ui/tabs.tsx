import * as React from "react";
import { cn } from "../../lib/utils";

interface Tab {
  id: string;
  label: React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  hint?: string;
}

interface TabsProps {
  tabs: Tab[];
  value: string;
  onChange: (id: string) => void;
  className?: string;
}

export function Tabs({ tabs, value, onChange, className }: TabsProps) {
  return (
    <div className={cn("border-b border-border flex gap-1 overflow-x-auto", className)}>
      {tabs.map((t) => {
        const active = t.id === value;
        return (
          <button
            key={t.id}
            onClick={() => onChange(t.id)}
            title={t.hint}
            className={cn(
              "flex items-center gap-2 px-4 py-2.5 text-sm font-medium whitespace-nowrap border-b-2 transition-colors -mb-px",
              active
                ? "border-foreground text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            )}
          >
            {t.icon && <t.icon className="h-4 w-4" />}
            {t.label}
          </button>
        );
      })}
    </div>
  );
}

interface PillTabsProps extends TabsProps {}

export function PillTabs({ tabs, value, onChange, className }: PillTabsProps) {
  return (
    <div className={cn("inline-flex rounded-md bg-secondary p-0.5 gap-0.5", className)}>
      {tabs.map((t) => {
        const active = t.id === value;
        return (
          <button
            key={t.id}
            onClick={() => onChange(t.id)}
            className={cn(
              "px-3 py-1 text-xs font-medium rounded transition-colors",
              active
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}
