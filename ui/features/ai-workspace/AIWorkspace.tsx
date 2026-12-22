// Project Hub — landing surface for `/p/:projectId`.
//
// Design intent (2026-06-24 redesign): each project is a self-contained
// workspace. When the user enters a project this hub orients them in
// two seconds: where the project is in its lifecycle (plan → build →
// ship), what changed since last visit, and what to do next. The plan
// editor + dashboard still live behind tabs so heavy work isn't lost,
// but the default landing reads as a status console, not a form.
//
// IA restriction (founder direction, 2026-05-29): from inside a
// project the user does NOT see other projects' data. Cross-project
// navigation lives only at the home / org window. This page honours
// that — every section is scoped to the single active project.
//
// Three tabs:
//   • Hub      — the landing view (this file's main render)
//   • Planning — the plan editor (lock / unlock / AI assist)
//   • Dashboard — per-project, customisable widgets
import { useEffect, useMemo, useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";
import {
    Plus, ArrowRight, ShieldCheck, CheckCircle2, LayoutDashboard,
    Pencil, Copy, Trash2, FilePlus, Settings, FileText, FolderTree,
    Network, Database, GitBranch, Activity, Lock, Clock,
    Sparkles,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Badge } from "../../components/ui/badge";
import { MatrixCat } from "../../components/ui/matrix-cat";
import { ConfettiBurst } from "../../components/ui/confetti-burst";
import { Dashboard } from "../dashboard/Dashboard";
import {
    useActiveProject, setActiveArch, setPlanLocked,
    addArchitecture, updateArchitecture, removeArchitecture, ARCHITECTURE_PRESETS, CLOUD_META,
    type Cloud, type Project, type Architecture, type Environment,
} from "../../lib/projects";
import { buildProjectArchitecture } from "../architecture-studio/sample-arch";
import { ARCH_KINDS, buildArchitectureFromKind, type ArchitectureKind } from "../architecture-studio/arch-templates";
import { planToPrompt } from "./plan-gen";
import { ProjectPlan } from "./ProjectPlan";
import { ProjectSettingsModal } from "./ProjectSettingsModal";
import { CommentsThread } from "../../components/comments/CommentsThread";

// Per-kind icon — ArchKindMeta itself doesn't carry one, so this stays
// at the consumer (the hub) where it's actually displayed.
const KIND_ICON: Record<ArchitectureKind, LucideIcon> = {
    blank:          FilePlus,
    infrastructure: Network,
    data:           Database,
    cicd:           GitBranch,
    monitoring:     Activity,
    security:       Lock,
};

// Hub + Dashboard merged into one workspace tab (2026-06-24). The
// dashboard's KPI + cost widgets now render inside ProjectHub directly,
// after the architectures section. Legacy `?tab=dashboard` URLs map to
// the same view via parseTab below.
type Tab = "hub" | "planning";
const TABS: { id: Tab; label: string; icon: LucideIcon }[] = [
    { id: "hub",       label: "Workspace", icon: LayoutDashboard },
    { id: "planning",  label: "Planning",  icon: FileText },
];

export default function AIWorkspace() {
    const active = useActiveProject();
    const [searchParams, setSearchParams] = useSearchParams();
    const initial = parseTab(searchParams.get("tab"));
    const [tab, setTabState] = useState<Tab>(initial);
    const setTab = (t: Tab) => {
        setTabState(t);
        const next = new URLSearchParams(searchParams);
        if (t === "hub") next.delete("tab");
        else next.set("tab", t);
        setSearchParams(next, { replace: true });
    };

    // The ProjectGate upstream guarantees the URL's projectId resolves
    // to a real project, but useActiveProject reads from localStorage
    // and can briefly return null on the very first render before the
    // gate's setActiveProjectId() effect has flushed. Bounce home only
    // if it stays null past that — a single render of "Loading" beats
    // a flicker-redirect.
    if (!active) return <Navigate to="/" replace />;

    return (
        <div className="h-[calc(100vh-3.5rem)] flex flex-col">
            <div className="relative border-b border-border bg-card/40 px-6 pt-5 pb-0 shrink-0 overflow-hidden">
                {/* Soft aurora glow in the header — same brand
                    treatment as the home, scaled down so the project
                    header has the same DNA without dominating. */}
                <div
                    aria-hidden
                    className="absolute inset-0 pointer-events-none"
                    style={{
                        background:
                            "radial-gradient(40% 100% at 0% 0%, color-mix(in oklab, var(--brand-violet) 8%, transparent) 0%, transparent 65%), radial-gradient(30% 100% at 100% 0%, color-mix(in oklab, var(--brand-fuchsia) 6%, transparent) 0%, transparent 65%)",
                    }}
                />
                <div className="relative flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.20em] mb-1.5" style={{ color: "var(--brand-violet)" }}>
                    <FolderTree className="h-3 w-3" /> Project workspace
                </div>
                <ProjectShellHeader project={active} />
                <div className="relative flex items-center gap-1 mt-3 -mb-px">
                    {TABS.map((t) => (
                        <TabButton key={t.id} active={tab === t.id} onClick={() => setTab(t.id)} icon={t.icon} label={t.label} />
                    ))}
                </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto">
                {tab === "hub"      && <ProjectHub project={active} onSwitchTab={setTab} />}
                {tab === "planning" && <PlanningTab project={active} />}
            </div>
        </div>
    );
}

// ── Project shell header ──────────────────────────────────────────────────
function ProjectShellHeader({ project }: { project: Project }) {
    const [settingsOpen, setSettingsOpen] = useState(false);
    return (
        <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-xl font-semibold tracking-tight truncate">{project.name}</h1>
            <CloudBadge cloud={project.cloud} />
            <StatusBadge status={project.status} />
            {project.compliance && project.compliance !== "none" && (
                <Badge variant="outline" className="text-[10px] inline-flex items-center gap-1">
                    <ShieldCheck className="h-2.5 w-2.5" /> {project.compliance}
                </Badge>
            )}
            {project.owner && <Badge variant="outline" className="text-[10px]">{project.owner}</Badge>}
            <button
                onClick={() => setSettingsOpen(true)}
                title="Project settings — rename, edit metadata, archive, delete"
                className="p-1.5 rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground ml-auto"
            >
                <Settings className="h-3.5 w-3.5" />
            </button>
            {settingsOpen && <ProjectSettingsModal project={project} onClose={() => setSettingsOpen(false)} />}
        </div>
    );
}

// Legacy `?tab=dashboard` URLs are common (the page shipped with that
// tab for weeks). Map them to `hub` so existing bookmarks keep working.
function parseTab(raw: string | null): Tab {
    switch (raw) {
        case "planning":  return "planning";
        // `dashboard` is the legacy tab id — the Dashboard widgets
        // now live inside the merged hub view, so we collapse onto it.
        case "dashboard": return "hub";
        // "overview" / "projects" / null all fall through to the hub.
        default:          return "hub";
    }
}

function TabButton({ active, onClick, icon: Icon, label }: {
    active: boolean; onClick: () => void; icon: LucideIcon; label: string;
}) {
    return (
        <button
            onClick={onClick}
            className={`relative inline-flex items-center gap-1.5 px-3 py-2 text-sm transition-colors ${
                active ? "text-foreground font-semibold" : "text-muted-foreground hover:text-foreground"
            }`}
        >
            <Icon className="h-3.5 w-3.5" />
            {label}
            {/* Active underline — gradient violet → fuchsia so the
                tab strip matches the rest of the home/workspace
                brand language instead of a flat purple. */}
            {active && (
                <span
                    aria-hidden
                    className="absolute left-2 right-2 bottom-0 h-[2px] rounded-t"
                    style={{
                        background:
                            "linear-gradient(90deg, var(--brand-violet) 0%, var(--brand-fuchsia) 100%)",
                    }}
                />
            )}
        </button>
    );
}

// ─────────────────────────────────────────────────────────────────────────
//  THE HUB
// ─────────────────────────────────────────────────────────────────────────
// Sections, top-to-bottom:
//   1. StageStrip      — Plan / Build / Ship, with the active stage
//                        emphasised. The page's thesis.
//   2. NextMove        — one sentence + one CTA, derived from stage.
//   3. RecentStrip     — last N events (or empty when none).
//   4. ArchitecturesByEnv — env-grouped grid, click-anywhere navigates.
//   5. Footer          — docs / shortcuts / status.

function ProjectHub({ project, onSwitchTab }: { project: Project; onSwitchTab: (t: Tab) => void }) {
    const navigate = useNavigate();
    const stage = deriveStage(project);
    const stats = useMemo(() => deriveStats(project), [project]);
    const recent = useMemo(() => deriveRecent(project), [project]);
    const totalArchs = stats.archCount;

    // First-create celebration — fires once per session when the user
    // adds the first architecture to a previously-empty project. The
    // burst is positioned over the page so it celebrates the action
    // wherever it happened.
    const [celebrate, setCelebrate] = useState(false);
    useEffect(() => {
        if (!celebrate) return;
        const t = setTimeout(() => setCelebrate(false), 1500);
        return () => clearTimeout(t);
    }, [celebrate]);

    // Open an architecture instantly — same pattern NavigationTree uses
    // (setActiveArch + navigate), so the project workspace updates +
    // the URL switches in one paint, no manual refresh.
    const openArch = (envId: string, archId: string) => {
        setActiveArch(project.id, envId, archId);
        navigate(`/p/${project.id}/architecture`);
    };

    // "Create from plan" — the next-move CTA when a locked plan exists
    // but no architectures yet. Mirrors the LockedPlanBanner's flow.
    const createFromPlan = () => {
        const env = project.environments[0];
        if (!env || !project.plan) return;
        const used = new Set(env.architectures.map((a) => a.name));
        const base = project.name + "-arch";
        let name = base;
        let n = 2;
        while (used.has(name)) name = `${base} ${n++}`;
        const seed = buildProjectArchitecture(project.cloud, planToPrompt(project.plan));
        const a = addArchitecture(project.id, env.id, name, {
            arch: seed, iacFormat: project.iacFormat, prompt: planToPrompt(project.plan),
        });
        setCelebrate(true);
        openArch(env.id, a.id);
    };

    return (
        <div className="relative px-6 py-7 lg:px-10 lg:py-9 max-w-6xl flex flex-col gap-9">
            {celebrate && <ConfettiBurst pieces={28} durationMs={1400} />}

            {/* ── 1. Stage strip ─────────────────────────────────── */}
            <StageStrip stage={stage} stats={stats} />

            {/* ── 2. Next move ───────────────────────────────────── */}
            <NextMove
                project={project}
                stage={stage}
                onPlanClick={() => onSwitchTab("planning")}
                onCreateFromPlan={createFromPlan}
                onOpenArch={openArch}
            />

            {/* ── 3. Recent activity ─────────────────────────────── */}
            {recent.length > 0 && <RecentStrip events={recent} onOpenArch={openArch} />}

            {/* ── 4. Architectures ───────────────────────────────── */}
            {totalArchs === 0 ? (
                <HubEmptyState project={project} onPlanClick={() => onSwitchTab("planning")} onCreateFromPlan={createFromPlan} />
            ) : (
                <ArchitecturesByEnv project={project} onCelebrate={() => setCelebrate(true)} />
            )}

            {/* ── 5. Dashboard widgets (merged from the old Dashboard
                   tab, 2026-06-24). KPI counts + cost summary live here
                   so the user sees the project's data shape on the same
                   page they're working on — no tab-switching to read
                   the numbers. The standalone Dashboard tab is gone. */}
            <Dashboard projectId={project.id} />
        </div>
    );
}

// ── Stage strip ───────────────────────────────────────────────────────────
// Three chips: Plan → Build → Ship. The active stage gets the indigo
// fill + a one-time pulse on mount; completed stages get a green
// check; future stages stay hairline grey. Replaces the "stat tile
// row" template with something that encodes truth about the project's
// position in its lifecycle.

type Stage = "plan" | "build" | "ship";

interface StageInfo {
    id: Stage;
    /** Stage number, displayed as "01", "02", "03". The numbering is
     *  earned here — Matrix projects literally move through this
     *  sequence; the digits are a navigation aid, not decoration. */
    n: string;
    label: string;
    subtitle: string;
    state: "done" | "active" | "future";
}

function StageStrip({ stage, stats }: { stage: Stage; stats: ProjectStats }) {
    const stages: StageInfo[] = [
        {
            id: "plan", n: "01", label: "Plan",
            subtitle: stats.planLocked ? "Locked" : stats.hasObjective ? "Drafting" : "Empty",
            state: stage === "plan" ? "active" : "done",
        },
        {
            id: "build", n: "02", label: "Build",
            subtitle: stats.archCount === 0 ? "No architectures yet" : `${stats.archCount} architecture${stats.archCount === 1 ? "" : "s"}`,
            state: stage === "plan" ? "future" : stage === "build" ? "active" : "done",
        },
        {
            id: "ship", n: "03", label: "Ship",
            subtitle: stats.deployedCount > 0 ? `${stats.deployedCount} deployed` : "Not deployed",
            state: stage === "ship" ? "active" : "future",
        },
    ];

    return (
        <section className="flex flex-col gap-3" aria-label="Project lifecycle stage">
            <h2 className="text-[10px] font-bold uppercase tracking-[0.22em] text-muted-foreground font-mono inline-flex items-center gap-1.5">
                <Sparkles className="h-3 w-3" /> Where this project is
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {stages.map((s, i) => (
                    <StageChip key={s.id} stage={s} index={i} />
                ))}
            </div>
        </section>
    );
}

function StageChip({ stage, index }: { stage: StageInfo; index: number }) {
    const isActive = stage.state === "active";
    const isDone = stage.state === "done";
    return (
        <div
            className={`relative rounded-xl border p-4 overflow-hidden transition-colors lift-card ${
                isActive
                    ? "border-status-purple/40"
                    : isDone
                    ? "border-border bg-card"
                    : "border-dashed border-border/70 bg-card/40"
            }`}
            style={{
                animation: `hub-chip-in 380ms cubic-bezier(.2,.7,.3,1) both`,
                animationDelay: `${index * 60}ms`,
                // Active chip carries a soft brand-gradient wash so
                // the "you are here" stage reads with energy, not as
                // a flat 4%-opacity tint.
                ...(isActive
                    ? {
                          background:
                              "linear-gradient(135deg, color-mix(in oklab, var(--brand-violet) 10%, transparent) 0%, color-mix(in oklab, var(--brand-fuchsia) 6%, transparent) 100%)",
                      }
                    : {}),
            }}
        >
            {/* one-time pulse on mount for the active chip — telegraphs
                "you are here" without nagging the user with motion. */}
            {isActive && (
                <span aria-hidden className="absolute inset-0 rounded-xl pointer-events-none hub-stage-pulse" />
            )}
            <div className="flex items-baseline gap-2">
                <span className={`font-mono text-[11px] tracking-[0.16em] ${isActive ? "text-status-purple" : "text-muted-foreground"}`}>
                    {stage.n}
                </span>
                <span className={`text-sm font-semibold tracking-tight ${isActive ? "text-foreground" : isDone ? "text-foreground/80" : "text-muted-foreground"}`}>
                    {stage.label}
                </span>
                {isDone && <CheckCircle2 className="h-3.5 w-3.5 text-status-pass ml-auto" />}
                {isActive && <span className="ml-auto inline-flex items-center gap-1 text-[10px] font-mono uppercase tracking-[0.16em] text-status-purple">active</span>}
            </div>
            <div className="mt-1 text-xs text-muted-foreground">{stage.subtitle}</div>
            <style>{`
                @keyframes hub-chip-in {
                    from { opacity: 0; transform: translateY(6px); }
                    to   { opacity: 1; transform: translateY(0); }
                }
                @keyframes hub-stage-pulse {
                    0%   { box-shadow: 0 0 0 0 color-mix(in oklab, var(--color-status-purple) 35%, transparent); }
                    70%  { box-shadow: 0 0 0 8px color-mix(in oklab, var(--color-status-purple) 0%, transparent); }
                    100% { box-shadow: 0 0 0 0 transparent; }
                }
                .hub-stage-pulse { animation: hub-stage-pulse 1.6s ease-out 1; }
                @media (prefers-reduced-motion: reduce) {
                    .hub-stage-pulse { animation: none; }
                }
            `}</style>
        </div>
    );
}

// ── Next move ─────────────────────────────────────────────────────────────
// One sentence + one CTA, written from the user's side of the screen.
// Copy changes per stage so the user always knows what to touch next.

function NextMove({
    project, stage, onPlanClick, onCreateFromPlan, onOpenArch,
}: {
    project: Project;
    stage: Stage;
    onPlanClick: () => void;
    onCreateFromPlan: () => void;
    onOpenArch: (envId: string, archId: string) => void;
}) {
    // Resolve the most-recently-updated architecture, used when stage =
    // "build" to point the user at "where you left off".
    const mostRecent = useMemo(() => {
        const flat = project.environments.flatMap((e) =>
            e.architectures.map((a) => ({ env: e, arch: a })),
        );
        flat.sort((x, y) => y.arch.updatedAt.localeCompare(x.arch.updatedAt));
        return flat[0];
    }, [project]);

    let title: string;
    let blurb: string;
    let cta: { label: string; onClick: () => void };

    if (stage === "plan") {
        title = project.plan?.objective ? "Finish the plan" : "Start with a plan";
        blurb = project.plan?.objective
            ? "Lock the plan to unlock architecture generation."
            : "Describe what you want to build. The plan becomes the seed for every architecture in this project.";
        cta = { label: "Open the plan editor", onClick: onPlanClick };
    } else if (stage === "build") {
        if (mostRecent) {
            title = "Pick up where you left off";
            blurb = `Last touched ${formatRel(mostRecent.arch.updatedAt)} — "${mostRecent.arch.name}" in ${mostRecent.env.name}.`;
            cta = {
                label: `Open ${mostRecent.arch.name}`,
                onClick: () => onOpenArch(mostRecent.env.id, mostRecent.arch.id),
            };
        } else {
            title = "Generate the first architecture";
            blurb = "Your plan is locked — seed an architecture from it and open the Studio to shape it.";
            cta = { label: "Create architecture from plan", onClick: onCreateFromPlan };
        }
    } else {
        title = "Time to ship";
        blurb = "Architectures are locked. Review the deployment plan, then push or apply.";
        cta = { label: "Open the Studio", onClick: () => mostRecent && onOpenArch(mostRecent.env.id, mostRecent.arch.id) };
    }

    return (
        <section
            className="rounded-2xl border border-border bg-card p-5 lg:p-6 flex flex-col sm:flex-row items-start sm:items-center gap-4"
            style={{ animation: `hub-chip-in 420ms cubic-bezier(.2,.7,.3,1) both`, animationDelay: "240ms" }}
        >
            <div className="flex-1 min-w-0">
                <div className="text-[10px] font-mono uppercase tracking-[0.22em] text-muted-foreground">Your next move</div>
                <div className="mt-1 text-lg font-semibold tracking-tight">{title}</div>
                <p className="text-sm text-muted-foreground mt-1 max-w-prose">{blurb}</p>
            </div>
            <Button onClick={cta.onClick} className="shrink-0 self-stretch sm:self-auto">
                {cta.label} <ArrowRight className="h-3.5 w-3.5" />
            </Button>
        </section>
    );
}

// ── Recent activity ───────────────────────────────────────────────────────
// Single horizontal scrolling row. Each item is a small card with a
// glyph, a one-line summary, and a relative timestamp. Clicking a
// card opens the corresponding architecture.

interface RecentEvent {
    id: string;
    kind: "arch-updated" | "arch-created" | "plan-locked" | "plan-edited";
    label: string;
    /** Raw ISO timestamp for sorting; converted to a relative string at render. */
    ts: string;
    envId?: string;
    archId?: string;
}

function RecentStrip({ events, onOpenArch }: { events: RecentEvent[]; onOpenArch: (envId: string, archId: string) => void }) {
    const iconFor = (k: RecentEvent["kind"]): LucideIcon => {
        switch (k) {
            case "arch-updated": return Pencil;
            case "arch-created": return FilePlus;
            case "plan-locked":  return Lock;
            case "plan-edited":  return FileText;
        }
    };
    return (
        <section
            className="flex flex-col gap-3"
            style={{ animation: `hub-chip-in 420ms cubic-bezier(.2,.7,.3,1) both`, animationDelay: "320ms" }}
        >
            <h2 className="text-[10px] font-bold uppercase tracking-[0.22em] text-muted-foreground font-mono inline-flex items-center gap-1.5">
                <Clock className="h-3 w-3" /> Recent
            </h2>
            <div className="flex gap-3 overflow-x-auto pb-2 -mx-1 px-1 snap-x snap-mandatory scroll-smooth">
                {events.map((e) => {
                    const Icon = iconFor(e.kind);
                    const clickable = !!(e.envId && e.archId);
                    return (
                        <button
                            key={e.id}
                            onClick={() => clickable && onOpenArch(e.envId!, e.archId!)}
                            disabled={!clickable}
                            className={`shrink-0 snap-start w-[260px] rounded-lg border border-border bg-card p-3 text-left flex items-start gap-2.5 transition-all ${
                                clickable ? "hover:border-status-purple/40 hover:shadow-[0_4px_16px_-8px_rgba(79,70,229,0.25)] hover:-translate-y-px" : "opacity-90 cursor-default"
                            }`}
                        >
                            <span className="h-7 w-7 rounded-md bg-secondary text-muted-foreground flex items-center justify-center shrink-0">
                                <Icon className="h-3.5 w-3.5" />
                            </span>
                            <div className="flex-1 min-w-0">
                                <div className="text-xs font-medium leading-snug truncate">{e.label}</div>
                                <div className="text-[10px] font-mono tracking-wider text-muted-foreground uppercase mt-0.5">{formatRel(e.ts)}</div>
                            </div>
                        </button>
                    );
                })}
            </div>
        </section>
    );
}

// ── Architectures grid (env-grouped) ──────────────────────────────────────
// The grid earns its placement at the bottom of the page: it's the
// densest information, and stages above already told the user where
// they are. Cards are click-anywhere, with the hover lift restricted
// to a single small move so the page stays calm.

function ArchitecturesByEnv({ project, onCelebrate }: { project: Project; onCelebrate: () => void }) {
    const navigate = useNavigate();
    const [renamingId, setRenamingId] = useState<string | null>(null);
    const [renameValue, setRenameValue] = useState("");

    const open = (envId: string, archId: string) => {
        setActiveArch(project.id, envId, archId);
        navigate(`/p/${project.id}/architecture`);
    };

    const dedupeName = (envId: string, base: string): string => {
        const env = project.environments.find((e) => e.id === envId);
        const used = new Set(env?.architectures.map((a) => a.name));
        if (!used.has(base)) return base;
        let n = 2;
        while (used.has(`${base} ${n}`)) n++;
        return `${base} ${n}`;
    };

    const addFromKind = (envId: string, kind: ArchitectureKind) => {
        const meta = ARCH_KINDS.find((k) => k.id === kind)!;
        const name = dedupeName(envId, meta.defaultName);
        const seed = buildArchitectureFromKind(project.cloud, kind);
        const a = addArchitecture(project.id, envId, name, {
            kind, arch: seed, iacFormat: project.iacFormat,
            prompt: project.plan ? planToPrompt(project.plan) : "",
        });
        onCelebrate();
        open(envId, a.id);
    };

    const addEmpty = (envId: string) => {
        const name = dedupeName(envId, "New architecture");
        const a = addArchitecture(project.id, envId, name, { arch: null, iacFormat: project.iacFormat });
        onCelebrate();
        open(envId, a.id);
    };

    const addPreset = (envId: string) => {
        const used = new Set(project.environments.find((e) => e.id === envId)?.architectures.map((a) => a.name));
        const name = ARCHITECTURE_PRESETS.find((n) => !used.has(n)) ?? `Architecture ${used.size + 1}`;
        const seed = project.plan?.locked ? buildProjectArchitecture(project.cloud, planToPrompt(project.plan)) : null;
        const a = addArchitecture(project.id, envId, name, {
            arch: seed, iacFormat: project.iacFormat,
            prompt: project.plan ? planToPrompt(project.plan) : "",
        });
        onCelebrate();
        open(envId, a.id);
    };

    const commitRename = (envId: string, archId: string) => {
        const v = renameValue.trim();
        if (v) updateArchitecture(project.id, envId, archId, { name: v });
        setRenamingId(null); setRenameValue("");
    };

    return (
        <section
            className="flex flex-col gap-5"
            style={{ animation: `hub-chip-in 420ms cubic-bezier(.2,.7,.3,1) both`, animationDelay: "380ms" }}
        >
            <h2 className="text-[10px] font-bold uppercase tracking-[0.22em] text-muted-foreground font-mono inline-flex items-center gap-1.5">
                <FolderTree className="h-3 w-3" /> Architectures
            </h2>
            {project.environments.map((env, envIdx) => (
                <EnvironmentSection
                    key={env.id}
                    env={env}
                    envIdx={envIdx}
                    renamingId={renamingId}
                    renameValue={renameValue}
                    onPreset={() => addPreset(env.id)}
                    onKind={(kind) => addFromKind(env.id, kind)}
                    onEmpty={() => addEmpty(env.id)}
                    onOpen={(archId) => open(env.id, archId)}
                    onStartRename={(a) => { setRenamingId(a.id); setRenameValue(a.name); }}
                    onCommitRename={(archId) => commitRename(env.id, archId)}
                    onCancelRename={() => { setRenamingId(null); setRenameValue(""); }}
                    onRenameValueChange={setRenameValue}
                    onDuplicate={(a) => {
                        const copyName = dedupeName(env.id, `${a.name} copy`);
                        const dup = addArchitecture(project.id, env.id, copyName, {
                            kind: a.kind, arch: a.arch, layout: a.layout, iacFormat: a.iacFormat, prompt: a.prompt,
                        });
                        open(env.id, dup.id);
                    }}
                    onDelete={(a) => {
                        if (!confirm(`Delete architecture "${a.name}"?`)) return;
                        removeArchitecture(project.id, env.id, a.id);
                    }}
                />
            ))}
        </section>
    );
}

function EnvironmentSection({
    env, envIdx, renamingId, renameValue, onPreset, onKind, onEmpty, onOpen,
    onStartRename, onCommitRename, onCancelRename, onRenameValueChange, onDuplicate, onDelete,
}: {
    env: Environment;
    envIdx: number;
    renamingId: string | null;
    renameValue: string;
    onPreset: () => void;
    onKind: (k: ArchitectureKind) => void;
    onEmpty: () => void;
    onOpen: (archId: string) => void;
    onStartRename: (a: Architecture) => void;
    onCommitRename: (archId: string) => void;
    onCancelRename: () => void;
    onRenameValueChange: (v: string) => void;
    onDuplicate: (a: Architecture) => void;
    onDelete: (a: Architecture) => void;
}) {
    return (
        <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3">
                <h3 className="text-sm font-semibold tracking-tight inline-flex items-center gap-2">
                    <span className="font-mono text-[10px] text-muted-foreground tracking-[0.18em]">{String(envIdx + 1).padStart(2, "0")}</span>
                    {env.name}
                    <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-mono">
                        {env.architectures.length} arch{env.architectures.length === 1 ? "" : "s"}
                    </span>
                </h3>
                <Button size="sm" variant="outline" onClick={onPreset}>
                    <Plus className="h-3 w-3" /> Add architecture
                </Button>
            </div>

            {env.architectures.length === 0 ? (
                <EnvironmentSeedCard onPreset={onPreset} onKind={onKind} onEmpty={onEmpty} />
            ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {env.architectures.map((a, i) => (
                        <ArchitectureCard
                            key={a.id}
                            architecture={a}
                            stagger={i}
                            renaming={renamingId === a.id}
                            renameValue={renameValue}
                            onRenameValueChange={onRenameValueChange}
                            onStartRename={() => onStartRename(a)}
                            onCommitRename={() => onCommitRename(a.id)}
                            onCancelRename={onCancelRename}
                            onOpen={() => onOpen(a.id)}
                            onDuplicate={() => onDuplicate(a)}
                            onDelete={() => onDelete(a)}
                        />
                    ))}
                </div>
            )}
        </div>
    );
}

function EnvironmentSeedCard({ onPreset, onKind, onEmpty }: {
    onPreset: () => void; onKind: (k: ArchitectureKind) => void; onEmpty: () => void;
}) {
    return (
        <Card>
            <CardContent className="p-5 flex flex-col gap-3">
                <div className="text-sm font-medium">No architectures in this environment yet</div>
                <p className="text-xs text-muted-foreground leading-relaxed">
                    Pick a kind to seed a starter — or open an empty canvas and build from scratch.
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                    {ARCH_KINDS.map((k) => {
                        const Icon = KIND_ICON[k.id];
                        return (
                            <button
                                key={k.id}
                                onClick={() => onKind(k.id)}
                                className="rounded-md border border-border bg-background hover:border-status-purple/40 p-2.5 text-left transition-colors flex flex-col gap-1"
                                title={k.description}
                            >
                                <Icon className="h-4 w-4 text-status-purple" />
                                <span className="text-xs font-medium">{k.label}</span>
                                <span className="text-[10px] text-muted-foreground line-clamp-2">{k.description}</span>
                            </button>
                        );
                    })}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" onClick={onPreset}>
                        <FilePlus className="h-3 w-3" /> Use preset
                    </Button>
                    <Button size="sm" variant="ghost" onClick={onEmpty}>
                        Open empty canvas
                    </Button>
                </div>
            </CardContent>
        </Card>
    );
}

// Architecture card — click-anywhere opens the Studio. The lift on
// hover is a single +shadow + -1px translate (Linear/Vercel-style), not
// a scale: scale hovers crowd dense grids.
function ArchitectureCard({
    architecture: a, stagger, renaming, renameValue, onRenameValueChange, onStartRename,
    onCommitRename, onCancelRename, onOpen, onDuplicate, onDelete,
}: {
    architecture: Architecture;
    stagger: number;
    renaming: boolean;
    renameValue: string;
    onRenameValueChange: (v: string) => void;
    onStartRename: () => void;
    onCommitRename: () => void;
    onCancelRename: () => void;
    onOpen: () => void;
    onDuplicate: () => void;
    onDelete: () => void;
}) {
    const vnetCount = a.arch?.vnets.length ?? 0;
    const svcCount = a.arch?.vnets.reduce(
        (acc, v) => acc + v.subnets.reduce((s, sn) => s + sn.services.length, 0), 0,
    ) ?? 0;
    const KindIcon = a.kind ? KIND_ICON[a.kind] : Network;
    const updated = formatRel(a.updatedAt);

    return (
        <div
            className="group relative rounded-xl border border-border bg-card p-4 flex flex-col gap-3 transition-all hover:border-status-purple/40 hover:-translate-y-px hover:shadow-[0_8px_24px_-12px_rgba(79,70,229,0.35)]"
            style={{ animation: `hub-chip-in 380ms cubic-bezier(.2,.7,.3,1) both`, animationDelay: `${440 + stagger * 50}ms` }}
        >
            {/* Whole card click target (sits behind the action buttons so
                the row icons still receive their own clicks). Using a
                button-overlay rather than a div onClick keeps keyboard
                focus, screen-reader semantics, and middle-click open. */}
            {!renaming && (
                <button
                    onClick={onOpen}
                    className="absolute inset-0 rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-status-purple/60"
                    aria-label={`Open ${a.name}`}
                />
            )}

            <div className="flex items-start gap-2 relative">
                <span className="h-8 w-8 rounded-md bg-status-purple/10 text-status-purple flex items-center justify-center shrink-0 ring-1 ring-status-purple/15">
                    <KindIcon className="h-4 w-4" />
                </span>
                <div className="flex-1 min-w-0">
                    {renaming ? (
                        <Input
                            value={renameValue}
                            onChange={(e) => onRenameValueChange(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === "Enter") onCommitRename();
                                if (e.key === "Escape") onCancelRename();
                            }}
                            onClick={(e) => e.stopPropagation()}
                            autoFocus
                            className="text-sm font-medium h-7 px-2 relative z-10"
                        />
                    ) : (
                        <div className="text-sm font-semibold tracking-tight truncate">{a.name}</div>
                    )}
                    <div className="text-[10px] font-mono uppercase tracking-[0.16em] text-muted-foreground mt-0.5">
                        Updated {updated}
                    </div>
                </div>
                <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity relative z-10">
                    {!renaming && (
                        <CardIconBtn title="Rename" onClick={onStartRename}><Pencil className="h-3 w-3" /></CardIconBtn>
                    )}
                    <CardIconBtn title="Duplicate" onClick={onDuplicate}><Copy className="h-3 w-3" /></CardIconBtn>
                    <CardIconBtn title="Delete" onClick={onDelete} danger><Trash2 className="h-3 w-3" /></CardIconBtn>
                </div>
            </div>

            {a.arch && (
                <div className="flex items-center gap-3 text-[11px] text-muted-foreground font-mono tracking-wide">
                    <span className="tabular-nums"><span className="text-foreground font-semibold">{vnetCount}</span> vnet{vnetCount === 1 ? "" : "s"}</span>
                    <span className="opacity-30">·</span>
                    <span className="tabular-nums"><span className="text-foreground font-semibold">{svcCount}</span> svc{svcCount === 1 ? "" : "s"}</span>
                    <span className="opacity-30">·</span>
                    <span className="tabular-nums"><span className="text-foreground font-semibold">{a.arch.connections.length}</span> link{a.arch.connections.length === 1 ? "" : "s"}</span>
                </div>
            )}

            <div className="flex items-center justify-between mt-auto pt-1 relative z-10 pointer-events-none">
                {a.locked ? (
                    <span className="inline-flex items-center gap-1 text-[10px] font-mono uppercase tracking-[0.16em] text-status-pass">
                        <Lock className="h-3 w-3" /> Locked
                    </span>
                ) : (
                    <span className="inline-flex items-center gap-1 text-[10px] font-mono uppercase tracking-[0.16em] text-muted-foreground">
                        Editable
                    </span>
                )}
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-status-purple transition-transform group-hover:translate-x-0.5">
                    Open <ArrowRight className="h-3 w-3" />
                </span>
            </div>
        </div>
    );
}

function CardIconBtn({ children, title, onClick, danger }: {
    children: React.ReactNode; title: string; onClick: () => void; danger?: boolean;
}) {
    return (
        <button
            title={title}
            onClick={(e) => { e.stopPropagation(); onClick(); }}
            className={`p-1 rounded text-muted-foreground hover:bg-secondary ${danger ? "hover:text-status-fail" : "hover:text-foreground"}`}
        >
            {children}
        </button>
    );
}

// ── Empty state ───────────────────────────────────────────────────────────
// No architectures → the cat shows up. Centered, with the three-step
// quickstart the brief asked for. Direction-not-mood: every step has
// a verb the user can act on, not a description.

function HubEmptyState({
    project, onPlanClick, onCreateFromPlan,
}: { project: Project; onPlanClick: () => void; onCreateFromPlan: () => void }) {
    const planLocked = !!project.plan?.locked;
    const steps = [
        { n: "01", label: "Lock the plan", done: planLocked, onClick: onPlanClick },
        { n: "02", label: "Generate the first architecture", done: false, onClick: planLocked ? onCreateFromPlan : onPlanClick },
        { n: "03", label: "Open the Studio and shape it", done: false, onClick: () => {} },
    ];
    return (
        <section
            className="rounded-2xl border border-dashed border-border bg-card/50 p-8 lg:p-12 flex flex-col items-center text-center gap-5"
            style={{ animation: `hub-chip-in 480ms cubic-bezier(.2,.7,.3,1) both`, animationDelay: "320ms" }}
        >
            <div className="text-status-purple">
                <MatrixCat mood="idle" size={84} />
            </div>
            <div>
                <h3 className="text-lg font-semibold tracking-tight">No architectures yet</h3>
                <p className="text-sm text-muted-foreground mt-1 max-w-md">
                    Three steps from here to a deployable cloud architecture. Each step is small and reversible.
                </p>
            </div>
            <ol className="flex flex-col sm:flex-row gap-2 sm:gap-3 w-full max-w-2xl">
                {steps.map((s, i) => (
                    <li key={s.n} className="flex-1">
                        <button
                            onClick={s.onClick}
                            className={`w-full text-left rounded-lg border p-3 transition-colors ${
                                s.done
                                    ? "border-status-pass/30 bg-status-pass/[0.04]"
                                    : i === 0 || (i === 1 && planLocked)
                                    ? "border-status-purple/30 bg-status-purple/[0.04] hover:border-status-purple/50"
                                    : "border-border bg-card hover:border-border"
                            }`}
                        >
                            <div className="flex items-center gap-2">
                                <span className={`font-mono text-[10px] tracking-[0.18em] ${s.done ? "text-status-pass" : "text-muted-foreground"}`}>{s.n}</span>
                                {s.done && <CheckCircle2 className="h-3 w-3 text-status-pass" />}
                            </div>
                            <div className="text-sm font-medium tracking-tight mt-1">{s.label}</div>
                        </button>
                    </li>
                ))}
            </ol>
            <Button onClick={planLocked ? onCreateFromPlan : onPlanClick}>
                {planLocked ? "Generate first architecture" : "Open the plan editor"}
                <ArrowRight className="h-3.5 w-3.5" />
            </Button>
        </section>
    );
}

// HubFooter removed 2026-06-24 — Docs/Status/Shortcuts links live in
// the org-shell sidebar; the hub doesn't need to duplicate them.

// ─────────────────────────────────────────────────────────────────────────
//  PLANNING TAB (legacy editor — kept so the plan flow isn't lost)
// ─────────────────────────────────────────────────────────────────────────

function PlanningTab({ project }: { project: Project }) {
    return (
        <div className="p-6 lg:p-8 flex flex-col gap-5 max-w-6xl">
            <ProjectPlan project={project} />
            {project.plan?.locked && (
                <>
                    <LockedPlanBanner project={project} />
                </>
            )}
            <ProjectDiscussion projectId={project.id} projectName={project.name} />
        </div>
    );
}

function LockedPlanBanner({ project }: { project: Project }) {
    const navigate = useNavigate();
    const ts = project.plan?.lockedAt ? new Date(project.plan.lockedAt).toLocaleString() : "—";
    const archCount = project.environments.reduce((acc, e) => acc + e.architectures.length, 0);
    const createFromPlan = () => {
        const env = project.environments[0];
        if (!env || !project.plan) return;
        const used = new Set(env.architectures.map((a) => a.name));
        const base = project.name + "-arch";
        let name = base;
        let n = 2;
        while (used.has(name)) name = `${base} ${n++}`;
        const seed = buildProjectArchitecture(project.cloud, planToPrompt(project.plan));
        const a = addArchitecture(project.id, env.id, name, {
            arch: seed, iacFormat: project.iacFormat, prompt: planToPrompt(project.plan),
        });
        setActiveArch(project.id, env.id, a.id);
        navigate(`/p/${project.id}/architecture`);
    };
    return (
        <Card className="border-status-pass/30 bg-status-pass/5">
            <CardContent className="p-4 flex items-start gap-3 flex-wrap">
                <div className="h-9 w-9 rounded-md bg-status-pass/15 text-status-pass flex items-center justify-center shrink-0">
                    <CheckCircle2 className="h-4 w-4" />
                </div>
                <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium">Plan locked · {ts}</div>
                    <p className="text-xs text-muted-foreground mt-0.5">
                        {archCount > 0
                            ? "Architectures generated from this plan are in the Hub tab. Use this tab to amend the plan."
                            : "Next step — create an architecture from this plan, then refine it in the Studio."}
                    </p>
                </div>
                <Button size="sm" onClick={createFromPlan}>
                    <Plus className="h-3.5 w-3.5" />
                    Create Architecture from Plan
                </Button>
                <Button
                    size="sm" variant="ghost"
                    onClick={() => setPlanLocked(project.id, false)}
                    className="text-status-pass hover:text-status-pass"
                >
                    Unlock
                </Button>
            </CardContent>
        </Card>
    );
}

function ProjectDiscussion({ projectId, projectName }: { projectId: string; projectName: string }) {
    return (
        <Card>
            <CardContent className="p-5">
                <CommentsThread
                    targetRef={`project:${projectId}`}
                    title={`Project discussion · ${projectName}`}
                    notifyLink={`/p/${projectId}`}
                />
            </CardContent>
        </Card>
    );
}

// ── Badges ────────────────────────────────────────────────────────────────
function CloudBadge({ cloud }: { cloud: Cloud }) {
    const meta = CLOUD_META[cloud];
    return (
        <span
            className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded font-medium"
            style={{ background: `${meta.color}1F`, color: meta.color }}
        >
            {meta.label}
        </span>
    );
}

function StatusBadge({ status }: { status: Project["status"] }) {
    const v = status === "ready" ? "pass" : status === "generating" ? "info" : "outline";
    return <Badge variant={v as "pass" | "info" | "outline"} className="text-[10px]">{status}</Badge>;
}

// ── Derived helpers (kept local — used only by this surface) ──────────────

interface ProjectStats {
    archCount: number;
    deployedCount: number;
    planLocked: boolean;
    hasObjective: boolean;
}

function deriveStats(p: Project): ProjectStats {
    const archCount = p.environments.reduce((acc, e) => acc + e.architectures.length, 0);
    const deployedCount = p.environments.reduce(
        (acc, e) => acc + e.architectures.filter((a) => a.locked).length, 0,
    );
    return {
        archCount,
        deployedCount,
        planLocked: !!p.plan?.locked,
        hasObjective: !!(p.plan?.objective && p.plan.objective.trim().length > 0),
    };
}

function deriveStage(p: Project): Stage {
    if (!p.plan?.locked) return "plan";
    const archCount = p.environments.reduce((acc, e) => acc + e.architectures.length, 0);
    if (archCount === 0) return "build";
    const allLocked = p.environments.every((e) =>
        e.architectures.length > 0 && e.architectures.every((a) => a.locked),
    );
    return allLocked ? "ship" : "build";
}

function deriveRecent(p: Project): RecentEvent[] {
    // We don't yet have a real events log per project, so we synthesise
    // the strip from architecture timestamps + the plan lock. Cap at 6
    // so the strip is glanceable, not a wall.
    const events: RecentEvent[] = [];
    for (const env of p.environments) {
        for (const a of env.architectures) {
            events.push({
                id: `arch-u-${a.id}`,
                kind: a.createdAt === a.updatedAt ? "arch-created" : "arch-updated",
                label: a.createdAt === a.updatedAt
                    ? `Created "${a.name}" in ${env.name}`
                    : `Updated "${a.name}" in ${env.name}`,
                ts: a.updatedAt,
                envId: env.id,
                archId: a.id,
            });
        }
    }
    if (p.plan?.lockedAt) {
        events.push({
            id: "plan-lock",
            kind: "plan-locked",
            label: `Plan locked`,
            ts: p.plan.lockedAt,
        });
    }
    events.sort((a, b) => b.ts.localeCompare(a.ts));
    return events.slice(0, 6);
}

// Lightweight relative-time formatter. We avoid pulling in a date
// library for one helper — projects.ts already uses ISO strings.
function formatRel(iso: string): string {
    const ms = Date.now() - new Date(iso).getTime();
    if (ms < 0 || Number.isNaN(ms)) return "just now";
    const s = Math.round(ms / 1000);
    if (s < 60) return "just now";
    const m = Math.round(s / 60);
    if (m < 60) return `${m}m ago`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h}h ago`;
    const d = Math.round(h / 24);
    if (d < 7) return `${d}d ago`;
    const w = Math.round(d / 7);
    if (w < 5) return `${w}w ago`;
    const mo = Math.round(d / 30);
    return `${mo}mo ago`;
}

