// Org-scope home — the new `/`. Per the founder's brief: project
// list ONLY, "nothing else" — no KPI cards, no module shortcuts, no
// sidebar (OrgShell already drops that). Tiles + search + "New
// project" + a tiny inline creator. Click a tile → enter project
// scope.
//
// 2026-06-24 production polish — tile is the visual hero (monospace
// identifier as the lead, restrained cloud-color accent rail,
// relative-time stamp, click-anywhere navigation). Stagger entrance
// via CSS animation-delay so swapping the query feels alive without
// a motion library. New-project flow split into a two-step inline
// panel (name → governance) so the form reads as a thoughtful sequence
// rather than a wall of inputs.
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Plus, Search, X, ShieldCheck, Wand2, ArrowRight, FolderOpen,
  AlertTriangle, Archive, Eye, EyeOff, Cloud as CloudIcon,
} from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Badge } from "../../components/ui/badge";
import { MatrixCat } from "../../components/ui/matrix-cat";
import {
  useProjects, createProject, setActiveProjectId, CLOUD_META,
  type Cloud, type Project,
} from "../../lib/projects";
import {
  validateProject, slugifyName, DATA_CLASSES, COMPLIANCE_OPTIONS, REGION_BY_CLOUD,
  type ProjectDraft,
} from "../ai-workspace/project-rules";
import { WelcomeBanner } from "./WelcomeBanner";
import { markRecent } from "../../lib/recent";

const CLOUDS: Cloud[] = ["azure", "aws", "gcp"];

export default function OrgHome() {
  const [showArchived, setShowArchived] = useState(false);
  const projects = useProjects({ includeArchived: showArchived });
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);

  // For UX clarity we still want to know how many archived projects
  // exist even when the toggle is OFF — drives the toggle's badge.
  const archivedCount = useProjects({ includeArchived: true })
    .filter((p) => p.archived).length;

  const activeCount = projects.filter((p) => !p.archived).length;

  const filtered = useMemo(() => {
    if (!query.trim()) return projects;
    const q = query.toLowerCase();
    return projects.filter((p) =>
      p.name.toLowerCase().includes(q)
      || (p.owner ?? "").toLowerCase().includes(q)
      || p.cloud.toLowerCase().includes(q)
      || (p.compliance ?? "").toLowerCase().includes(q)
    );
  }, [projects, query]);

  return (
    <div className="surface-premium min-h-full">
      <OrgHomeStyles />
      <div className="max-w-6xl mx-auto p-6 lg:p-10 flex flex-col gap-6">
      {creating ? (
        <CreateProject onCancel={() => setCreating(false)} onCreated={() => setCreating(false)} />
      ) : (
        <>
          {/* First-run welcome card — self-dismisses once the tour is
              completed or skipped, so subsequent loads stay clean. */}
          <WelcomeBanner />

          {/* Page title row. Mono "projects" wordmark + count is the
              register-setting choice for this page: projects are
              identifiers in this product, not marketing labels. */}
          <div className="flex items-end justify-between gap-4 flex-wrap">
            <div className="min-w-0">
              <h1 className="font-mono text-3xl font-semibold tracking-tight inline-flex items-baseline gap-2">
                projects
                {activeCount > 0 && (
                  <span className="text-base text-muted-foreground font-normal tabular-nums">
                    · {activeCount}
                  </span>
                )}
              </h1>
              <p className="text-sm text-muted-foreground mt-1">
                Pick a project to open its workspace — architecture, assessment, pipelines, approvals.
              </p>
            </div>
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus className="h-3.5 w-3.5" /> New project
            </Button>
          </div>

          {/* Search + archived toggle. The toggle is hidden until at
              least one archived project exists; surfacing it for an
              empty case just adds noise. */}
          {projects.length > 0 && (
            <div className="flex items-center gap-3 flex-wrap">
              <div className="relative max-w-md flex-1 min-w-[220px] group">
                <Search className="h-3.5 w-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground transition-colors group-focus-within:text-status-purple" />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search by name, owner, cloud, compliance…"
                  className="pl-9 pr-8 h-9 text-sm font-mono placeholder:font-sans placeholder:text-muted-foreground/70 focus-visible:ring-status-purple/40"
                />
                {query && (
                  <button
                    onClick={() => setQuery("")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 h-5 w-5 rounded inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                    aria-label="Clear search"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
              {archivedCount > 0 && (
                <button
                  type="button"
                  onClick={() => setShowArchived((v) => !v)}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs transition-colors ${
                    showArchived
                      ? "border-status-purple/40 bg-status-purple/10 text-status-purple"
                      : "border-border bg-card text-muted-foreground hover:text-foreground"
                  }`}
                  title={showArchived ? "Hide archived projects" : "Show archived projects"}
                >
                  {showArchived ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                  {showArchived ? "Hiding archived" : `Show archived · ${archivedCount}`}
                </button>
              )}
            </div>
          )}

          {/* Body */}
          {projects.length === 0 ? (
            <OrgHomeEmpty onCreate={() => setCreating(true)} />
          ) : filtered.length === 0 ? (
            <NoMatchState query={query} onClear={() => setQuery("")} />
          ) : (
            <section data-tour="org-projects">
              {/* The grid is keyed on the query so a filter change
                  remounts every tile — the entrance keyframe re-fires
                  and the result reads as "new set arriving". */}
              <div
                key={query || "__all__"}
                className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4"
              >
                {filtered.map((p, i) => (
                  <ProjectTile key={p.id} project={p} index={i} />
                ))}
              </div>
            </section>
          )}
        </>
      )}
      </div>
    </div>
  );
}

// ── Local styles (entrance stagger + hover) ───────────────────────────────
//
// CSS animation-delay driven off a `--i` custom property is cheaper than
// any JS-driven stagger and survives a `prefers-reduced-motion` query
// for free thanks to the global rule in index.css. Kept inline (style
// element) so this surface is self-contained — no global CSS churn.
function OrgHomeStyles() {
  return (
    <style>{`
      @keyframes orghome-tile-in {
        from { opacity: 0; transform: translateY(6px); }
        to   { opacity: 1; transform: translateY(0); }
      }
      .orghome-tile {
        animation: orghome-tile-in 280ms var(--ease-snap) both;
        animation-delay: calc(var(--i, 0) * 40ms);
      }
      .orghome-tile:hover .orghome-arrow { transform: translateX(2px); }
      .orghome-tile:focus-visible {
        outline: none;
        box-shadow: 0 0 0 2px var(--color-background), 0 0 0 4px var(--color-status-purple);
      }
      /* Inline creator — panel reveals downward. Height transition skipped
       * because we toggle a mounted/unmounted child; opacity + lift only. */
      @keyframes orghome-panel-in {
        from { opacity: 0; transform: translateY(-4px); }
        to   { opacity: 1; transform: translateY(0); }
      }
      .orghome-panel { animation: orghome-panel-in 220ms var(--ease-snap) both; }

      @media (prefers-reduced-motion: reduce) {
        .orghome-tile, .orghome-panel { animation: none; }
      }
    `}</style>
  );
}

// ── Project tile ──────────────────────────────────────────────────────────
//
// The whole card is the click target. The visual hero is the monospace
// project name — these are kebab-case identifiers throughout the product
// (validated against /^[a-z][a-z0-9-]+[a-z0-9]$/), so rendering them as
// the artifact they are reads truer than a marketing-style label.
function ProjectTile({ project, index }: { project: Project; index: number }) {
  const navigate = useNavigate();
  const archCount = project.environments.reduce((a, e) => a + e.architectures.length, 0);
  const envCount = project.environments.length;
  const archived = !!project.archived;
  const cloudColor = CLOUD_META[project.cloud].color;

  const open = () => {
    setActiveProjectId(project.id);
    markRecent({
      id: `prj_${project.id}`, kind: "project", label: project.name,
      subtitle: `${CLOUD_META[project.cloud].label} project${project.compliance && project.compliance !== "none" ? " · " + project.compliance : ""}`,
      path: `/p/${project.id}`,
    });
    navigate(`/p/${project.id}`);
  };

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={open}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
      }}
      className={`orghome-tile group relative text-left rounded-xl card-premium card-premium-hoverable p-5 flex flex-col gap-3 overflow-hidden cursor-pointer ${
        archived ? "opacity-60" : ""
      }`}
      style={{ ["--i" as never]: String(index) } as React.CSSProperties}
      title={archived ? `${project.name} — archived. Open Project Settings to restore.` : undefined}
    >
      {/* Cloud-color accent rail — the single restrained color the tile
          earns. Same vocabulary the Command Center uses for KPI rails.
          Sits flush with the card edge; widens slightly on hover. */}
      <span
        aria-hidden
        className="absolute left-0 top-0 bottom-0 w-[3px] group-hover:w-[4px] transition-[width] duration-150"
        style={{ background: cloudColor, opacity: archived ? 0.35 : 0.85 }}
      />

      {/* Row 1: cloud chip + archived flag (status pill, top-right) */}
      <div className="flex items-center justify-between gap-2">
        <span
          className="inline-flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider px-2 py-0.5 rounded-full"
          style={{
            background: `${cloudColor}1A`,
            color: cloudColor,
          }}
        >
          <CloudIcon className="h-2.5 w-2.5" />
          {CLOUD_META[project.cloud].label}
          {project.region && <span className="opacity-70 normal-case font-normal tracking-normal">· {project.region}</span>}
        </span>
        {archived ? (
          <span className="inline-flex items-center gap-1 text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-muted text-muted-foreground border border-border">
            <Archive className="h-2.5 w-2.5" /> Archived
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-[10px] uppercase tracking-wider text-muted-foreground">
            <StatusDot status={project.status} /> {project.status}
          </span>
        )}
      </div>

      {/* Row 2: project name — the visual hero. Mono face, tight tracking. */}
      <div className="min-w-0">
        <div className="font-mono text-lg font-semibold tracking-tight truncate text-foreground">
          {project.name}
        </div>
        <div className="text-xs text-muted-foreground mt-0.5 tabular-nums">
          {envCount} env{envCount === 1 ? "" : "s"} · {archCount} arch{archCount === 1 ? "" : "s"}
          {project.owner && <> · <span className="text-foreground/80">{project.owner}</span></>}
        </div>
      </div>

      {/* Row 3: governance chips. Hidden when none apply so the tile
          collapses cleanly for fresh projects. */}
      {(project.compliance && project.compliance !== "none") || project.dataClass ? (
        <div className="flex flex-wrap gap-1.5">
          {project.compliance && project.compliance !== "none" && (
            <Badge variant="outline" className="text-[10px] inline-flex items-center gap-1">
              <ShieldCheck className="h-2.5 w-2.5" /> {project.compliance}
            </Badge>
          )}
          {project.dataClass && (
            <Badge variant="outline" className="text-[10px] capitalize">{project.dataClass}</Badge>
          )}
        </div>
      ) : null}

      {/* Footer: relative-time stamp + Open affordance */}
      <div className="flex items-center justify-between mt-auto pt-1 text-[11px] text-muted-foreground">
        <span title={new Date(project.updatedAt).toLocaleString()}>
          {formatRelative(project.updatedAt)}
        </span>
        <span className="inline-flex items-center gap-1 font-medium text-status-purple group-hover:gap-1.5 transition-all">
          Open
          <ArrowRight className="orghome-arrow h-3 w-3 transition-transform" />
        </span>
      </div>
    </div>
  );
}

function StatusDot({ status }: { status: Project["status"] }) {
  const color =
    status === "ready" ? "bg-status-pass"
    : status === "generating" ? "bg-status-warning animate-subtle-pulse"
    : "bg-muted-foreground";
  return <span className={`h-1.5 w-1.5 rounded-full ${color}`} />;
}

/** Compact relative timestamp ("just now", "5m ago", "2h ago", "yesterday",
 *  "3d ago", "Apr 4"). Tuned to be glanceable in a tile footer — never
 *  longer than 12 characters at typical inputs. */
function formatRelative(iso: string): string {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "—";
  const diff = Date.now() - t;
  const m = 60_000, h = 3_600_000, d = 86_400_000;
  if (diff < m) return "just now";
  if (diff < h) return `${Math.floor(diff / m)}m ago`;
  if (diff < d) return `${Math.floor(diff / h)}h ago`;
  if (diff < 2 * d) return "yesterday";
  if (diff < 7 * d) return `${Math.floor(diff / d)}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

// ── Empty state ───────────────────────────────────────────────────────────
//
// First-run empty. The mascot earns its place here because this is the
// one moment the user has nothing to do — Matrix-the-cat gives the page
// a heartbeat instead of leaving a dead rectangle. Sad mood is reserved
// for the no-match state below; on first run the cat is "idle" because
// the user hasn't lost anything yet, they just haven't started.
function OrgHomeEmpty({ onCreate }: { onCreate: () => void }) {
  return (
    <Card>
      <CardContent>
        <div className="flex flex-col items-center text-center gap-4 py-12 px-6">
          <div className="text-status-purple/80">
            <MatrixCat mood="idle" size={96} />
          </div>
          <div className="max-w-md">
            <div className="font-mono text-xl font-semibold tracking-tight">no projects yet</div>
            <p className="text-sm text-muted-foreground mt-2 leading-relaxed">
              Start a project to plan, design, and deploy. Each project owns its environments,
              architectures, and approvals end to end.
            </p>
          </div>
          <Button size="sm" onClick={onCreate}>
            <Plus className="h-3.5 w-3.5" /> New project
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

// ── No-match state (search returns zero) ──────────────────────────────────
//
// The mascot's sad mood is the right mood here: the user looked for
// something and found nothing. Single clear out: Clear search.
function NoMatchState({ query, onClear }: { query: string; onClear: () => void }) {
  return (
    <Card>
      <CardContent>
        <div className="flex flex-col items-center text-center gap-4 py-12 px-6">
          <div className="text-muted-foreground">
            <MatrixCat mood="sad" size={96} />
          </div>
          <div className="max-w-md">
            <div className="font-mono text-lg font-semibold tracking-tight">no matches</div>
            <p className="text-sm text-muted-foreground mt-2 leading-relaxed">
              Nothing matches <span className="font-mono text-foreground">"{query}"</span>.
              Try a different name, owner, or cloud.
            </p>
          </div>
          <Button variant="ghost" size="sm" onClick={onClear}>
            <X className="h-3.5 w-3.5" /> Clear search
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

// ── Inline create-project form ────────────────────────────────────────────
//
// Two-step structure (Identity → Governance) so the form reads as a
// thoughtful sequence rather than a wall of fields. Step 1 is the only
// step that blocks creation (name must be valid kebab-case). Step 2
// captures governance metadata and can be filled in later from Project
// Settings — surfaced inline because enterprise provisioning is the
// path most users will follow.
function CreateProject({ onCancel, onCreated }: { onCancel: () => void; onCreated: () => void }) {
  const projects = useProjects();
  const existingNames = useMemo(() => projects.map((p) => p.name.trim().toLowerCase()), [projects]);
  const [name, setName] = useState("");
  const [cloud, setCloud] = useState<Cloud>("azure");
  const [owner, setOwner] = useState("");
  const [dataClass, setDataClass] = useState("internal");
  const [compliance, setCompliance] = useState("SOC 2");
  const [region, setRegion] = useState(REGION_BY_CLOUD.azure[0]);

  const draft: ProjectDraft = { name, cloud, owner, dataClass, compliance, region };
  const v = validateProject(draft, existingNames);
  const create = () => {
    if (!v.ok) return;
    createProject(name.trim(), cloud, { owner: owner.trim(), dataClass, compliance, region });
    onCreated();
  };
  const pickCloud = (c: Cloud) => { setCloud(c); setRegion(REGION_BY_CLOUD[c][0]); };

  const nameFormatBroken = !!name && !v.results.find((r) => r.id === "name-format")?.ok;
  const nameOk = !!name && !nameFormatBroken && v.results.find((r) => r.id === "name-length")?.ok && v.results.find((r) => r.id === "name-unique")?.ok;

  return (
    <div className="flex flex-col gap-5 orghome-panel">
      <div className="flex items-start gap-3">
        <div className="flex-1">
          <h1 className="font-mono text-3xl font-semibold tracking-tight">new project</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Name it first. Governance follows — these rules apply before anything provisions.
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
      </div>

      {/* Step 1 — Identity */}
      <Card className="card-premium">
        <CardContent className="p-5 flex flex-col gap-4">
          <StepHeader n={1} label="Identity" hint="What this project is, and where it lives." />
          <div>
            <label className="text-xs uppercase tracking-wider text-muted-foreground">Project name</label>
            <div className="relative mt-1">
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && v.ok) create(); }}
                placeholder="payments-platform"
                autoFocus
                className="font-mono pr-8"
              />
              {nameOk && (
                <span
                  aria-hidden
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 h-1.5 w-1.5 rounded-full bg-status-pass"
                  title="Name is valid"
                />
              )}
            </div>
            <div className="flex items-center justify-between mt-1.5 gap-2 flex-wrap">
              <span className="text-[11px] text-muted-foreground">
                kebab-case · 3–40 chars · unique
              </span>
              {nameFormatBroken && (
                <button
                  onClick={() => setName(slugifyName(name))}
                  className="text-[11px] text-status-purple hover:underline inline-flex items-center gap-1"
                >
                  <Wand2 className="h-3 w-3" /> fix to "<span className="font-mono">{slugifyName(name) || "…"}</span>"
                </button>
              )}
            </div>
          </div>

          <div>
            <label className="text-xs uppercase tracking-wider text-muted-foreground">Target cloud</label>
            <div className="grid grid-cols-3 gap-2 mt-1">
              {CLOUDS.map((c) => {
                const sel = c === cloud;
                return (
                  <button
                    key={c}
                    onClick={() => pickCloud(c)}
                    className="rounded-md border p-2.5 text-left transition-all duration-150 hover:border-foreground/20"
                    style={{
                      borderColor: sel ? CLOUD_META[c].color : undefined,
                      background: sel ? `${CLOUD_META[c].color}10` : undefined,
                    }}
                  >
                    <span className="inline-flex items-center gap-1.5 text-sm font-medium">
                      <span className="h-2 w-2 rounded-full" style={{ background: CLOUD_META[c].color }} />
                      {CLOUD_META[c].label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Step 2 — Governance */}
      <Card className="card-premium">
        <CardContent className="p-5 flex flex-col gap-4">
          <StepHeader n={2} label="Governance" hint="Ownership, region, and the compliance posture this project must hold." />
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label="Owner / team">
              <Input value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="platform-team" className="h-9 text-sm font-mono" />
            </Field>
            <Field label="Region">
              <Select value={region} onChange={setRegion} options={REGION_BY_CLOUD[cloud]} />
            </Field>
            <Field label="Data classification">
              <Select value={dataClass} onChange={setDataClass} options={DATA_CLASSES} />
            </Field>
            <Field label="Compliance">
              <Select value={compliance} onChange={setCompliance} options={COMPLIANCE_OPTIONS} />
            </Field>
          </div>
        </CardContent>
      </Card>

      {!v.ok && (
        <div className="text-[12px] text-status-fail inline-flex items-center gap-1.5">
          <AlertTriangle className="h-3.5 w-3.5" /> {v.errors} rule{v.errors === 1 ? "" : "s"} to fix before creating.
        </div>
      )}
      <div className="flex items-center gap-2 sticky bottom-0 -mx-1 px-1 pt-3 pb-1 bg-gradient-to-t from-background via-background to-transparent">
        <Button onClick={create} size="lg" disabled={!v.ok}>
          <Plus className="h-4 w-4" /> Create project
        </Button>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}

function StepHeader({ n, label, hint }: { n: number; label: string; hint: string }) {
  return (
    <div className="flex items-baseline gap-3 -mt-1">
      <span className="font-mono text-xs text-muted-foreground tabular-nums">0{n}</span>
      <div className="flex-1">
        <div className="text-sm font-semibold tracking-tight">{label}</div>
        <div className="text-[11px] text-muted-foreground mt-0.5">{hint}</div>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="text-xs uppercase tracking-wider text-muted-foreground">{label}</label>
      <div className="mt-1">{children}</div>
    </div>
  );
}
function Select({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: string[] }) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="h-9 w-full rounded-md border border-border bg-background px-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-status-purple/40"
    >
      {options.map((o) => <option key={o} value={o}>{o}</option>)}
    </select>
  );
}
