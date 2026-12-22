// MATRIX · Entry-flow Step 1 — Brand hero (left side of the welcome /
// sign-in screen).
//
// Copy locked to the founder's spec in ``_workspace/ENTRY_FLOW.md``:
//
//   Logo
//   Tagline:  "AI-native platform for building and operating cloud platforms."
//   Value strip (4 lines):
//     Design platforms.
//     Generate infrastructure.
//     Automate delivery.
//     Operate with AI agents.
//   Trust indicators (6):
//     Enterprise SSO · RBAC · Audit Logs · Governed AI ·
//     Azure + AWS Ready · ServiceNow + Jira Ready
//
// Hidden on phones — only the right-side sign-in panel renders below
// ``lg``. Animated gradient + drifting orbs + hairline grid stay
// from the previous version; they're brand chrome, not copy.
import { motion, useReducedMotion } from "framer-motion";
import { CheckCircle2 } from "lucide-react";

import { Logo } from "./Logo";


export function BrandHero() {
  const reduced = useReducedMotion();
  return (
    <aside
      className="hidden lg:flex relative flex-1 flex-col justify-between overflow-hidden bg-[#0a0a14] text-white px-12 py-14"
      aria-hidden={false}
    >
      <BrandBackground reduced={!!reduced} />

      {/* Top — wordmark */}
      <motion.div
        initial={reduced ? false : { opacity: 0, y: -8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5, ease: [0.4, 0, 0.2, 1] }}
        className="relative z-10"
      >
        <Logo size={36} wordmark subtitle="Agentic DevOps" alive className="text-white" />
      </motion.div>

      {/* Middle — tagline + 4-line value strip */}
      <motion.div
        initial={reduced ? false : { opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.55, delay: 0.08, ease: [0.4, 0, 0.2, 1] }}
        className="relative z-10 max-w-xl"
      >
        <p className="text-xs uppercase tracking-[0.18em] text-white/55 font-medium">
          MATRIX · Build + Operate
        </p>
        <h1 className="mt-4 text-4xl xl:text-[44px] font-semibold tracking-tight leading-[1.08]">
          AI-native platform for{" "}
          <span className="bg-linear-to-r from-fuchsia-300 via-violet-300 to-indigo-300 bg-clip-text text-transparent">
            building and operating
          </span>{" "}
          cloud platforms.
        </h1>

        <ul className="mt-8 grid gap-3.5">
          <ValueLine text="Design platforms." />
          <ValueLine text="Generate infrastructure." />
          <ValueLine text="Automate delivery." />
          <ValueLine text="Operate with AI agents." />
        </ul>
      </motion.div>

      {/* Bottom — six trust indicators, no customer logos */}
      <motion.div
        initial={reduced ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.7, delay: 0.4 }}
        className="relative z-10"
      >
        <div className="flex flex-wrap items-center gap-2">
          {TRUST_INDICATORS.map((label) => (
            <TrustPill key={label} label={label} />
          ))}
        </div>
        <p className="mt-5 text-[10.5px] uppercase tracking-[0.16em] text-white/45">
          Enterprise-grade · Multi-cloud · Governed AI
        </p>
      </motion.div>
    </aside>
  );
}


// ─── Sub-components ─────────────────────────────────────────────────


/** One line of the value strip — large indigo-tinted bullet + bold
 *  copy. Reads as "what you can do" without an icon zoo. */
function ValueLine({ text }: { text: string }) {
  return (
    <li className="flex items-start gap-3 text-[16px] leading-tight">
      <span
        aria-hidden
        className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-linear-to-br from-fuchsia-400 to-indigo-400"
      />
      <span className="font-medium text-white/95">{text}</span>
    </li>
  );
}


/** Six trust pills — kept in this exact order per spec. */
const TRUST_INDICATORS = [
  "Enterprise SSO",
  "RBAC",
  "Audit Logs",
  "Governed AI",
  "Azure + AWS Ready",
  "ServiceNow + Jira Ready",
];


function TrustPill({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.06] ring-1 ring-white/10 px-2.5 py-1 text-[11px] font-medium text-white/80">
      <CheckCircle2 className="h-3 w-3 text-emerald-400" />
      {label}
    </span>
  );
}


// ─── Background — animated gradient mesh + drifting orbs ────────────


function BrandBackground({ reduced }: { reduced: boolean }) {
  return (
    <>
      {/* Radial purple wash from top-left */}
      <div
        aria-hidden
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            "radial-gradient(900px 700px at 12% 8%, rgba(168,85,247,0.32) 0%, rgba(168,85,247,0.08) 40%, transparent 70%)",
        }}
      />
      {/* Secondary indigo wash from bottom-right */}
      <div
        aria-hidden
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            "radial-gradient(800px 600px at 88% 92%, rgba(37,99,235,0.22) 0%, rgba(37,99,235,0.04) 45%, transparent 75%)",
        }}
      />
      {/* Faint hairline grid */}
      <div
        aria-hidden
        className="absolute inset-0 pointer-events-none opacity-[0.07]"
        style={{
          backgroundImage:
            "linear-gradient(rgba(255,255,255,0.6) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.6) 1px, transparent 1px)",
          backgroundSize: "44px 44px",
          maskImage:
            "radial-gradient(ellipse at center, black 35%, transparent 80%)",
        }}
      />
      {/* Floating dots */}
      {!reduced && (
        <>
          {FLOATING_DOTS.map((d) => (
            <motion.span
              key={d.key}
              className="absolute rounded-full pointer-events-none"
              style={{
                left: `${d.x}%`,
                top: `${d.y}%`,
                width: d.size,
                height: d.size,
                background: d.color,
                filter: "blur(0.5px)",
                boxShadow: `0 0 ${d.size * 1.4}px ${d.color}`,
              }}
              animate={{
                y: [0, -10, 0],
                opacity: [0.4, 0.8, 0.4],
              }}
              transition={{
                duration: d.dur,
                delay: d.delay,
                repeat: Infinity,
                ease: "easeInOut",
              }}
            />
          ))}
        </>
      )}
    </>
  );
}


const FLOATING_DOTS = [
  { key: "d1", x: 18, y: 32, size: 4,  color: "rgba(168,85,247,0.85)", dur: 5.2, delay: 0   },
  { key: "d2", x: 72, y: 22, size: 3,  color: "rgba(99,102,241,0.85)", dur: 6.8, delay: 0.4 },
  { key: "d3", x: 30, y: 76, size: 5,  color: "rgba(217,70,239,0.7)",  dur: 7.4, delay: 1.1 },
  { key: "d4", x: 68, y: 60, size: 3,  color: "rgba(99,102,241,0.7)",  dur: 6.0, delay: 0.7 },
  { key: "d5", x: 50, y: 30, size: 4,  color: "rgba(168,85,247,0.6)",  dur: 8.2, delay: 1.6 },
  { key: "d6", x: 86, y: 48, size: 2,  color: "rgba(217,70,239,0.85)", dur: 5.6, delay: 2.0 },
];
