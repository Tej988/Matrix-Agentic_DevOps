import * as React from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ArrowLeft, ArrowRight, X, Sparkles, Check } from "lucide-react";
import { cn } from "../../lib/utils";

export interface TourStep {
  id: string;
  /** Heading shown bold. */
  title: string;
  /** Body content (string or JSX). */
  body: React.ReactNode;
  /** Optional CSS selector to highlight. If absent the card is centered. */
  target?: string;
  /** Where to anchor the card relative to the target. */
  side?: "top" | "bottom" | "left" | "right";
  /** Optional route to navigate to before this step shows. */
  navigate?: string;
  /** Optional emoji / lucide-icon name shown in the header. */
  emoji?: string;
}

interface TourProps {
  steps: TourStep[];
  open: boolean;
  onClose: () => void;
  /** Fired when user reaches the end and clicks Done. */
  onComplete?: () => void;
}

const STORAGE_KEY = "matrix-mado-tour-seen";

export function hasSeenTour() {
  if (typeof window === "undefined") return false;
  return window.localStorage.getItem(STORAGE_KEY) === "1";
}

export function markTourSeen() {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(STORAGE_KEY, "1");
}

export function clearTourSeen() {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(STORAGE_KEY);
}

/**
 * Lightweight in-app tour. No external deps.
 *
 * Each step can optionally:
 *  - navigate to a route before showing
 *  - target a CSS selector (the element gets a glow ring; the card positions next to it)
 *  - omit target (the card centers as a modal)
 */
export function Tour({ steps, open, onClose, onComplete }: TourProps) {
  const [idx, setIdx] = React.useState(0);
  const [rect, setRect] = React.useState<DOMRect | null>(null);
  const navigate = useNavigate();
  const location = useLocation();

  const step = steps[idx];

  // Navigate when a step requests it
  React.useEffect(() => {
    if (!open || !step) return;
    if (step.navigate && location.pathname !== step.navigate) {
      navigate(step.navigate);
    }
  }, [open, step, navigate, location.pathname]);

  // Compute target rect (with a small re-poll until found, since route navigation may not be instant)
  React.useEffect(() => {
    if (!open || !step) {
      setRect(null);
      return;
    }
    if (!step.target) {
      setRect(null);
      return;
    }
    let cancelled = false;
    let attempts = 0;
    const tryFind = () => {
      if (cancelled) return;
      const el = document.querySelector(step.target!) as HTMLElement | null;
      if (el) {
        setRect(el.getBoundingClientRect());
        // scroll into view if needed
        const r = el.getBoundingClientRect();
        if (r.top < 0 || r.bottom > window.innerHeight) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      } else if (attempts < 25) {
        attempts++;
        setTimeout(tryFind, 80);
      } else {
        setRect(null);
      }
    };
    tryFind();

    const onResize = () => {
      const el = document.querySelector(step.target!) as HTMLElement | null;
      if (el) setRect(el.getBoundingClientRect());
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onResize, true);
    return () => {
      cancelled = true;
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onResize, true);
    };
  }, [open, step, location.pathname]);

  // Keyboard handling. Escape closes + marks the tour as seen so an
  // auto-launched tour doesn't re-pop on the next session — a dismissal
  // gesture is a "yes, I've got this" signal exactly like the Skip
  // button or pressing Done at the end.
  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { markTourSeen(); onClose(); }
      if (e.key === "ArrowRight") setIdx((i) => Math.min(steps.length - 1, i + 1));
      if (e.key === "ArrowLeft") setIdx((i) => Math.max(0, i - 1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, steps.length, onClose]);

  if (!open || !step) return null;

  const isLast = idx === steps.length - 1;
  const isFirst = idx === 0;

  const finish = () => {
    markTourSeen();
    onComplete?.();
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[60] pointer-events-none">
      {/* Backdrop. Pointer events on so click outside the card doesn't accidentally interact with the underlying app. */}
      <div className="absolute inset-0 bg-foreground/40 backdrop-blur-[2px] pointer-events-auto" onClick={(e) => e.stopPropagation()} />

      {/* Highlight ring around the target */}
      {rect && (
        <div
          aria-hidden
          className="absolute rounded-lg pointer-events-none transition-all duration-300"
          style={{
            top: rect.top - 6,
            left: rect.left - 6,
            width: rect.width + 12,
            height: rect.height + 12,
            boxShadow: "0 0 0 4px var(--color-status-info), 0 0 0 9999px rgba(0,0,0,0.45)",
            borderRadius: 12,
          }}
        />
      )}

      {/* Card */}
      <TourCard
        step={step}
        rect={rect}
        idx={idx}
        total={steps.length}
        isFirst={isFirst}
        isLast={isLast}
        onPrev={() => setIdx((i) => Math.max(0, i - 1))}
        onNext={() => setIdx((i) => Math.min(steps.length - 1, i + 1))}
        onFinish={finish}
        onSkip={() => { markTourSeen(); onClose(); }}
      />
    </div>
  );
}

function TourCard({
  step, rect, idx, total, isFirst, isLast, onPrev, onNext, onFinish, onSkip,
}: {
  step: TourStep;
  rect: DOMRect | null;
  idx: number;
  total: number;
  isFirst: boolean;
  isLast: boolean;
  onPrev: () => void;
  onNext: () => void;
  onFinish: () => void;
  onSkip: () => void;
}) {
  const placement = computePlacement(rect, step.side);

  return (
    <div
      className={cn(
        "absolute pointer-events-auto rounded-xl border border-border bg-card shadow-2xl w-[420px] max-w-[calc(100vw-2rem)] p-5",
        "animate-in fade-in-0 zoom-in-95 duration-200"
      )}
      style={placement}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <div className="h-8 w-8 rounded-md bg-status-purple/15 flex items-center justify-center text-status-purple shrink-0">
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
              {idx + 1} / {total} · Quick tour
            </div>
            <div className="text-base font-semibold leading-tight truncate">{step.title}</div>
          </div>
        </div>
        <button onClick={onSkip} className="text-muted-foreground hover:text-foreground shrink-0" aria-label="Skip tour">
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="mt-3 text-sm leading-relaxed text-foreground/90">{step.body}</div>

      {/* Progress dots */}
      <div className="flex items-center justify-center gap-1 mt-4">
        {Array.from({ length: total }).map((_, i) => (
          <span
            key={i}
            className={cn(
              "rounded-full transition-all",
              i === idx ? "h-1.5 w-6 bg-status-info" : i < idx ? "h-1.5 w-1.5 bg-foreground/50" : "h-1.5 w-1.5 bg-border"
            )}
          />
        ))}
      </div>

      <div className="flex items-center justify-between mt-4 pt-3 border-t border-border">
        <button onClick={onSkip} className="text-xs text-muted-foreground hover:text-foreground">
          Skip tour
        </button>
        <div className="flex items-center gap-2">
          <button
            onClick={onPrev}
            disabled={isFirst}
            className="text-xs inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-border hover:bg-accent disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <ArrowLeft className="h-3 w-3" /> Back
          </button>
          {isLast ? (
            <button
              onClick={onFinish}
              className="text-xs inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-primary text-primary-foreground hover:opacity-90 font-medium"
            >
              <Check className="h-3 w-3" /> Done
            </button>
          ) : (
            <button
              onClick={onNext}
              className="text-xs inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-primary text-primary-foreground hover:opacity-90 font-medium"
            >
              Next <ArrowRight className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function computePlacement(rect: DOMRect | null, side?: "top" | "bottom" | "left" | "right") {
  // No target → center modal
  if (!rect) {
    return {
      top: "50%",
      left: "50%",
      transform: "translate(-50%, -50%)",
    } as React.CSSProperties;
  }

  const margin = 14;
  const cardW = 420;
  const cardH = 220; // approx
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  // Default side: pick whichever has the most room
  let chosen = side;
  if (!chosen) {
    const room: Record<"top" | "bottom" | "left" | "right", number> = {
      top: rect.top,
      bottom: vh - rect.bottom,
      left: rect.left,
      right: vw - rect.right,
    };
    const sides: ("top" | "bottom" | "left" | "right")[] = ["bottom", "right", "top", "left"];
    chosen = sides.sort((a, b) => room[b] - room[a])[0];
  }

  switch (chosen) {
    case "top": {
      const top = Math.max(margin, rect.top - cardH - margin);
      const left = Math.min(Math.max(margin, rect.left + rect.width / 2 - cardW / 2), vw - cardW - margin);
      return { top, left } as React.CSSProperties;
    }
    case "bottom": {
      const top = Math.min(rect.bottom + margin, vh - cardH - margin);
      const left = Math.min(Math.max(margin, rect.left + rect.width / 2 - cardW / 2), vw - cardW - margin);
      return { top, left } as React.CSSProperties;
    }
    case "left": {
      const top = Math.min(Math.max(margin, rect.top + rect.height / 2 - cardH / 2), vh - cardH - margin);
      const left = Math.max(margin, rect.left - cardW - margin);
      return { top, left } as React.CSSProperties;
    }
    case "right":
    default: {
      const top = Math.min(Math.max(margin, rect.top + rect.height / 2 - cardH / 2), vh - cardH - margin);
      const left = Math.min(rect.right + margin, vw - cardW - margin);
      return { top, left } as React.CSSProperties;
    }
  }
}
