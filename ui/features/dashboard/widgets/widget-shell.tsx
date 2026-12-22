// Tiny shared shell for every dashboard widget: title bar with optional
// badge, padded body. Keeps the widget grid visually consistent without
// forcing each widget to repeat the card chrome.
//
// Hide / reorder controls live on the outer wrapper in Dashboard.tsx
// (they appear on hover, grouped with the move-up/move-down chevrons)
// so this shell stays minimal — pure presentation, no store coupling.
import type { WidgetId } from "../dashboard-store";

export function WidgetShell({
  title, subtitle, icon: Icon, badge, children, className = "",
}: {
  id?: WidgetId;
  title: string;
  subtitle?: string;
  icon?: React.ComponentType<{ className?: string }>;
  badge?: string | number;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`rounded-xl border border-border bg-card p-4 flex flex-col ${className}`}>
      <div className="flex items-start gap-2 mb-3">
        {Icon && (
          <span className="h-7 w-7 rounded-md bg-status-purple/15 text-status-purple flex items-center justify-center shrink-0">
            <Icon className="h-3.5 w-3.5" />
          </span>
        )}
        <div className="flex-1 min-w-0 pr-16">
          <div className="text-sm font-semibold truncate">{title}</div>
          {subtitle && <div className="text-[10px] text-muted-foreground truncate mt-0.5">{subtitle}</div>}
        </div>
        {badge != null && (
          <span className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded bg-secondary text-muted-foreground tabular-nums">
            {badge}
          </span>
        )}
      </div>
      <div className="flex-1 min-h-0">{children}</div>
    </div>
  );
}
