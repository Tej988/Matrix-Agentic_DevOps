// Inbox popover rendered from the Topbar Bell. Reads from the persistent
// notifications-store; clicking the bell toggles, clicking a notification marks
// it read + navigates to its link (if any). Filterable by channel chip.
import { useMemo, useRef, useState, useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import { Inbox, CheckCheck, Trash2, X, BellOff } from "lucide-react";
import {
  useNotifications, markRead, markAllRead, removeNotification, clearAll,
  relativeTs, CHANNEL_META, type NotificationChannel,
} from "./notifications-store";
import { EmptyState } from "../../components/ui/empty-state";

export function NotificationsPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { items } = useNotifications();
  const navigate = useNavigate();
  const [filter, setFilter] = useState<NotificationChannel | "all">("all");
  const ref = useRef<HTMLDivElement>(null);

  // Close on click-outside.
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    // Defer so the click that opened the panel doesn't immediately close it.
    const t = setTimeout(() => document.addEventListener("mousedown", onDoc), 0);
    return () => { clearTimeout(t); document.removeEventListener("mousedown", onDoc); };
  }, [open, onClose]);

  const channels = useMemo(() => {
    const cs = new Set<NotificationChannel>();
    items.forEach((n) => cs.add(n.channel));
    return Array.from(cs);
  }, [items]);

  const filtered = filter === "all" ? items : items.filter((n) => n.channel === filter);

  return (
    <AnimatePresence>
      {open && (
    <motion.div
      ref={ref}
      className="absolute right-0 top-12 z-50 w-96 max-h-[32rem] rounded-md border border-border bg-card shadow-xl flex flex-col origin-top-right"
      initial={{ opacity: 0, y: -6, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -4, scale: 0.98 }}
      transition={{ duration: 0.18, ease: [0.4, 0, 0.2, 1] }}
    >
      <div className="flex items-center justify-between px-3 py-2 border-b border-border shrink-0">
        <div className="flex items-center gap-2">
          <Inbox className="h-4 w-4 text-status-purple" />
          <span className="text-sm font-semibold">Notifications</span>
        </div>
        <div className="flex items-center gap-0.5">
          <button onClick={markAllRead} title="Mark all read" className="p-1.5 rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"><CheckCheck className="h-3.5 w-3.5" /></button>
          <button onClick={clearAll} title="Clear all" className="p-1.5 rounded-md text-muted-foreground hover:bg-secondary hover:text-destructive"><Trash2 className="h-3.5 w-3.5" /></button>
          <button onClick={onClose} title="Close" className="p-1.5 rounded-md text-muted-foreground hover:bg-secondary"><X className="h-3.5 w-3.5" /></button>
        </div>
      </div>
      {channels.length > 0 && (
        <div className="flex items-center gap-1 px-3 py-2 border-b border-border shrink-0 overflow-x-auto">
          <Chip active={filter === "all"} onClick={() => setFilter("all")}>All</Chip>
          {channels.map((c) => (
            <Chip key={c} active={filter === c} onClick={() => setFilter(c)}>{CHANNEL_META[c].label}</Chip>
          ))}
        </div>
      )}
      <div className="flex-1 overflow-y-auto">
        {filtered.length === 0 ? (
          <EmptyState
            icon={BellOff}
            title={items.length === 0 ? "You're all caught up" : "No notifications in this channel"}
            description={items.length === 0 ? "We'll ping here when an AI agent finishes, a finding lands, or a deploy completes." : undefined}
            variant={items.length === 0 ? "good" : "default"}
            compact
          />
        ) : (
          <ul className="divide-y divide-border">
            {filtered.map((n) => (
              <li key={n.id} className={`px-3 py-2.5 hover:bg-accent/40 transition-colors ${n.read ? "" : "bg-status-purple/5"}`}>
                <button
                  onClick={() => { if (!n.read) markRead(n.id); if (n.link) { navigate(n.link); onClose(); } }}
                  className="w-full text-left"
                >
                  <div className="flex items-start gap-2">
                    <span className={`mt-1 h-1.5 w-1.5 rounded-full shrink-0 ${n.read ? "bg-transparent" : "bg-status-purple"}`} />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider">
                        <span className={CHANNEL_META[n.channel].color}>{CHANNEL_META[n.channel].label}</span>
                        <span className="text-muted-foreground">· {relativeTs(n.ts)}</span>
                      </div>
                      <div className="text-sm font-medium truncate">{n.title}</div>
                      {n.body && <div className="text-xs text-muted-foreground mt-0.5 line-clamp-2">{n.body}</div>}
                    </div>
                    <button
                      onClick={(e) => { e.stopPropagation(); removeNotification(n.id); }}
                      className="p-1 rounded text-muted-foreground hover:text-destructive shrink-0 opacity-0 group-hover:opacity-100"
                      title="Dismiss"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="px-3 py-2 border-t border-border shrink-0 text-[10px] text-muted-foreground flex items-center justify-between">
        <span>{items.length} notification{items.length === 1 ? "" : "s"}</span>
        <Link to="/settings" onClick={onClose} className="hover:text-foreground">Notification preferences</Link>
      </div>
    </motion.div>
      )}
    </AnimatePresence>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={`text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-md whitespace-nowrap transition-colors ${active ? "bg-status-purple/15 text-status-purple" : "bg-secondary text-muted-foreground hover:text-foreground"}`}
    >
      {children}
    </button>
  );
}
