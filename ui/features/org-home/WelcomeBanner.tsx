// First-run welcome banner shown at the top of OrgHome.
//
// Two states:
//   • Tour not seen → "Take the 60-second tour" primary CTA. Dispatches
//     the `matrix:start-tour` event the shell listens for, so the
//     existing Tour overlay (mounted in OrgShell) opens with no
//     prop-drilling.
//   • Dismissed → never shown again (sentinel in localStorage). Doesn't
//     re-trigger on a reload even if the user finishes the tour
//     because dismissal and completion both write the same tour-seen
//     key on the Tour primitive.
//
// Visual: hero-gradient card with two CTAs. Uses the global
// bg-hero-gradient utility from index.css.
import { useState } from "react";
import { Sparkles, X, ArrowRight, Command, Keyboard } from "lucide-react";
import { Button } from "../../components/ui/button";
import { hasSeenTour, markTourSeen } from "../../components/ui/tour";

const DISMISS_KEY = "matrix.welcome.dismissed.v1";

export function WelcomeBanner() {
  // Initial render decides visibility — once dismissed (this session OR
  // a previous one), stay hidden. We don't subscribe to storage events
  // because the only writer is this component.
  const [visible, setVisible] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    if (hasSeenTour()) return false;
    if (localStorage.getItem(DISMISS_KEY) === "1") return false;
    return true;
  });

  if (!visible) return null;

  const startTour = () => {
    // Fire a custom event that OrgShell listens for — keeps Tour state
    // owned by the shell while letting any child trigger it.
    window.dispatchEvent(new CustomEvent("matrix:start-tour"));
    setVisible(false);
  };

  const dismiss = () => {
    try { localStorage.setItem(DISMISS_KEY, "1"); } catch { /* non-fatal */ }
    // Also mark the tour as seen so the auto-launcher doesn't fire on
    // the next mount — explicit dismissal means "I've got this."
    markTourSeen();
    setVisible(false);
  };

  return (
    <div className="relative rounded-xl border border-border bg-hero-gradient p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center gap-4">
      <div className="h-11 w-11 rounded-md bg-status-purple/15 text-status-purple flex items-center justify-center shrink-0">
        <Sparkles className="h-5 w-5" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="text-base font-semibold tracking-tight">Welcome to MATRIX</div>
        <p className="text-sm text-muted-foreground mt-1 leading-relaxed">
          Two sample projects are pre-loaded so you can explore without a
          blank canvas. A 60-second tour points out where each capability
          lives — architecture, cloud assessment, knowledge.
        </p>
        {/* Cross-cutting keybind discoverability — surfacing ⌘K and `?`
            here turns the welcome moment into the discovery moment.
            Cheap one-line teaching that drops the "I didn't know that
            existed" floor. */}
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <kbd className="font-mono px-1 rounded border border-border bg-card inline-flex items-center gap-0.5"><Command className="h-2.5 w-2.5" /> K</kbd> search anything
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className="font-mono px-1 rounded border border-border bg-card"><Keyboard className="h-2.5 w-2.5 inline-block" /> ?</kbd> keyboard shortcuts
          </span>
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <Button size="sm" onClick={startTour} className="whitespace-nowrap">
          Take the tour <ArrowRight className="h-3.5 w-3.5" />
        </Button>
        <Button size="sm" variant="ghost" onClick={dismiss}>Skip</Button>
      </div>
      <button
        onClick={dismiss}
        className="absolute top-2 right-2 text-muted-foreground hover:text-foreground"
        aria-label="Dismiss"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
