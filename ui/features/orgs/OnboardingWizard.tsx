// First-time onboarding wizard at /welcome.
//
// Two steps now (the old "first move" step was replaced by the
// premium workspace mode picker, which gets its own full-bleed
// route ``/welcome/mode``):
//
//   1. Organization & workspace details
//   2. Connect a cloud account (AWS / Azure / GCP — optional)
//   → create the org → route to ``/welcome/mode`` for the
//     premium Build vs Operate vs Hybrid decision.
//
// Real cloud OAuth + real backend persistence land in Q2 — until
// then the wizard sets local state and the rest of the app behaves
// as if the user just signed up.
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { motion, useReducedMotion, AnimatePresence } from "framer-motion";
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  Check,
  Cloud,
  Sparkles,
} from "lucide-react";

import { Input } from "../../components/ui/input";
import { Logo } from "../auth/Logo";
import { useSession } from "../auth/auth-store";
import { createOrg, setActive } from "./org-store";


type CloudKind = "aws" | "azure" | "gcp";


interface WizardState {
  orgName: string;
  workspaceName: string;
  clouds: Set<CloudKind>;
}


export default function OnboardingWizard() {
  const session = useSession();
  const navigate = useNavigate();
  const reduced = useReducedMotion();
  const [step, setStep] = useState(1);
  const [state, setState] = useState<WizardState>({
    orgName: defaultOrgNameForSession(session),
    workspaceName: "Production",
    clouds: new Set(),
  });

  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canAdvance =
    step === 1 ? state.orgName.trim().length >= 2 && state.workspaceName.trim().length >= 1 :
    true;  // step 2 — clouds optional

  const onAdvance = async (): Promise<void> => {
    if (step < 2) {
      setStep(step + 1);
      return;
    }
    // Finalise step 2 — POST the org + workspace, set active, then
    // route to the premium mode picker for the Build/Operate/Hybrid
    // decision (the old "first move" step folded into that screen).
    setCreating(true);
    setError(null);
    try {
      const org = await createOrg({
        name: state.orgName,
        workspaceName: state.workspaceName,
      });
      const ws = org.workspaces[0];
      if (ws) setActive(org.id, ws.id);
      navigate("/welcome/mode");
    } catch (e) {
      // Surface the API's detail message. 409 (slug taken) is the
      // common case the user can fix by renaming; 422 (validation)
      // is the next most common.
      setError((e as Error).message);
    } finally {
      setCreating(false);
    }
  };

  const onBack = (): void => {
    if (step > 1) setStep(step - 1);
    else navigate("/select-org");
  };

  return (
    <div className="min-h-screen w-full bg-background relative overflow-hidden">
      <Backdrop reduced={!!reduced} />

      <div className="relative z-10 mx-auto flex min-h-screen max-w-2xl flex-col px-6 py-10">
        <header className="mb-10 flex items-center justify-between">
          <Logo size={28} wordmark />
          <StepIndicator current={step} total={2} />
        </header>

        <motion.div
          key={step}
          initial={reduced ? false : { opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduced ? undefined : { opacity: 0, y: -14 }}
          transition={{ duration: 0.4, ease: [0.4, 0, 0.2, 1] }}
          className="flex-1 flex flex-col"
        >
          <AnimatePresence mode="wait">
            {step === 1 && (
              <StepOrg
                key="step-1"
                state={state}
                setState={setState}
              />
            )}
            {step === 2 && (
              <StepClouds
                key="step-2"
                state={state}
                setState={setState}
              />
            )}
          </AnimatePresence>
        </motion.div>

        {/* Error banner — surfaced from the API on step 3's create
            call. Most common cases: 409 (slug already taken) +
            422 (invalid input). Banner stays until the next
            advance attempt clears it. */}
        {error && (
          <div className="mt-4 rounded-md border border-status-fail/30 bg-status-fail/10 px-3 py-2 text-[12.5px] text-status-fail">
            {error}
          </div>
        )}

        {/* Footer actions */}
        <footer className="mt-8 flex items-center justify-between">
          <button
            type="button"
            onClick={onBack}
            disabled={creating}
            className="inline-flex items-center gap-1.5 rounded-md px-3 py-2 text-sm text-muted-foreground hover:text-foreground transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            {step === 1 ? "Cancel" : "Back"}
          </button>
          <button
            type="button"
            disabled={!canAdvance || creating}
            onClick={() => { void onAdvance(); }}
            className="inline-flex items-center gap-1.5 rounded-md bg-status-purple hover:brightness-110 text-white text-sm font-medium px-4 py-2 transition-all disabled:opacity-50 disabled:cursor-not-allowed shadow-sm shadow-status-purple/30"
          >
            {step === 2 ? (
              creating ? (
                <>Creating org…</>
              ) : (
                <>
                  Continue to mode
                  <ArrowRight className="h-3.5 w-3.5" />
                </>
              )
            ) : (
              <>
                Continue
                <ArrowRight className="h-3.5 w-3.5" />
              </>
            )}
          </button>
        </footer>
      </div>
    </div>
  );
}


// ── Step 1 · Organisation details ────────────────────────────────


function StepOrg({
  state, setState,
}: { state: WizardState; setState: (u: (p: WizardState) => WizardState) => void }) {
  return (
    <motion.div
      initial={{ opacity: 0, x: 12 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: -12 }}
      transition={{ duration: 0.28 }}
      className="flex flex-col gap-7"
    >
      <header className="flex flex-col gap-1.5">
        <p className="text-xs font-medium uppercase tracking-wide text-status-purple">
          Step 1 · Set up your organization
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">
          Name your organization
        </h1>
        <p className="text-sm text-muted-foreground max-w-md">
          Organizations group your workspaces, projects, integrations, and
          cloud connections. You can invite teammates after setup.
        </p>
      </header>

      <div className="space-y-5">
        <div>
          <label className="block text-xs font-medium mb-1.5 text-foreground">
            Organization name
          </label>
          <Input
            autoFocus
            value={state.orgName}
            onChange={(e) => setState((p) => ({ ...p, orgName: e.target.value }))}
            placeholder="Acme Inc."
            className="text-sm"
          />
          <p className="mt-1.5 text-[11px] text-muted-foreground">
            Visible to your teammates. You can rename it anytime.
          </p>
        </div>

        <div>
          <label className="block text-xs font-medium mb-1.5 text-foreground">
            First workspace
          </label>
          <Input
            value={state.workspaceName}
            onChange={(e) => setState((p) => ({ ...p, workspaceName: e.target.value }))}
            placeholder="Production"
            className="text-sm"
          />
          <p className="mt-1.5 text-[11px] text-muted-foreground">
            Workspaces are environments inside your organization — e.g. Production,
            Staging, or per-customer if you build for several. Add more later.
          </p>
        </div>
      </div>
    </motion.div>
  );
}


// ── Step 2 · Connect a cloud account ─────────────────────────────


function StepClouds({
  state, setState,
}: { state: WizardState; setState: (u: (p: WizardState) => WizardState) => void }) {
  const toggle = (c: CloudKind): void => {
    setState((p) => {
      const next = new Set(p.clouds);
      if (next.has(c)) next.delete(c);
      else next.add(c);
      return { ...p, clouds: next };
    });
  };
  return (
    <motion.div
      initial={{ opacity: 0, x: 12 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: -12 }}
      transition={{ duration: 0.28 }}
      className="flex flex-col gap-7"
    >
      <header className="flex flex-col gap-1.5">
        <p className="text-xs font-medium uppercase tracking-wide text-status-purple">
          Step 2 · Connect a cloud
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">
          Where does your infrastructure live?
        </h1>
        <p className="text-sm text-muted-foreground max-w-md">
          We'll generate IaC, run scans, and design architecture for the
          clouds you connect. Multi-cloud is supported — pick any
          combination. Read-only at first; writes are approval-gated.
        </p>
      </header>

      <div className="space-y-3">
        <CloudTile
          kind="aws"
          label="Amazon Web Services"
          sub="IAM role · cross-account assume"
          selected={state.clouds.has("aws")}
          onClick={() => toggle("aws")}
        />
        <CloudTile
          kind="azure"
          label="Microsoft Azure"
          sub="Service principal · Entra ID"
          selected={state.clouds.has("azure")}
          onClick={() => toggle("azure")}
        />
        <CloudTile
          kind="gcp"
          label="Google Cloud Platform"
          sub="Workload Identity Federation"
          selected={state.clouds.has("gcp")}
          onClick={() => toggle("gcp")}
        />
      </div>

      <p className="text-[11.5px] text-muted-foreground">
        Don't have credentials handy?{" "}
        <button
          type="button"
          onClick={() => setState((p) => ({ ...p, clouds: new Set() }))}
          className="text-foreground underline-offset-4 hover:underline"
        >
          Skip — I'll connect later
        </button>
        . You can do this any time from Cloud Connect.
      </p>
    </motion.div>
  );
}


function CloudTile({
  kind, label, sub, selected, onClick,
}: {
  kind: CloudKind;
  label: string;
  sub: string;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        "group w-full inline-flex items-center gap-3 rounded-lg border bg-card px-4 py-3 text-left transition-all " +
        (selected
          ? "border-status-purple shadow-sm shadow-status-purple/20"
          : "border-border hover:border-foreground/30 hover:shadow-sm")
      }
    >
      <span className="inline-flex h-10 w-10 items-center justify-center rounded-md bg-secondary/60 ring-1 ring-border/60">
        <CloudGlyph kind={kind} />
      </span>
      <span className="flex flex-col flex-1 leading-tight">
        <span className="text-[14px] font-medium text-foreground">{label}</span>
        <span className="text-[11.5px] text-muted-foreground">{sub}</span>
      </span>
      <span
        className={
          "inline-flex h-5 w-5 items-center justify-center rounded-full ring-1 transition-colors " +
          (selected ? "bg-status-purple ring-status-purple text-white" : "ring-border text-transparent")
        }
        aria-hidden
      >
        <Check className="h-3 w-3" />
      </span>
    </button>
  );
}


function CloudGlyph({ kind }: { kind: CloudKind }) {
  // Minimal brand glyphs — color cue only, not full logos.
  if (kind === "aws") {
    return <span className="text-base font-bold text-orange-500" aria-hidden>aws</span>;
  }
  if (kind === "azure") {
    return <Cloud className="h-5 w-5 text-blue-500" aria-hidden />;
  }
  return <Cloud className="h-5 w-5 text-emerald-500" aria-hidden />;
}


// ── Step indicator ───────────────────────────────────────────────


function StepIndicator({ current, total }: { current: number; total: number }) {
  return (
    <div className="flex items-center gap-2">
      {Array.from({ length: total }, (_, i) => i + 1).map((n) => {
        const state =
          n < current ? "done" :
          n === current ? "active" :
          "pending";
        return (
          <span key={n} className="flex items-center gap-2">
            <span
              className={
                "inline-flex h-6 w-6 items-center justify-center rounded-full text-[10px] font-semibold transition-all " +
                (state === "done" ? "bg-status-purple text-white" :
                 state === "active" ? "bg-status-purple/15 text-status-purple ring-2 ring-status-purple/30" :
                 "bg-secondary text-muted-foreground ring-1 ring-border")
              }
            >
              {state === "done" ? <Check className="h-3 w-3" /> : n}
            </span>
            {n < total && (
              <span
                className={"h-px w-6 " + (n < current ? "bg-status-purple" : "bg-border")}
                aria-hidden
              />
            )}
          </span>
        );
      })}
    </div>
  );
}


// ── Decorative backdrop (matches OrgSelector) ────────────────────


function Backdrop({ reduced }: { reduced: boolean }) {
  return (
    <>
      <div
        aria-hidden
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            "radial-gradient(720px 540px at 80% 0%, rgba(168,85,247,0.10) 0%, rgba(168,85,247,0.02) 45%, transparent 75%)",
        }}
      />
      <div
        aria-hidden
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            "radial-gradient(640px 480px at 12% 100%, rgba(37,99,235,0.10) 0%, rgba(37,99,235,0.02) 45%, transparent 75%)",
        }}
      />
      {!reduced && (
        <motion.div
          aria-hidden
          className="absolute inset-0 pointer-events-none"
          animate={{ opacity: [0.35, 0.65, 0.35] }}
          transition={{ duration: 9, repeat: Infinity, ease: "easeInOut" }}
          style={{
            background:
              "radial-gradient(500px 360px at 50% 40%, rgba(244,114,182,0.06) 0%, transparent 60%)",
          }}
        />
      )}
    </>
  );
}


// ── Helpers ──────────────────────────────────────────────────────


function defaultOrgNameForSession(
  session: { email: string; name: string } | null,
): string {
  if (!session) return "";
  // Use the email-domain root as the suggested org name — "northwind" →
  // "Northwind". The user can change it before continuing.
  const domain = session.email.split("@")[1] ?? "";
  const root = domain.split(".")[0] ?? "";
  if (!root) return "";
  return root.charAt(0).toUpperCase() + root.slice(1);
}


// (routeForFirstMove + FirstMove type removed — the premium mode
// picker at /welcome/mode now owns the post-create routing.)
