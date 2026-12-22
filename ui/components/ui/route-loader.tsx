// Top-of-viewport route-transition progress bar — the affordance
// GitHub, Vercel, and Linear use to signal "we're loading something
// across navigation." Three pixels tall, brand-gradient, slides
// across the full width while loading is true.
//
// Usage:
//   <RouteLoader active={isPending} />
//
// The component renders nothing when ``active`` is false, so it's
// safe to mount at the app shell and drive from a global state
// (route-change pending, top-level fetch, anything).
import { motion, useReducedMotion, AnimatePresence } from "framer-motion";


export function RouteLoader({ active }: { active: boolean }) {
  const reduced = useReducedMotion();
  return (
    <AnimatePresence>
      {active && (
        <motion.div
          // Lives ABOVE everything — z-50 sits over the topbar but
          // under modal dialogs (which are typically z-50+). The
          // ``fixed`` placement means a long-running load doesn't
          // shift the layout below it.
          initial={reduced ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={reduced ? undefined : { opacity: 0 }}
          transition={{ duration: 0.15 }}
          className="fixed top-0 left-0 right-0 h-[3px] z-[60] pointer-events-none overflow-hidden bg-status-purple/10"
          role="progressbar"
          aria-label="Loading"
          aria-busy="true"
        >
          <div
            className="h-full w-1/3 animate-route-loader bg-gradient-to-r from-fuchsia-500 via-violet-500 to-indigo-500"
          />
        </motion.div>
      )}
    </AnimatePresence>
  );
}
