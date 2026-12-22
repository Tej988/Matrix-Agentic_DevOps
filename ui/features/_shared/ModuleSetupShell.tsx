// Standard chrome for every module's first-run setup screen.
//
// Every module gets the same skeleton: branded header (icon + name +
// "Setup" label), progress dots, the current step's body, "Skip" +
// "Continue" footer. The module's setup component provides the
// step bodies + the step labels + the per-step ``canContinue`` flag.
// This keeps the learning curve flat — once a user learns how
// Architecture Studio's setup feels, every other module's setup
// feels the same.
//
// Design intent: premium and short. Max 4 steps. One question per
// step. Always offer a starred "Create with Matrix AI" path as the
// recommended option where it makes sense — that's the killer
// onboarding moment.
import { useEffect, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { ArrowLeft, ArrowRight, Check, type LucideIcon } from "lucide-react";

export interface ModuleSetupStep {
  /** Short title in the progress dots row. */
  title: string;
  /** Detail caption rendered above the body. */
  caption?: string;
  /** Step body. */
  body: React.ReactNode;
  /** Whether this step can be advanced from. Defaults true. */
  canContinue?: boolean;
}

export interface ModuleSetupShellProps {
  moduleId: string;
  moduleLabel: string;
  icon: LucideIcon;
  /** Brand colour family for the header chip + accents. */
  accent?: "indigo" | "emerald" | "amber" | "rose" | "sky";
  steps: ModuleSetupStep[];
  /** Called when the user explicitly skips setup. */
  onSkip: () => void;
  /** Called after the user advances past the last step. The shell
   *  has already marked the module as completed before invoking. */
  onComplete: () => void;
  /** Optional back link (e.g. "Back to Command Center"). */
  onExit?: () => void;
}

// Accent → design-token map. The accent NAMES stayed (call sites
// keep working) but the classes are now tokenized so setup wizards
// respect dark mode + follow the same palette as the rest of the
// product. Semantic mapping:
//   indigo  → status-purple  (brand default)
//   emerald → status-pass    (setup for observability / SLO surfaces)
//   amber   → status-warning (setup that pauses on prompts)
//   rose    → status-fail    (destructive-setup surfaces — unused today)
//   sky     → status-info    (data / analytics setups)
const ACCENT_CLASSES: Record<NonNullable<ModuleSetupShellProps["accent"]>, {
  iconBg: string; iconRing: string; iconFg: string; dotActive: string; dotDone: string;
}> = {
  indigo:  { iconBg: "bg-status-purple/15",  iconRing: "ring-status-purple/40",  iconFg: "text-status-purple",  dotActive: "bg-status-purple",  dotDone: "bg-status-purple/70" },
  emerald: { iconBg: "bg-status-pass/15",    iconRing: "ring-status-pass/40",    iconFg: "text-status-pass",    dotActive: "bg-status-pass",    dotDone: "bg-status-pass/70" },
  amber:   { iconBg: "bg-status-warning/15", iconRing: "ring-status-warning/40", iconFg: "text-status-warning", dotActive: "bg-status-warning", dotDone: "bg-status-warning/70" },
  rose:    { iconBg: "bg-status-fail/15",    iconRing: "ring-status-fail/40",    iconFg: "text-status-fail",    dotActive: "bg-status-fail",    dotDone: "bg-status-fail/70" },
  sky:     { iconBg: "bg-status-info/15",    iconRing: "ring-status-info/40",    iconFg: "text-status-info",    dotActive: "bg-status-info",    dotDone: "bg-status-info/70" },
};

export function ModuleSetupShell({
  moduleId, moduleLabel, icon: Icon, accent = "indigo",
  steps, onSkip, onComplete, onExit,
}: ModuleSetupShellProps) {
  const [i, setI] = useState(0);
  const reduced = useReducedMotion();
  const a = ACCENT_CLASSES[accent];

  useEffect(() => {
    // Reset to step 0 when the moduleId changes (router-driven
    // remount edge case).
    setI(0);
  }, [moduleId]);

  const step = steps[i];
  const isLast = i === steps.length - 1;
  const canContinue = step?.canContinue ?? true;

  function next() {
    if (!canContinue) return;
    if (isLast) {
      onComplete();
      return;
    }
    setI((v) => Math.min(v + 1, steps.length - 1));
  }

  function prev() {
    if (i === 0) {
      onExit?.();
      return;
    }
    setI((v) => Math.max(v - 1, 0));
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-background">
      <div className="mx-auto flex h-full w-full max-w-3xl flex-col px-6 py-8 sm:px-10 sm:py-12">
        {/* Header — brand chip + skip link */}
        <header className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className={`flex h-10 w-10 items-center justify-center rounded-lg ring-1 ${a.iconBg} ${a.iconRing}`}>
              <Icon className={`h-5 w-5 ${a.iconFg}`} />
            </div>
            <div className="flex flex-col leading-tight">
              <span className="text-[10.5px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
                Setup
              </span>
              <h1 className="text-[18px] font-semibold tracking-tight">
                {moduleLabel}
              </h1>
            </div>
          </div>
          <button
            type="button"
            onClick={onSkip}
            className="text-[12px] font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            Skip setup →
          </button>
        </header>

        {/* Progress dots — readable + accessible */}
        <ol
          aria-label="Setup progress"
          className="mt-7 flex items-center gap-2"
        >
          {steps.map((s, idx) => {
            const state = idx < i ? "done" : idx === i ? "active" : "idle";
            return (
              <li key={idx} className="flex items-center gap-2">
                <span
                  aria-current={state === "active"}
                  className={[
                    "inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[10px] font-bold transition-colors",
                    state === "done"
                      ? `${a.dotDone} text-slate-950`
                      : state === "active"
                      ? `${a.dotActive} text-slate-950`
                      : "bg-muted text-muted-foreground",
                  ].join(" ")}
                >
                  {state === "done" ? <Check className="h-2.5 w-2.5" /> : idx + 1}
                </span>
                <span
                  className={[
                    "text-[11.5px] font-medium",
                    state === "active" ? "text-foreground" : "text-muted-foreground",
                  ].join(" ")}
                >
                  {s.title}
                </span>
                {idx < steps.length - 1 && (
                  <span className="ml-1 h-px w-6 bg-border" />
                )}
              </li>
            );
          })}
        </ol>

        {/* Step body — animated swap */}
        <motion.div
          key={i}
          initial={reduced ? false : { opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.28, ease: [0.4, 0, 0.2, 1] }}
          className="mt-8 flex-1 flex flex-col"
        >
          {step?.caption && (
            <p className="text-[12px] font-medium uppercase tracking-[0.16em] text-muted-foreground">
              Step {i + 1} of {steps.length} · {step.caption}
            </p>
          )}
          <div className="mt-2 flex-1">{step?.body}</div>
        </motion.div>

        {/* Footer — Back + Continue */}
        <footer className="mt-8 flex items-center justify-between">
          <button
            type="button"
            onClick={prev}
            className="inline-flex items-center gap-1.5 rounded-md px-3 py-2 text-[13px] text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            {i === 0 ? "Exit setup" : "Back"}
          </button>
          <button
            type="button"
            disabled={!canContinue}
            onClick={next}
            className="inline-flex items-center gap-1.5 rounded-md bg-status-purple px-4 py-2 text-[13px] font-medium text-white shadow-sm shadow-status-purple/30 transition-all hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isLast ? "Finish setup" : "Continue"}
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </footer>
      </div>
    </div>
  );
}

// ── Optional helper components every per-module setup will reuse ───

interface SetupOptionTileProps {
  label: string;
  sub: string;
  icon: LucideIcon;
  recommended?: boolean;
  selected?: boolean;
  onClick: () => void;
}

/** Big square-corner option tile used inside every setup step. */
export function SetupOptionTile({
  label, sub, icon: Icon, recommended, selected, onClick,
}: SetupOptionTileProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={[
        "group relative w-full rounded-lg border bg-card p-4 text-left transition-all",
        selected
          ? "border-status-purple shadow-sm shadow-status-purple/25"
          : "border-border hover:border-foreground/30 hover:shadow-sm",
      ].join(" ")}
    >
      {recommended && (
        <span className="absolute -top-2 left-3 inline-flex items-center gap-1 rounded-full bg-status-purple px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.14em] text-white shadow-sm">
          ★ Recommended
        </span>
      )}
      <div className="flex items-start gap-3">
        <span
          className={[
            "inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md ring-1 transition-colors",
            selected
              ? "bg-status-purple/15 ring-status-purple/40 text-status-purple"
              : "bg-secondary/60 ring-border/60 text-muted-foreground group-hover:text-foreground",
          ].join(" ")}
        >
          <Icon className="h-5 w-5" />
        </span>
        <div className="flex flex-col flex-1 min-w-0 leading-snug">
          <span className="text-[14px] font-medium text-foreground">{label}</span>
          <span className="mt-0.5 text-[12px] text-muted-foreground">{sub}</span>
        </div>
        {selected && <Check className="h-4 w-4 shrink-0 text-status-purple mt-0.5" />}
      </div>
    </button>
  );
}
