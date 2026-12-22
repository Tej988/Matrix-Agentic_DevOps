// Command Center — the project home, now mode-aware.
//
// v2 layout (enterprise-dense, status-console feel):
//   • Greeting strip      — eyebrow tinted to the active journey (Build
//                           = infra blue, Operate = l1ops fuchsia)
//   • KPI strip × 5       — mode-aware. Build leads with shipping
//                           signals (projects, plans, activity, pipeline
//                           pass rate, quality). Operate leads with
//                           running signals (uptime, incidents, drift,
//                           cost, decisions/hr).
//   • Next Best Action    — single AI suggestion card driven by
//                           observed state + workspace mode.
//   • Activity + Recent   — the standard 60/40 split kept from v1.
//
// The launcher grid moved out of the home in v2 — the journey-grouped
// sidebar handles "where do I go?" now, and the home reads as a
// dashboard rather than a router.
import { useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import { motion, useReducedMotion } from "framer-motion";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Cog,
  DollarSign,
  FileText,
  FolderOpen,
  GitBranch,
  Inbox,
  Network,
  Plus,
  Rocket,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Wand2,
  Workflow,
  Zap,
} from "lucide-react";

import { useSession } from "../auth/auth-store";
import { useActive, formatRelative } from "../orgs/org-store";
import { useWorkspaceMode } from "../orgs/workspace-mode";
import { useProjects, setActiveProjectId, CLOUD_META, type Project } from "../../lib/projects";
import { useLiveMatrixAiSuggestion } from "./useLiveMatrixAiSuggestion";
import { Card } from "../../components/ui/card";


export default function CommandCenter() {
  const session = useSession();
  const { org, workspace } = useActive();
  const projects = useProjects();
  const navigate = useNavigate();
  const reduced = useReducedMotion();

  const greeting = useMemo(() => timeOfDayGreeting(), []);
  const firstName = firstNameFromSession(session);
  const workspaceMode = useWorkspaceMode(workspace?.id);

  const stats = useMemo(() => computeStats(projects), [projects]);
  const suggestion = useMemo(
    () => pickSuggestion({ projects, hasCloud: stats.hasCloud, openTickets: stats.openTickets, mode: workspaceMode }),
    [projects, stats.hasCloud, stats.openTickets, workspaceMode],
  );
  // Live Matrix AI suggestion — fires once per (workspace state +
  // prompt) tuple, cached in sessionStorage. Falls back silently to
  // the deterministic version when the backend is unreachable so the
  // page never flashes a blank card.
  const live = useLiveMatrixAiSuggestion(
    { title: suggestion.title, body: suggestion.body },
    {
      project_id: projects[0]?.id ?? null,
      project_name: projects[0]?.name ?? null,
      clouds: projects[0] ? [projects[0].cloud] : [],
      has_architecture: false,
      open_tickets: stats.openTickets,
      active_module: "command-center",
      workspace_mode: workspaceMode,
      projects: projects.map((p) => ({
        id: p.id, name: p.name, cloud: p.cloud, status: p.status,
        arch_count: p.environments.reduce((a, e) => a + e.architectures.length, 0),
      })),
    },
  );
  const activity = useMemo(() => deriveActivity(projects), [projects]);
  const recentProjects = useMemo(
    () => [...projects].sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()).slice(0, 5),
    [projects],
  );

  return (
    <div className="min-h-full w-full surface-premium relative">
      {/* Aurora hero — violet/fuchsia/indigo drift behind the top of
          the page. Anchored to roughly the height of the hero +
          KPI strip so it fades out before the activity row. */}
      <div aria-hidden className="absolute inset-x-0 top-0 h-[520px] overflow-hidden pointer-events-none">
        <div className="aurora-hero" />
      </div>
      <div className="relative mx-auto max-w-7xl px-6 sm:px-8 py-8 lg:py-10 flex flex-col gap-6">

        {/* ── Live status pill (top-right, mirrors the MATRIX
            Code Quality home's "Live · Production" affordance) ── */}
        <div className="flex items-center justify-between gap-3">
          <span className="pill">
            <span className="pill-dot pulse-soft" style={{ background: "var(--brand-emerald)" }} />
            Live · Production
          </span>
          {/* Always-visible direct path to the create form. Uses <Link>
              so navigation can't be swallowed by an upstream click
              handler or a stale useMemo closure — the address bar
              clicks the URL natively and React Router intercepts. */}
          <Link
            to="/projects"
            className="shrink-0 inline-flex items-center gap-1.5 rounded-md bg-foreground text-background px-3 py-1.5 text-xs font-semibold hover:opacity-90 transition-opacity"
          >
            <Plus className="h-3.5 w-3.5" />
            New project
          </Link>
        </div>

        {/* ── Greeting ───────────────────────────────────────── */}
        <motion.section
          initial={reduced ? false : { opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: [0.4, 0, 0.2, 1] }}
          className="flex items-start gap-3"
        >
          <div className="flex-1 min-w-0 flex flex-col gap-1.5">
            <p
              className="text-[10.5px] font-bold uppercase tracking-[0.22em] inline-flex items-center gap-1.5"
              style={{
                color: workspaceMode === "operate"
                  ? "var(--color-agent-l1ops)"
                  : "var(--color-agent-infra)",
              }}
            >
              <Sparkles className="h-3 w-3" />
              COMMAND CENTER · {workspaceMode.toUpperCase()}
            </p>
            <h1 className="text-[40px] sm:text-[48px] font-semibold tracking-tight leading-[1.05]">
              {greeting},{" "}
              <span className="gradient-brand">{firstName || "engineer"}</span>.
            </h1>
            <p className="text-sm text-muted-foreground max-w-2xl">
              {workspaceMode === "operate" ? (
                <>Operate journey — what's running, what's drifting, what needs you.</>
              ) : (
                <>Build journey — what you're shipping, where the next plan is waiting.</>
              )}
              {org && (
                <> · <span className="text-foreground font-medium">{org.name}</span>
                  {workspace && <> · <span className="text-foreground">{workspace.name}</span></>}
                </>
              )}
            </p>
          </div>
        </motion.section>

        {/* ── KPI strip — mode-aware ─────────────────────────── */}
        <section className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
          {kpisForMode({ mode: workspaceMode, stats }).map((k) => (
            <KpiTile key={k.label} {...k} />
          ))}
        </section>

        {/* ── Agent strip — "Powered by your AI agents", mirrors
            the MATRIX Code Quality "Powered by 5 scanners" row.
            These are the six backend agent modules actually wired
            in this build — same count the topbar's "6 / 6" health
            ping references. Identity colours come from the
            --color-agent-* tokens (one hue per agent, per ADR-005). ── */}
        <section className="flex flex-col items-center gap-3 py-2">
          <p className="text-[10px] font-bold uppercase tracking-[0.22em] text-muted-foreground">
            Powered by 6 AI agents
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <AgentPill label="Architect"        accent="var(--color-agent-infra)"     detail="Designs cloud" />
            <AgentPill label="Security"         accent="var(--color-agent-security)"  detail="Gates every write" />
            <AgentPill label="GitOps"           accent="var(--color-agent-cicd)"      detail="Pushes + promotes" />
            <AgentPill label="L1 Ops"           accent="var(--color-agent-l1ops)"     detail="Triages tickets" />
            <AgentPill label="Quality"          accent="var(--color-agent-quality)"   detail="Lints IaC + CI" />
            <AgentPill label="Platform Engineer" accent="var(--brand-violet)"          detail="Plain-English ops" />
          </div>
        </section>

        {/* ── Row 2 · AI suggestion (Next Best Action) ─────── */}
        <section>
          <AiSuggestionCard
            suggestion={suggestion}
            onPrimary={() => navigate(suggestion.primary.route)}
            live={live}
            onOpenMatrixAi={() => navigate("/matrix-ai")}
          />
        </section>

        {/* ── Row 3 · Activity + Recent projects ─────────────── */}
        <section className="grid grid-cols-1 lg:grid-cols-5 gap-4">
          <div className="lg:col-span-3">
            <ActivityCard events={activity} />
          </div>
          <div className="lg:col-span-2">
            <RecentProjects
              projects={recentProjects}
              onPick={(p) => {
                setActiveProjectId(p.id);
                navigate(`/p/${p.id}`);
              }}
            />
          </div>
        </section>

        {/* ── Row 4 · "From plan to live in minutes" — mirrors the
            MATRIX Code Quality home's numbered flow. Four steps with
            connecting line, each step is a real surface in this
            product (Architecture Studio → Approval Inbox → GitOps
            Hub / Infra Studio → Operations). Numbers are bold,
            connections are subtle. ── */}
        <FlowStrip />

        {/* ── Row 5 · Spotlight block — the value pitch in one
            sentence, with four feature pills. Mirrors the "Built
            for engineering teams at scale" block. Reads as a
            sponsored highlight, not a marketing splash. ── */}
        <SpotlightBlock />

      </div>
    </div>
  );
}


// ── KPI tile (v2 — mode-aware strip of 5) ───────────────────────


interface KpiSpec {
  label: string;
  value: string;
  delta: string;
  /** CSS color for the delta line — pass/warn/fail signals. */
  deltaColor: string;
  /** Optional left-edge accent token. */
  accent?: string;
  icon?: React.ReactNode;
}


function KpiTile({ label, value, delta, deltaColor, accent, icon }: KpiSpec) {
  // Premium stat tile — `stat-tile-glow` paints a soft accent corner
  // glow that intensifies on hover, `lift-card` adds the 2px lift,
  // `card-premium` carries the subtle top-light + layered shadow.
  // Empty values show as a dimmed em-dash so blank tiles still read
  // as intentional placeholders rather than missing data.
  const isEmpty = value === "—" || value === "" || value == null;
  return (
    <div
      className="relative overflow-hidden rounded-xl card-premium lift-card stat-tile-glow p-4"
      style={accent ? ({ "--tile-accent": accent } as React.CSSProperties) : undefined}
    >
      {accent && (
        <span
          aria-hidden
          className="absolute left-0 top-4 bottom-4 w-[3px] rounded-r"
          style={{ background: accent, opacity: 0.85 }}
        />
      )}
      <div className="flex items-start justify-between gap-2">
        <div className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">
          {label}
        </div>
        {icon && (
          <span style={{ color: accent ?? "var(--color-muted-foreground)" }} className="opacity-80">
            {icon}
          </span>
        )}
      </div>
      <div
        className={
          "mt-2 text-[28px] font-bold tracking-tight tabular-nums leading-none " +
          (isEmpty ? "text-muted-foreground/30" : "")
        }
      >
        {value}
      </div>
      <div className="mt-2 text-[11px] font-medium" style={{ color: deltaColor }}>
        {delta}
      </div>
    </div>
  );
}


// Inline mini-pill used by the "Powered by AI agents" strip. Identity
// color drives the dot + the hover border, matching the agent-dot
// pattern in the sidebar.
function AgentPill({ label, accent, detail }: { label: string; accent: string; detail: string }) {
  return (
    <span className="pill" title={detail}>
      <span className="pill-dot" style={{ background: accent }} />
      <span className="font-medium text-foreground">{label}</span>
      <span className="text-muted-foreground/80">·</span>
      <span>{detail}</span>
    </span>
  );
}


/** Build the 5-KPI strip for the active mode. The Build journey leads
 *  with shipping signals (plans, deploys, pipeline pass rate, IaC, quality).
 *  The Operate journey leads with running signals (uptime, incidents,
 *  drift, cost, decisions/hr). */
function kpisForMode({
  mode, stats,
}: { mode: "build" | "operate"; stats: ComputedStats }): KpiSpec[] {
  const pass = "var(--color-status-pass)";
  const warn = "var(--color-status-warning)";
  const fail = "var(--color-status-fail)";
  const muted = "var(--color-muted-foreground)";
  if (mode === "operate") {
    return [
      {
        label: "UPTIME (30d)", value: "99.94%",
        delta: "SLA 99.9", deltaColor: pass,
        accent: "var(--color-status-pass)",
        icon: <ShieldCheck className="h-3.5 w-3.5" />,
      },
      {
        label: "OPEN INCIDENTS", value: String(stats.openTickets),
        delta: stats.openTickets > 0 ? "needs triage" : "all clear",
        deltaColor: stats.openTickets > 0 ? warn : pass,
        accent: stats.openTickets > 0
          ? "var(--color-status-warning)"
          : "var(--color-status-pass)",
        icon: <AlertTriangle className="h-3.5 w-3.5" />,
      },
      {
        label: "DRIFT", value: "—",
        delta: "Connect a cloud to track",
        deltaColor: muted,
        accent: "var(--color-agent-l1ops)",
        icon: <Activity className="h-3.5 w-3.5" />,
      },
      {
        label: "COST MTD", value: stats.mtdSpend,
        delta: stats.spendTrend, deltaColor: muted,
        accent: "var(--color-agent-finops)",
        icon: <DollarSign className="h-3.5 w-3.5" />,
      },
      {
        label: "DECISIONS / HR", value: "—",
        delta: "Security + L1 Ops agents",
        deltaColor: muted,
        accent: "var(--color-agent-security)",
        icon: <Zap className="h-3.5 w-3.5" />,
      },
    ];
  }
  // BUILD
  return [
    {
      label: "PROJECTS", value: String(stats.totalProjects),
      delta: stats.readyProjects > 0 ? `${stats.readyProjects} ready` : "All draft",
      deltaColor: muted,
      accent: "var(--color-status-purple)",
      icon: <FolderOpen className="h-3.5 w-3.5" />,
    },
    {
      label: "PLANS WAITING", value: "—",
      delta: "Wire Infra Composer", deltaColor: muted,
      accent: "var(--color-agent-infra)",
      icon: <Inbox className="h-3.5 w-3.5" />,
    },
    {
      label: "LAST ACTIVITY", value: stats.lastDeployRel,
      delta: stats.lastDeployBranch ?? "—",
      deltaColor: muted,
      accent: "var(--color-status-info)",
      icon: <GitBranch className="h-3.5 w-3.5" />,
    },
    {
      label: "PIPELINE PASS", value: "—",
      delta: "Last 7d", deltaColor: muted,
      accent: "var(--color-agent-cicd)",
      icon: <Workflow className="h-3.5 w-3.5" />,
    },
    {
      label: "QUALITY", value: "—",
      delta: "Avg score", deltaColor: muted,
      accent: "var(--color-agent-quality)",
      icon: <TrendingUp className="h-3.5 w-3.5" />,
    },
  ];
}


// ── AI suggestion ────────────────────────────────────────────────


interface Suggestion {
  id: string;
  title: string;
  body: string;
  /** Provenance label shown above the title — e.g. "Matrix Advisor". */
  source: string;
  primary: { label: string; route: string };
}


interface LiveSuggestionState {
  status: "deterministic" | "loading" | "ready" | "error";
  response: { summary: string; recommended_action: string; cost_usd: number; model: string } | null;
  regenerate: () => void;
}

function AiSuggestionCard({
  suggestion, onPrimary, live, onOpenMatrixAi,
}: {
  suggestion: Suggestion;
  onPrimary: () => void;
  live: LiveSuggestionState;
  onOpenMatrixAi: () => void;
}) {
  // Once the live AI response lands, swap the card's title + body to
  // the LLM's `summary` + `recommended_action`. The deterministic
  // version is the first-paint fallback so the card never blanks.
  const isLive = live.status === "ready" && live.response;
  const title = isLive ? live.response!.summary : suggestion.title;
  const body = isLive ? live.response!.recommended_action : suggestion.body;
  return (
    <Card className="relative p-5 overflow-hidden h-full lift-card border-status-purple/25">
      {/* Brand gradient corner-glows — two soft radial washes,
          violet on top-left + fuchsia on top-right, give the AI
          suggestion card visible premium identity vs the
          surrounding cards. The card surface stays neutral; the
          glow does the work. */}
      <div
        aria-hidden
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            "radial-gradient(420px 240px at 0% 0%, color-mix(in oklab, var(--brand-violet) 16%, transparent) 0%, transparent 65%), radial-gradient(380px 220px at 100% 0%, color-mix(in oklab, var(--brand-fuchsia) 14%, transparent) 0%, transparent 65%)",
        }}
      />
      <div className="relative flex items-start gap-4">
        <span
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-white shadow-lg"
          style={{
            background:
              "linear-gradient(135deg, var(--brand-violet) 0%, var(--brand-fuchsia) 60%, var(--brand-indigo) 100%)",
            boxShadow: "0 8px 24px -8px color-mix(in oklab, var(--brand-violet) 60%, transparent)",
          }}
        >
          <Sparkles className="h-5 w-5" />
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <div className="text-[10.5px] font-medium uppercase tracking-[0.14em] text-muted-foreground inline-flex items-center gap-1.5">
              <Wand2 className="h-2.5 w-2.5 text-status-purple" />
              {isLive ? `Matrix AI · ${live.response!.model}` : suggestion.source}
            </div>
            {/* Live-status pip — gives the user a tiny signal that the
                card is more than rule-based without being noisy. */}
            <span
              className={
                "shrink-0 inline-flex items-center gap-1 text-[10px] font-medium " +
                (isLive
                  ? "text-status-pass"
                  : live.status === "loading"
                  ? "text-muted-foreground"
                  : "text-muted-foreground/70")
              }
              title={
                isLive
                  ? `Live · cost $${live.response!.cost_usd.toFixed(4)}`
                  : live.status === "loading"
                  ? "Matrix AI is reasoning…"
                  : live.status === "error"
                  ? "Live AI offline — showing rule-based fallback"
                  : "Initialising…"
              }
            >
              <span
                className={
                  "h-1.5 w-1.5 rounded-full " +
                  (isLive
                    ? "bg-status-pass animate-pulse"
                    : live.status === "loading"
                    ? "bg-status-info animate-pulse"
                    : "bg-muted-foreground/30")
                }
              />
              {isLive ? "LIVE" : live.status === "loading" ? "thinking" : "fallback"}
            </span>
          </div>
          <h2 className="mt-1.5 text-[17px] font-semibold tracking-tight">{title}</h2>
          <p className="mt-1 text-[13.5px] text-muted-foreground max-w-prose leading-relaxed">
            {body}
          </p>
          <div className="mt-4 flex items-center gap-2">
            {/* Primary CTA uses <Link> so the click is a native anchor
                intercept by React Router rather than a programmatic
                navigate(). Bulletproof against stale closures or
                event-handler swallowing. */}
            <Link
              to={suggestion.primary.route}
              onClick={onPrimary}
              className="group inline-flex items-center gap-1.5 rounded-md text-white text-[13px] font-medium px-3.5 py-1.5 transition-all hover:brightness-110 active:scale-[0.98]"
              style={{
                background:
                  "linear-gradient(135deg, var(--brand-violet) 0%, var(--brand-fuchsia) 100%)",
                boxShadow:
                  "0 6px 18px -6px color-mix(in oklab, var(--brand-violet) 60%, transparent)",
              }}
            >
              {suggestion.primary.label}
              <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
            </Link>
            <button
              type="button"
              onClick={onOpenMatrixAi}
              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-transparent text-muted-foreground hover:text-foreground hover:border-foreground/30 text-[13px] px-3 py-1.5 transition-all"
            >
              Ask Matrix AI
            </button>
            <button
              type="button"
              onClick={live.regenerate}
              title="Re-run the live suggestion"
              className="ml-auto text-[11px] text-muted-foreground/80 hover:text-foreground transition-colors"
            >
              Regenerate
            </button>
          </div>
        </div>
      </div>
    </Card>
  );
}


// ── Activity feed ────────────────────────────────────────────────


interface ActivityEvent {
  id: string;
  ts: string;
  who: string;
  icon: React.ReactNode;
  message: React.ReactNode;
  routeTo?: string;
}


function ActivityCard({ events }: { events: ActivityEvent[] }) {
  return (
    <Card className="p-5 h-full">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <span
            className="inline-flex h-6 w-6 items-center justify-center rounded-md"
            style={{
              background: "color-mix(in oklab, var(--brand-indigo) 14%, transparent)",
              color: "var(--brand-indigo)",
            }}
          >
            <Activity className="h-3.5 w-3.5" />
          </span>
          <div className="text-[11px] uppercase tracking-[0.16em] text-foreground font-semibold">
            Recent activity
          </div>
        </div>
        <Link to="/" className="text-[11px] text-muted-foreground hover:text-foreground inline-flex items-center gap-0.5 transition-colors">
          View all <ArrowRight className="h-3 w-3" />
        </Link>
      </div>
      {events.length === 0 ? (
        <div className="text-center py-10 text-[12.5px] text-muted-foreground">
          <span
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl mb-3"
            style={{
              background:
                "linear-gradient(135deg, color-mix(in oklab, var(--brand-indigo) 18%, transparent), color-mix(in oklab, var(--brand-violet) 12%, transparent))",
              color: "var(--brand-indigo)",
            }}
          >
            <Activity className="h-5 w-5" />
          </span>
          <div>Activity will land here once projects start moving.</div>
        </div>
      ) : (
        <ul className="space-y-3">
          {events.map((e) => (
            <li key={e.id} className="group flex items-start gap-3 rounded-lg px-2 py-1.5 -mx-2 hover:bg-secondary/30 transition-colors">
              <span
                className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md ring-1 transition-colors"
                style={{
                  background: "color-mix(in oklab, var(--brand-indigo) 10%, transparent)",
                  borderColor: "color-mix(in oklab, var(--brand-indigo) 25%, transparent)",
                  color: "var(--brand-indigo)",
                }}
              >
                {e.icon}
              </span>
              <div className="flex-1 min-w-0">
                <div className="text-[13px] leading-snug text-foreground">{e.message}</div>
                <div className="text-[11px] text-muted-foreground mt-0.5">
                  <span className="font-medium text-foreground/80">{e.who}</span>
                  <span className="text-muted-foreground/60"> · {formatRelative(e.ts)}</span>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}


// ── Recent projects rail ─────────────────────────────────────────


function RecentProjects({
  projects, onPick,
}: { projects: Project[]; onPick: (p: Project) => void }) {
  return (
    <Card className="p-5 h-full">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <span
            className="inline-flex h-6 w-6 items-center justify-center rounded-md"
            style={{
              background: "color-mix(in oklab, var(--brand-violet) 14%, transparent)",
              color: "var(--brand-violet)",
            }}
          >
            <FolderOpen className="h-3.5 w-3.5" />
          </span>
          <div className="text-[11px] uppercase tracking-[0.16em] text-foreground font-semibold">
            Recent projects
          </div>
        </div>
        <Link to="/projects" className="text-[11px] text-muted-foreground hover:text-foreground inline-flex items-center gap-0.5 transition-colors">
          View all <ArrowRight className="h-3 w-3" />
        </Link>
      </div>
      {projects.length === 0 ? (
        <div className="text-center py-10 text-[12.5px] text-muted-foreground">
          <span
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl mb-3"
            style={{
              background:
                "linear-gradient(135deg, color-mix(in oklab, var(--brand-violet) 18%, transparent), color-mix(in oklab, var(--brand-indigo) 12%, transparent))",
              color: "var(--brand-violet)",
            }}
          >
            <FolderOpen className="h-5 w-5" />
          </span>
          <div>No projects yet — create your first from the actions above.</div>
        </div>
      ) : (
        <ul className="space-y-2">
          {projects.map((p) => {
            const meta = CLOUD_META[p.cloud];
            const archCount = (p.environments ?? []).reduce(
              (acc, e) => acc + (e.architectures?.length ?? 0), 0,
            );
            const envCount = (p.environments ?? []).length;
            // Status color — driven by the project's stored status.
            // Defaults to the brand emerald for "ready" / live; the
            // rest map to amber/info so the dot never reads as a fail.
            const statusColor =
              p.status === "ready"
                ? "var(--brand-emerald)"
                : p.status === "generating"
                ? "var(--brand-fuchsia)"
                : "var(--brand-indigo)";
            return (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => onPick(p)}
                  className="group relative flex items-center gap-3 w-full rounded-lg border border-border/60 bg-card/40 hover:bg-card hover:border-status-purple/40 px-3 py-2.5 transition-all duration-200 text-left hover:-translate-y-px hover:shadow-md overflow-hidden"
                  style={{
                    backgroundImage:
                      "radial-gradient(40% 100% at 0% 50%, color-mix(in oklab, " + meta.color + " 8%, transparent) 0%, transparent 60%)",
                  }}
                >
                  <span
                    className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-[12px] font-bold uppercase ring-1 transition-all group-hover:scale-105 shadow-sm"
                    style={{
                      background: `linear-gradient(135deg, ${meta.color}40, ${meta.color}15)`,
                      color: meta.color,
                      borderColor: meta.color + "55",
                    } as React.CSSProperties}
                  >
                    {meta.label.slice(0, 1)}
                  </span>
                  <span className="flex-1 min-w-0 leading-tight">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[13px] font-semibold text-foreground truncate">{p.name}</span>
                      <span
                        className="h-1.5 w-1.5 rounded-full shrink-0 pulse-soft"
                        style={{ background: statusColor }}
                        title={`Status: ${p.status}`}
                      />
                    </div>
                    <div className="text-[11px] text-muted-foreground truncate mt-1 flex items-center gap-1.5">
                      <span
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium"
                        style={{
                          background: meta.color + "1a",
                          color: meta.color,
                        }}
                      >
                        {meta.label}
                      </span>
                      {envCount > 0 && (
                        <span
                          className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium"
                          style={{
                            background: "color-mix(in oklab, var(--brand-indigo) 10%, transparent)",
                            color: "var(--brand-indigo)",
                          }}
                        >
                          {envCount} env
                        </span>
                      )}
                      {archCount > 0 && (
                        <span
                          className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium"
                          style={{
                            background: "color-mix(in oklab, var(--brand-violet) 10%, transparent)",
                            color: "var(--brand-violet)",
                          }}
                        >
                          {archCount} arch{archCount === 1 ? "" : "s"}
                        </span>
                      )}
                      <span className="text-muted-foreground/60 ml-auto">{formatRelative(p.updatedAt)}</span>
                    </div>
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 text-muted-foreground/50 group-hover:text-status-purple group-hover:translate-x-0.5 transition-all shrink-0" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}


// ── Stat computation ─────────────────────────────────────────────


interface ComputedStats {
  totalProjects: number;
  readyProjects: number;
  hasCloud: boolean;
  openTickets: number;
  lastDeployRel: string;
  lastDeployBranch: string | null;
  mtdSpend: string;
  spendUp: boolean;
  spendTrend: string;
}


function computeStats(projects: Project[]): ComputedStats {
  // Project counts
  const total = projects.length;
  const ready = projects.filter((p) => p.status === "ready").length;
  // Cloud connection — heuristic: any project's environments[].cloudConnection
  // field would be the truth in Q2; for now we check for an
  // environments-array-non-empty as a proxy for "has set things up."
  const hasCloud = projects.some((p) => (p.environments ?? []).length > 0);

  // Open tickets — read from the L1 tickets store if present.
  const openTickets = readOpenTicketsCount();

  // Last deploy — heuristic from project updatedAt for now. Real
  // deploy history lives in GitOps Hub (future).
  const lastUpdate = projects.reduce<string | null>(
    (acc, p) => (!acc || new Date(p.updatedAt) > new Date(acc) ? p.updatedAt : acc),
    null,
  );
  // ``lastDeployRel`` was previously labelled "Last deploy" but the
  // source is `project.updatedAt` — not a real deployment event. We
  // renamed the stat to "Last activity" (caller side) and the
  // sub-text now says how to wire real deploys.
  const lastDeployRel = lastUpdate ? formatRelative(lastUpdate) : "No activity yet";
  const lastDeployBranch = lastUpdate
    ? "Project edit time — no real deploy events yet"
    : null;

  // MTD spend — honest empty state until a real cloud-billing
  // connector lands. Don't fabricate a number.
  const mtdSpend = "$—";
  const spendUp = false;
  const spendTrend = hasCloud ? "Connect billing API to track" : "Connect a cloud to track";

  return {
    totalProjects: total,
    readyProjects: ready,
    hasCloud,
    openTickets,
    lastDeployRel,
    lastDeployBranch,
    mtdSpend,
    spendUp,
    spendTrend,
  };
}


/** Read open ticket count from the L1 tickets store without importing
 *  it directly (the store may evolve; this stays decoupled). */
function readOpenTicketsCount(): number {
  if (typeof localStorage === "undefined") return 0;
  try {
    const raw = localStorage.getItem("matrix.tickets.v1");
    if (!raw) return 0;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return 0;
    return parsed.filter((t: { status?: string }) =>
      t.status === "open" || t.status === "triaging" || t.status === "in_progress"
    ).length;
  } catch {
    return 0;
  }
}


// ── AI suggestion picker (local, deterministic) ──────────────────


function pickSuggestion({
  projects, hasCloud, openTickets, mode = "hybrid",
}: { projects: Project[]; hasCloud: boolean; openTickets: number; mode?: "build" | "operate" | "hybrid" }): Suggestion {
  // Operate mode leads with operational signals first; Build / Hybrid
  // leads with design + cloud-connect signals. Same priority ladder
  // either way — tighter rules at the top.

  if (mode === "operate" && openTickets > 0) {
    return {
      id: "triage-tickets",
      source: "Matrix AI · Autonomous Responder",
      title: `${openTickets} ticket${openTickets === 1 ? "" : "s"} waiting on triage`,
      body: "The Triage agent classifies each, routes to the right domain handler, and proposes an approval-gated mitigation plan.",
      primary: { label: "Open the queue", route: "/operations" },
    };
  }

  if (projects.length === 0) {
    return {
      id: "create-first",
      source: "Matrix AI · Principal Engineer",
      title: "Create your first project to get started",
      body: "Describe what you want to build. Matrix AI chains the project + a starter architecture + IaC + a PR — you approve each step inline.",
      // /projects is the project list with the inline create-project
      // form. ``/`` is this very Command Center; routing back to ``/``
      // would no-op (same address, no navigate-side-effect).
      primary: { label: "Start a project", route: "/projects" },
    };
  }

  if (mode === "operate" && !hasCloud) {
    return {
      id: "connect-cloud-operate",
      source: "Matrix AI · Autonomous Responder",
      title: "Connect a cloud to unlock live remediation",
      body: "Once a cloud account is connected (read-only first), the SRE agent correlates logs + metrics + recent deploys to root-cause incidents automatically.",
      primary: { label: "Connect a cloud", route: "/cloud-assessment" },
    };
  }

  if (projects.length > 0 && !hasCloud) {
    return {
      id: "connect-cloud",
      source: "Matrix AI · Principal Engineer",
      title: "Connect a cloud account to unlock live scans",
      body: "Once a cloud account is connected (read-only at first), inventory + cost + CAF findings flow into every project automatically.",
      primary: { label: "Connect a cloud", route: "/cloud-assessment" },
    };
  }

  if (openTickets > 0) {
    return {
      id: "triage-tickets",
      source: "Matrix AI · L1 Operations",
      title: `${openTickets} ticket${openTickets === 1 ? "" : "s"} waiting on triage`,
      body: "The Triage agent has suggested runbook matches for each. Walk through the queue and approve the ones you want auto-executed.",
      primary: { label: "Open the queue", route: "/operations" },
    };
  }

  if (mode === "operate") {
    return {
      id: "audit-drift",
      source: "Matrix AI · Autonomous Responder",
      title: "Run a drift audit across connected clouds",
      body: "Compare live cloud state against the codified architectures + policies. Anything that drifted shows up as an action card you can approve.",
      primary: { label: "Run drift audit", route: "/cloud-assessment" },
    };
  }

  // Weekly catch-up suggestion — for a calm "nothing on fire" landing.
  // Routes to the project list so the user picks which project's
  // architecture to review (and so the CTA actually navigates, not
  // no-ops on the home).
  return {
    id: "weekly-review",
    source: "Matrix AI · Principal Engineer",
    title: "Run your weekly architecture review",
    body: "A 3-minute pass: every project's CAF + Well-Architected score, drift since last week, and any policy bundles that didn't ship.",
    primary: { label: "Review now", route: "/projects" },
  };
}


// ── Activity derivation (compose from project updatedAt) ─────────


function deriveActivity(projects: Project[]): ActivityEvent[] {
  // For first-paint we synthesise events from the most recent project
  // updates. Real cross-module activity (workflow runs, ticket events,
  // commits) lands in a follow-up commit that aggregates from the
  // relevant stores.
  return [...projects]
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
    .slice(0, 6)
    .map((p, i) => ({
      id: `${p.id}-${i}`,
      ts: p.updatedAt,
      who: p.owner || "—",
      icon: i % 3 === 0 ? <Cog className="h-3.5 w-3.5" /> :
            i % 3 === 1 ? <Rocket className="h-3.5 w-3.5" /> :
                          <ShieldCheck className="h-3.5 w-3.5" />,
      message: (
        <>
          <span className="text-muted-foreground">Updated</span>{" "}
          <span className="font-medium">{p.name}</span>{" "}
          <span className="text-muted-foreground">on {CLOUD_META[p.cloud].label}</span>
        </>
      ),
    }));
}


// ── Helpers ──────────────────────────────────────────────────────


function timeOfDayGreeting(): string {
  const h = new Date().getHours();
  if (h < 5)  return "Working late";
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  if (h < 22) return "Good evening";
  return "Welcome back";
}


function firstNameFromSession(session: { email: string; name: string } | null): string {
  if (!session) return "";
  if (session.name) {
    const first = session.name.trim().split(/\s+/)[0];
    if (first) return first;
  }
  const local = session.email.split("@")[0] ?? "";
  const guess = local.split(/[._-]+/)[0] ?? "";
  return guess.charAt(0).toUpperCase() + guess.slice(1);
}


// ─────────────────────────────────────────────────────────────────
//  FlowStrip — "How Matrix delivers" 4-step numbered process.
//  Mirrors the MATRIX Code Quality home's "PR → insight" diagram.
//  Each step is a real surface in the product, so the strip is
//  also a navigation hint, not just a marketing flourish.
// ─────────────────────────────────────────────────────────────────

interface FlowStep {
  n: string;
  title: string;
  body: string;
  icon: React.ComponentType<{ className?: string }>;
  accent: string;
}

const FLOW_STEPS: FlowStep[] = [
  {
    n: "1",
    title: "Describe",
    body: "Talk to the AI in plain English. Matrix drafts a project plan with intent, constraints, and target cloud.",
    icon: FileText,
    accent: "var(--brand-violet)",
  },
  {
    n: "2",
    title: "Design",
    body: "Architecture Studio turns the plan into a CAF-validated topology + real Terraform you can read line by line.",
    icon: Network,
    accent: "var(--brand-fuchsia)",
  },
  {
    n: "3",
    title: "Approve",
    body: "Security Agent gates every cloud-mutating action. Nothing writes to your sub without a human OK in the Inbox.",
    icon: ShieldCheck,
    accent: "var(--brand-indigo)",
  },
  {
    n: "4",
    title: "Deploy",
    body: "Real `terraform apply` runs against your connection. State lands in your storage account. Audit row links the diff.",
    icon: Rocket,
    accent: "var(--brand-purple)",
  },
];

function FlowStrip() {
  return (
    <section className="relative py-8 flex flex-col items-center gap-8">
      <div className="text-center">
        <p className="text-[10.5px] font-bold uppercase tracking-[0.22em]" style={{ color: "var(--brand-violet)" }}>
          HOW MATRIX DELIVERS
        </p>
        <h2 className="mt-2 text-2xl sm:text-3xl font-semibold tracking-tight">
          From idea to live cloud, in four steps.
        </h2>
      </div>

      <div className="relative w-full max-w-5xl">
        {/* Connecting line behind the icons — hairline gradient that
            mirrors the brand palette. Hidden on small screens where
            the steps stack vertically. */}
        <div
          aria-hidden
          className="hidden md:block absolute top-7 left-[12%] right-[12%] h-px"
          style={{
            background:
              "linear-gradient(90deg, transparent 0%, color-mix(in oklab, var(--brand-violet) 35%, transparent) 20%, color-mix(in oklab, var(--brand-fuchsia) 35%, transparent) 50%, color-mix(in oklab, var(--brand-indigo) 35%, transparent) 80%, transparent 100%)",
          }}
        />
        <div className="relative grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-6 sm:gap-4">
          {FLOW_STEPS.map((s) => (
            <FlowNode key={s.n} step={s} />
          ))}
        </div>
      </div>
    </section>
  );
}

function FlowNode({ step }: { step: FlowStep }) {
  const Icon = step.icon;
  return (
    <div className="flex flex-col items-center text-center gap-2.5 group cursor-default">
      {/* Numbered circular icon with gradient face + hover scale. The
          number sits in a tiny badge top-right so the icon stays the
          focal point. */}
      <div className="relative">
        <span
          className="inline-flex h-14 w-14 items-center justify-center rounded-full text-white shadow-lg transition-transform duration-200 group-hover:scale-110"
          style={{
            background: `linear-gradient(135deg, ${step.accent} 0%, color-mix(in oklab, ${step.accent} 60%, var(--brand-fuchsia)) 100%)`,
            boxShadow: `0 8px 24px -8px color-mix(in oklab, ${step.accent} 60%, transparent)`,
          }}
        >
          <Icon className="h-6 w-6" />
        </span>
        <span
          className="absolute -top-1 -right-1 inline-flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-bold ring-2 ring-background"
          style={{ background: step.accent, color: "white" }}
        >
          {step.n}
        </span>
      </div>
      <div className="text-sm font-semibold tracking-tight text-foreground">{step.title}</div>
      <p className="text-[11.5px] text-muted-foreground leading-relaxed max-w-[14rem]">
        {step.body}
      </p>
    </div>
  );
}


// ─────────────────────────────────────────────────────────────────
//  SpotlightBlock — the value-pitch + four-feature-pill block.
//  Mirrors the MATRIX Code Quality "Built for engineering teams at
//  scale" surface. The pills are CLAIMS Matrix can defend with code
//  (each one ties to an actual feature in this build).
// ─────────────────────────────────────────────────────────────────

interface SpotlightPill {
  label: string;
  color: string;
}

const SPOTLIGHT_PILLS: SpotlightPill[] = [
  { label: "Real Terraform — not LLM HCL", color: "var(--brand-violet)" },
  { label: "Human-gated cloud writes", color: "var(--brand-indigo)" },
  { label: "Customer-owned state",      color: "var(--brand-fuchsia)" },
  { label: "Per-env cost projection",   color: "var(--brand-purple)" },
];

function SpotlightBlock() {
  return (
    <section className="relative py-4">
      <div className="relative overflow-hidden rounded-2xl border border-border bg-card/40">
        {/* Glow corners — soft violet top-left + fuchsia bottom-right
            so the block reads as a "premium" sponsored panel. */}
        <div
          aria-hidden
          className="absolute inset-0 pointer-events-none"
          style={{
            background:
              "radial-gradient(50% 80% at 0% 0%, color-mix(in oklab, var(--brand-violet) 14%, transparent) 0%, transparent 60%), radial-gradient(50% 80% at 100% 100%, color-mix(in oklab, var(--brand-fuchsia) 12%, transparent) 0%, transparent 60%)",
          }}
        />
        <div className="relative p-6 sm:p-8 flex flex-col gap-4">
          <span className="pill self-start">
            <Sparkles className="h-3 w-3" style={{ color: "var(--brand-violet)" }} />
            Built for platform engineering teams
          </span>
          <h2 className="text-xl sm:text-2xl font-semibold tracking-tight leading-tight">
            Generic IaC pipelines tell you a deploy failed.{" "}
            <span className="gradient-brand">Matrix tells you why,</span>{" "}
            what to fix, and where the next safe move is.
          </h2>
          <p className="text-[13.5px] text-muted-foreground leading-relaxed max-w-3xl">
            Large platform teams move dozens of cloud changes a day across many
            subscriptions. Matrix gives every change an AI-reviewed verdict,
            every approval an audit-row, and every deploy a real terraform plan
            — so the engineering lead, security reviewer, and on-call SRE all
            read the same story from the same numbers.
          </p>
          <div className="flex flex-wrap gap-2 mt-1">
            {SPOTLIGHT_PILLS.map((p) => (
              <span key={p.label} className="pill">
                <span className="pill-dot" style={{ background: p.color }} />
                {p.label}
              </span>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
