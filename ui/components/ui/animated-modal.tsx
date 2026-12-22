// Shared modal animation wrapper — wraps the backdrop + panel in
// framer-motion's AnimatePresence so dialogs spring in / fade out
// instead of teleporting.
//
// API matches what every modal in MATRIX uses today:
//   <AnimatedModal open onClose={...}>
//     ...your modal panel markup, including the `bg-card` card...
//   </AnimatedModal>
//
// AnimatedModal handles the fixed-overlay backdrop + outside-click
// dismiss + escape-key dismiss. Callers focus on their content.
//
// Animation values match the Linear/Vercel feel from the approved
// plan: backdrop fade 200ms, panel slide+scale 220ms ease-snap on
// enter; exit reverses faster (180ms).
import { useEffect, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";

interface AnimatedModalProps {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  /** When false, clicks on the backdrop don't dismiss (useful for
   *  destructive flows). Defaults to true. */
  dismissOnBackdrop?: boolean;
  /** Center alignment by default. Set `align="bottom"` for sheets
   *  that anchor to the bottom of the viewport (e.g. command palette). */
  align?: "center" | "bottom";
}

export function AnimatedModal({ open, onClose, children, dismissOnBackdrop = true, align = "center" }: AnimatedModalProps) {
  // Escape-key dismiss — every modal in the app should support this
  // by default; AnimatedModal makes it automatic.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className={`fixed inset-0 z-40 flex p-6 ${align === "center" ? "items-center justify-center" : "items-end justify-center"}`}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18, ease: [0.4, 0, 0.2, 1] }}
          onClick={() => dismissOnBackdrop && onClose()}
        >
          {/* Backdrop — separate node so the panel can fade in/out
              with its own transform while the backdrop just fades. */}
          <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" aria-hidden="true" />
          {/* Panel — springs in from below with a tiny scale. Click
              swallowed so background-dismiss doesn't fire on inside-
              clicks. */}
          <motion.div
            className="relative w-full max-w-xl"
            initial={{ opacity: 0, y: 12, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.98 }}
            transition={{ duration: 0.22, ease: [0.4, 0, 0.2, 1] }}
            onClick={(e) => e.stopPropagation()}
          >
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Side-anchored slide-in panel — used by drawers (entity detail,
 *  notifications inbox). Slides in from the right by default. */
export function AnimatedDrawer({
  open, onClose, children, side = "right", width = "420px",
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  side?: "right" | "left";
  /** Any valid CSS width — defaults to the existing drawer footprint. */
  width?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const fromX = side === "right" ? "100%" : "-100%";

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-40 flex"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18, ease: [0.4, 0, 0.2, 1] }}
          onClick={onClose}
        >
          <div className="absolute inset-0 bg-black/30 backdrop-blur-[2px]" aria-hidden="true" />
          <motion.div
            className={`absolute top-0 bottom-0 ${side === "right" ? "right-0" : "left-0"} bg-card border-l border-border shadow-2xl`}
            style={{ width }}
            initial={{ x: fromX }}
            animate={{ x: 0 }}
            exit={{ x: fromX }}
            transition={{ duration: 0.22, ease: [0.4, 0, 0.2, 1] }}
            onClick={(e) => e.stopPropagation()}
          >
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
