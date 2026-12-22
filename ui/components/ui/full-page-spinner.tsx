// Branded full-page splash — used when the app is genuinely between
// states for >300ms (hard reload, route code-split, first paint
// before localStorage hydration). Reuses the Logo brand mark so the
// surface stays cohesive across login → org-select → app.
//
// Renders a centred logo + an indeterminate progress arc + a short
// label the caller can override ("Signing you in" / "Loading your
// workspace" / "Preparing the canvas").
//
// Visual vocabulary intentionally lighter than the LoginPage hero —
// this is a transient state, not a destination.
import { motion, useReducedMotion } from "framer-motion";
import { Loader2 } from "lucide-react";

import { LogoGlyph } from "../../features/auth/Logo";


export interface FullPageSpinnerProps {
  /** Short label shown under the spinner. Default: "Loading…" */
  label?: string;
  /** Optional sub-label for additional context. */
  sublabel?: string;
}


export function FullPageSpinner({
  label = "Loading…",
  sublabel,
}: FullPageSpinnerProps) {
  const reduced = useReducedMotion();
  return (
    <div className="fixed inset-0 flex items-center justify-center bg-background z-[100] select-none">
      <motion.div
        initial={reduced ? false : { opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3, ease: [0.4, 0, 0.2, 1] }}
        className="flex flex-col items-center gap-5"
      >
        <motion.div
          animate={reduced ? undefined : { scale: [1, 1.04, 1] }}
          transition={reduced ? undefined : { duration: 2.4, repeat: Infinity, ease: "easeInOut" }}
          className="inline-flex"
        >
          <LogoGlyph size={48} />
        </motion.div>
        <div className="flex items-center gap-2 text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span className="text-sm font-medium">{label}</span>
        </div>
        {sublabel && (
          <p className="text-[12px] text-muted-foreground/70 max-w-xs text-center">
            {sublabel}
          </p>
        )}
      </motion.div>
    </div>
  );
}
