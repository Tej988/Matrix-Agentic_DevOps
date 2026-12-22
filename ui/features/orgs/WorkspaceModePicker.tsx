// Premium first-run mode picker — the moment a brand-new tenant
// decides whether their workspace is a Build (greenfield) or Operate
// (brownfield / IT4IT) workspace.
//
// Design notes:
//   • Full-screen takeover, no chrome distractions. The picker is
//     literally a *moment* in the product, not a screen with other
//     navigation to compete with.
//   • Two large cards side-by-side on desktop. Generous whitespace,
//     considered typography, brand-tied accent per card.
//   • Animated gradient mesh background — premium feel without
//     stock-looking clipart. ``framer-motion`` for staggered reveal.
//   • A discreet "Both / Hybrid" link for power users below the
//     two cards — deemphasised so the default reads as a binary
//     choice (which is the right default for most engineers).
//   • Esc key + browser back returns to the prior step.
import { useEffect, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import {
  ArrowRight, Bot, CheckCircle2, Compass, Cpu, GitBranch, Layers,
  LifeBuoy, Loader2, ShieldCheck, Sparkles, Workflow,
} from "lucide-react";

import { Logo } from "../auth/Logo";
import type { WorkspaceMode } from "./workspace-mode";

// Re-export the canonical type so callers can import either here or
// from ``workspace-mode``. Two journeys only — hybrid is retired.
export type { WorkspaceMode };

export interface WorkspaceModePickerProps {
  /** Called after the user picks a mode + the screen has finished
   *  its commit animation. The caller persists the choice + routes
   *  the user to the mode-appropriate landing. */
  onPick: (mode: WorkspaceMode) => Promise<void> | void;
  /** Optional back affordance — wizards pass a handler; standalone
   *  invocations (from settings) leave it undefined to hide the
   *  link. */
  onBack?: () => void;
  /** Greeting prefix, e.g. "Welcome, Alex" — shown above the
   *  question. Leave blank for the no-greeting standalone variant. */
  greeting?: string;
  /** Single sentence above the cards. Override per context. */
  subtitle?: string;
}

export function WorkspaceModePicker({
  onPick, onBack, greeting, subtitle,
}: WorkspaceModePickerProps) {
  const reduced = useReducedMotion();
  const [chosen, setChosen] = useState<WorkspaceMode | null>(null);
  const [committing, setCommitting] = useState<WorkspaceMode | null>(null);

  // Esc to step back (only when a back handler is supplied).
  useEffect(() => {
    if (!onBack) return;
    const h = (e: KeyboardEvent) => { if (e.key === "Escape") onBack(); };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onBack]);

  async function commit(mode: WorkspaceMode) {
    if (committing) return;
    setChosen(mode);
    setCommitting(mode);
    try {
      await onPick(mode);
    } catch {
      // Caller surfaces the error; we just unlock the buttons so the
      // user can retry without a full reload.
      setCommitting(null);
      setChosen(null);
    }
  }

  return (
    <div className="relative min-h-screen w-full overflow-hidden bg-slate-950 text-slate-100">
      {/* ── Animated gradient mesh background ───────────────────── */}
      <BackgroundMesh reduced={!!reduced} />

      <div className="relative z-10 mx-auto flex min-h-screen w-full max-w-6xl flex-col px-6 py-10 sm:px-10">
        {/* Header — brand + the optional back link */}
        <header className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Logo className="h-7 w-auto" />
            <span className="text-[12px] font-medium uppercase tracking-[0.2em] text-slate-400">
              MATRIX · Setup
            </span>
          </div>
          {onBack && (
            <button
              onClick={onBack}
              className="text-[12px] font-medium text-slate-400 transition-colors hover:text-slate-100"
            >
              ← Back
            </button>
          )}
        </header>

        {/* Hero copy */}
        <motion.section
          initial={reduced ? false : { opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, ease: [0.2, 0.8, 0.2, 1] }}
          className="mt-14 sm:mt-20"
        >
          {greeting && (
            <p className="text-[11px] font-medium uppercase tracking-[0.22em] text-slate-400">
              {greeting}
            </p>
          )}
          <h1 className="mt-2 max-w-3xl text-3xl font-semibold leading-tight tracking-tight text-white sm:text-[44px] sm:leading-[1.05]">
            How will you use this workspace?
          </h1>
          <p className="mt-3 max-w-xl text-[14px] leading-relaxed text-slate-400 sm:text-[15px]">
            {subtitle ??
              "Pick the journey that fits how you work today. You can switch or enable both later from workspace settings."}
          </p>
        </motion.section>

        {/* Cards */}
        <section className="mt-12 grid flex-1 grid-cols-1 gap-5 lg:grid-cols-2 lg:gap-7">
          <ModeCard
            mode="build"
            disabled={committing !== null && committing !== "build"}
            committing={committing === "build"}
            chosen={chosen === "build"}
            onChoose={() => commit("build")}
            reduced={!!reduced}
            delay={0.06}
          />
          <ModeCard
            mode="operate"
            disabled={committing !== null && committing !== "operate"}
            committing={committing === "operate"}
            chosen={chosen === "operate"}
            onChoose={() => commit("operate")}
            reduced={!!reduced}
            delay={0.14}
          />
        </section>

        {/* Hybrid intentionally removed per founder direction —
            users pick one journey and switch via the profile menu
            when they need the other. Two products, not three. */}

        <footer className="mt-auto pt-12 text-center text-[11px] text-slate-500">
          You can switch journeys any time from your{" "}
          <span className="font-mono text-slate-400">profile menu → Workspace mode</span>.
        </footer>
      </div>
    </div>
  );
}

// ── Mode card ───────────────────────────────────────────────────────

const MODES: Record<"build" | "operate", {
  title: string;
  tagline: string;
  description: string;
  cta: string;
  accentFrom: string;
  accentVia: string;
  accentTo: string;
  glow: string;
  borderActive: string;
  ringActive: string;
  icon: React.ComponentType<{ className?: string }>;
  bullets: { icon: React.ComponentType<{ className?: string }>; text: string }[];
  personaTag: string;
}> = {
  build: {
    title: "Build",
    tagline: "Greenfield platform engineering",
    description:
      "Design new infrastructure, generate IaC, ship features. Matrix AI as your autonomous Principal Platform Engineer — chains architectures, IaC, and PRs end-to-end.",
    cta: "Choose Build",
    accentFrom: "from-indigo-500",
    accentVia: "via-violet-500",
    accentTo: "to-fuchsia-500",
    glow: "rgba(139, 92, 246, 0.28)",
    borderActive: "border-indigo-400",
    ringActive: "ring-indigo-400/50",
    icon: Compass,
    personaTag: "Matrix AI · Principal Platform Engineer",
    bullets: [
      { icon: Layers, text: "Architecture Studio — visual canvas + AI co-design" },
      { icon: Cpu, text: "IaC generation across Terraform / CFN / ARM / DM" },
      { icon: Workflow, text: "Pipeline Studio + Code Quality + Templates" },
      { icon: GitBranch, text: "One-click PR open into GitHub / GitLab / ADO" },
    ],
  },
  operate: {
    title: "Operate",
    tagline: "Brownfield IT4IT + SRE",
    description:
      "Investigate incidents, remediate live infrastructure, run autonomous agents. Matrix AI as your tireless responder — ServiceNow tickets flow in, fixes flow out.",
    cta: "Choose Operate",
    accentFrom: "from-emerald-400",
    accentVia: "via-teal-400",
    accentTo: "to-cyan-400",
    glow: "rgba(45, 212, 191, 0.26)",
    borderActive: "border-emerald-400",
    ringActive: "ring-emerald-400/50",
    icon: LifeBuoy,
    personaTag: "Matrix AI · Autonomous SRE Responder",
    bullets: [
      { icon: Bot, text: "Agent Builder — Triage · Infra · Network · Security" },
      { icon: Sparkles, text: "Webhook intake: ServiceNow · CloudWatch · PagerDuty" },
      { icon: ShieldCheck, text: "Approval-gated remediation + audit replay" },
      { icon: Layers, text: "Live cloud scan + drift detection" },
    ],
  },
};

interface ModeCardProps {
  mode: "build" | "operate";
  disabled: boolean;
  committing: boolean;
  chosen: boolean;
  onChoose: () => void;
  reduced: boolean;
  delay: number;
}

function ModeCard({ mode, disabled, committing, chosen, onChoose, reduced, delay }: ModeCardProps) {
  const m = MODES[mode];
  const Icon = m.icon;
  return (
    <motion.button
      type="button"
      onClick={onChoose}
      disabled={disabled || committing}
      initial={reduced ? false : { opacity: 0, y: 18 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5, ease: [0.2, 0.8, 0.2, 1], delay }}
      whileHover={reduced || disabled ? undefined : { y: -3, scale: 1.005 }}
      whileTap={reduced || disabled ? undefined : { scale: 0.99 }}
      className={[
        "group relative flex h-full flex-col overflow-hidden rounded-2xl border bg-slate-900/60 p-7 text-left",
        "backdrop-blur transition-all duration-300 ease-out",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950",
        chosen
          ? `${m.borderActive} ring-2 ${m.ringActive} shadow-[0_18px_60px_-12px]`
          : "border-slate-800 hover:border-slate-700",
      ].join(" ")}
      style={chosen ? { boxShadow: `0 24px 80px -16px ${m.glow}` } : undefined}
    >
      {/* Accent halo */}
      <span
        aria-hidden
        className={`pointer-events-none absolute -top-20 -right-20 h-64 w-64 rounded-full bg-linear-to-br ${m.accentFrom} ${m.accentVia} ${m.accentTo} opacity-20 blur-3xl transition-opacity duration-300 group-hover:opacity-30`}
      />

      {/* Icon + persona tag */}
      <div className="flex items-start justify-between">
        <div
          className={`flex h-12 w-12 items-center justify-center rounded-xl bg-linear-to-br ${m.accentFrom} ${m.accentVia} ${m.accentTo} shadow-lg`}
          style={{ boxShadow: `0 12px 30px -8px ${m.glow}` }}
        >
          <Icon className="h-6 w-6 text-white" />
        </div>
        <span className="rounded-full border border-slate-800 bg-slate-950/60 px-2.5 py-1 text-[10px] font-medium uppercase tracking-[0.16em] text-slate-400">
          {m.personaTag}
        </span>
      </div>

      {/* Title + tagline */}
      <div className="mt-7">
        <h2 className="text-[28px] font-semibold tracking-tight text-white sm:text-[32px]">
          {m.title}
        </h2>
        <p className="mt-1 text-[12.5px] font-medium uppercase tracking-[0.18em] text-slate-400">
          {m.tagline}
        </p>
      </div>

      {/* Description */}
      <p className="mt-4 max-w-md text-[14px] leading-relaxed text-slate-300">
        {m.description}
      </p>

      {/* Bullets */}
      <ul className="mt-6 space-y-2.5">
        {m.bullets.map((b, i) => {
          const BIcon = b.icon;
          return (
            <li key={i} className="flex items-start gap-2.5 text-[13px] text-slate-300">
              <BIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
              <span>{b.text}</span>
            </li>
          );
        })}
      </ul>

      {/* CTA */}
      <div className="mt-8 flex items-center justify-between">
        <span
          className={`inline-flex items-center gap-1.5 text-[13.5px] font-semibold transition-colors ${committing ? "text-slate-300" : "text-white"}`}
        >
          {committing ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              Setting up…
            </>
          ) : chosen ? (
            <>
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              Chosen
            </>
          ) : (
            <>
              {m.cta}
              <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
            </>
          )}
        </span>
        <span
          className={`text-[11px] font-mono uppercase tracking-wider ${chosen ? "text-slate-300" : "text-slate-500"}`}
        >
          mode={mode}
        </span>
      </div>
    </motion.button>
  );
}

// ── Animated background mesh ────────────────────────────────────────

function BackgroundMesh({ reduced }: { reduced: boolean }) {
  return (
    <>
      {/* Static base gradient */}
      <div
        aria-hidden
        className="absolute inset-0"
        style={{
          background:
            "radial-gradient(1200px 600px at 10% 0%, rgba(99,102,241,0.18) 0%, transparent 55%), " +
            "radial-gradient(1000px 500px at 95% 100%, rgba(20,184,166,0.18) 0%, transparent 55%), " +
            "linear-gradient(180deg, rgba(2,6,23,1) 0%, rgba(2,6,23,1) 100%)",
        }}
      />
      {/* Slow drifting orbs — disabled when reduced motion */}
      {!reduced && (
        <>
          <motion.span
            aria-hidden
            className="absolute -left-32 top-1/4 h-[420px] w-[420px] rounded-full opacity-25 blur-3xl"
            style={{
              background:
                "radial-gradient(circle, rgba(99,102,241,0.55) 0%, transparent 70%)",
            }}
            animate={{ x: [0, 50, 0], y: [0, -20, 0] }}
            transition={{ duration: 18, repeat: Infinity, ease: "easeInOut" }}
          />
          <motion.span
            aria-hidden
            className="absolute -right-40 bottom-1/4 h-[460px] w-[460px] rounded-full opacity-25 blur-3xl"
            style={{
              background:
                "radial-gradient(circle, rgba(20,184,166,0.55) 0%, transparent 70%)",
            }}
            animate={{ x: [0, -40, 0], y: [0, 30, 0] }}
            transition={{ duration: 22, repeat: Infinity, ease: "easeInOut" }}
          />
        </>
      )}
      {/* Subtle noise overlay for texture (CSS-only) */}
      <div
        aria-hidden
        className="absolute inset-0 opacity-[0.04] mix-blend-overlay"
        style={{
          backgroundImage:
            "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='200' height='200'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 0.4 0'/></filter><rect width='100%25' height='100%25' filter='url(%23n)'/></svg>\")",
        }}
      />
    </>
  );
}
