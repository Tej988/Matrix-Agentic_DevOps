import * as React from "react";
import { CheckCircle2, AlertTriangle, Info, X } from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import { cn } from "../../lib/utils";

type ToastKind = "success" | "info" | "error";

interface Toast {
  id: string;
  kind: ToastKind;
  title: string;
  body?: string;
  /** Optional action label (e.g., "Open"). */
  action?: { label: string; onClick: () => void };
}

interface ToastContextValue {
  push: (toast: Omit<Toast, "id">) => void;
}

const ToastContext = React.createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = React.useState<Toast[]>([]);

  const push = React.useCallback((t: Omit<Toast, "id">) => {
    const id = Math.random().toString(36).slice(2);
    setToasts((arr) => [...arr, { id, ...t }]);
    setTimeout(() => setToasts((arr) => arr.filter((x) => x.id !== id)), 4200);
  }, []);

  return (
    <ToastContext.Provider value={{ push }}>
      {children}
      {/* Toast stack — top-right; framer-motion's AnimatePresence + the
          `layout` prop on each item make the stack reorder smoothly
          (departing toasts fade up; remaining ones glide into place
          instead of jumping). */}
      <div className="fixed top-16 right-4 z-50 flex flex-col gap-2 max-w-sm pointer-events-none">
        <AnimatePresence initial={false}>
          {toasts.map((t) => (
            <ToastItem key={t.id} toast={t} onClose={() => setToasts((arr) => arr.filter((x) => x.id !== t.id))} />
          ))}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = React.useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside <ToastProvider>");
  return ctx;
}

// 2026-06-25: switched from opacity-tinted backgrounds (`bg-status-pass/8`)
// to a solid card surface + accent left-bar + accent-colored icon. The
// old design let the page bleed through the toast — visible especially
// over aurora gradients and the brand wordmark. Solid `bg-card` keeps
// content readable on every page, the left bar + icon carry the kind
// signal instead of a translucent fill.
const KIND_META = {
  success: { accent: "var(--brand-emerald)",  icon: CheckCircle2 },
  info:    { accent: "var(--brand-indigo)",   icon: Info },
  error:   { accent: "var(--brand-fuchsia)",  icon: AlertTriangle },
};

function ToastItem({ toast, onClose }: { toast: Toast; onClose: () => void }) {
  const meta = KIND_META[toast.kind];
  const Icon = meta.icon;
  return (
    <motion.div
      layout
      initial={{ opacity: 0, x: 24, scale: 0.96 }}
      animate={{ opacity: 1, x: 0, scale: 1 }}
      exit={{ opacity: 0, y: -8, scale: 0.97 }}
      transition={{ type: "spring", stiffness: 380, damping: 30, mass: 0.7 }}
      className="relative overflow-hidden rounded-lg border border-border bg-card shadow-xl p-3 pl-3.5 pointer-events-auto flex items-start gap-3"
      style={{
        // Solid card surface; the kind signal is the left accent bar.
        // Adding a soft corner-glow in the accent so the toast still
        // reads as the matching kind without bleeding the page through.
        boxShadow: `0 12px 28px -8px color-mix(in oklab, ${meta.accent} 18%, rgba(0,0,0,0.25))`,
      }}
    >
      <span
        aria-hidden
        className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r"
        style={{ background: meta.accent }}
      />
      <span
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md ring-1 mt-0.5"
        style={{
          background: `color-mix(in oklab, ${meta.accent} 14%, transparent)`,
          color: meta.accent,
          borderColor: `color-mix(in oklab, ${meta.accent} 24%, transparent)`,
        }}
      >
        <Icon className="h-3.5 w-3.5" />
      </span>
      <div className="flex-1 min-w-0">
        <div className="text-sm font-semibold leading-tight">{toast.title}</div>
        {toast.body && <div className="text-xs text-muted-foreground mt-0.5 leading-snug">{toast.body}</div>}
        {toast.action && (
          <button
            onClick={toast.action.onClick}
            className="text-xs font-medium mt-1 cursor-pointer hover:underline"
            style={{ color: meta.accent }}
          >
            {toast.action.label}
          </button>
        )}
      </div>
      <button
        onClick={onClose}
        className="text-muted-foreground hover:text-foreground shrink-0 cursor-pointer transition-colors duration-100"
        aria-label="Dismiss"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </motion.div>
  );
}
