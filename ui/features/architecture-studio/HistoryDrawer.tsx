// Architecture version history (A5). Right-side slide-over listing
// snapshots (newest first) with one-line auto-summaries; clicking a snapshot
// shows the structural diff against the current canvas + an impact paragraph
// (Δ compliance / security / cost / pattern transitions) and a Revert CTA.
import { useMemo, useState } from "react";
import { X, History, ArrowRight, Plus, Minus, RotateCcw, ShieldCheck, PiggyBank, Brain } from "lucide-react";
import { Button } from "../../components/ui/button";
import type { ArchSnapshot } from "../../lib/projects";
import type { NetworkArchitecture } from "../../components/arch-editor/types";
import { diffArchitectures } from "./diff";

export function HistoryDrawer({
  open, onClose, snapshots, currentArch, onRevert,
}: {
  open: boolean;
  onClose: () => void;
  snapshots: ArchSnapshot[];
  currentArch: NetworkArchitecture;
  onRevert: (snapshot: ArchSnapshot) => void;
}) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const active = useMemo(() => snapshots.find((s) => s.id === activeId) ?? null, [snapshots, activeId]);
  const diff = useMemo(() => (active ? diffArchitectures(active.arch, currentArch) : null), [active, currentArch]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-black/40 backdrop-blur-[1px]" onClick={onClose} />
      <div className="relative w-full max-w-3xl h-full bg-card border-l border-border shadow-2xl flex flex-col">
        {/* Header */}
        <div className="px-5 py-4 border-b border-border shrink-0 flex items-center gap-2.5">
          <span className="h-8 w-8 rounded-md bg-status-purple/15 text-status-purple flex items-center justify-center shrink-0">
            <History className="h-4 w-4" />
          </span>
          <div className="flex-1 min-w-0">
            <h2 className="text-sm font-semibold leading-tight">Version history</h2>
            <div className="text-xs text-muted-foreground">{snapshots.length} snapshot{snapshots.length === 1 ? "" : "s"}</div>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground" title="Close history">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-1 min-h-0">
          {/* Snapshot list */}
          <nav className="w-64 shrink-0 border-r border-border overflow-y-auto">
            {snapshots.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-muted-foreground">
                No snapshots yet. Edits are auto-snapshotted every few seconds.
              </div>
            ) : (
              <ul>
                {snapshots.map((s) => (
                  <li key={s.id}>
                    <button
                      onClick={() => setActiveId(s.id)}
                      className={`w-full text-left px-3 py-2.5 border-b border-border transition-colors ${activeId === s.id ? "bg-secondary" : "hover:bg-accent/40"}`}
                    >
                      <div className="text-xs font-medium truncate">{s.summary}</div>
                      <div className="text-[10px] text-muted-foreground mt-0.5">{relTime(s.ts)}</div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </nav>

          {/* Diff + impact panel */}
          <div className="flex-1 min-w-0 overflow-y-auto p-5">
            {!active ? (
              <div className="text-sm text-muted-foreground py-10 text-center">Pick a snapshot to see what changed since then.</div>
            ) : (
              <>
                <div className="flex items-center gap-3 mb-4">
                  <div className="flex-1 min-w-0">
                    <h3 className="text-base font-semibold truncate">{active.summary}</h3>
                    <div className="text-xs text-muted-foreground">Snapshot taken {relTime(active.ts)} · diffed against current canvas.</div>
                  </div>
                  <Button onClick={() => onRevert(active)} variant="outline" size="sm" className="shrink-0">
                    <RotateCcw className="h-3.5 w-3.5" /> Revert to this
                  </Button>
                </div>

                {diff && (
                  <>
                    {/* Impact */}
                    <div className="grid grid-cols-3 gap-2 mb-4">
                      <ImpactTile icon={ShieldCheck} label="Compliance" value={delta(diff.impact.deltaCompliance, "%")} tone={diff.impact.deltaCompliance >= 0 ? "pass" : "warn"} />
                      <ImpactTile icon={ShieldCheck} label="Security"   value={delta(diff.impact.deltaSecurity, "%")} tone={diff.impact.deltaSecurity >= 0 ? "pass" : "warn"} />
                      <ImpactTile icon={PiggyBank}   label="Cost / mo"  value={delta(diff.impact.deltaCost, "$")} tone={diff.impact.deltaCost <= 0 ? "pass" : "warn"} />
                    </div>

                    {(diff.impact.patternsAdded.length > 0 || diff.impact.patternsRemoved.length > 0) && (
                      <div className="mb-4 rounded-md border border-status-purple/30 bg-status-purple/5 p-3">
                        <div className="text-[10px] uppercase tracking-wider text-status-purple mb-1.5 flex items-center gap-1.5">
                          <Brain className="h-3 w-3" /> Pattern transitions
                        </div>
                        {diff.impact.patternsAdded.map((p) => <Line key={`a-${p}`} sign="+" text={p} />)}
                        {diff.impact.patternsRemoved.map((p) => <Line key={`r-${p}`} sign="−" text={p} />)}
                      </div>
                    )}

                    <DiffSection title="VNets"        added={diff.addedVnets} removed={diff.removedVnets} />
                    <DiffSection title="Subnets"      added={diff.addedSubnets.map((s) => `${s.vnet}/${s.subnet}`)} removed={diff.removedSubnets.map((s) => `${s.vnet}/${s.subnet}`)} />
                    <DiffSection title="Services"     added={diff.addedServices.map((s) => `${s.name} · ${s.vnet}/${s.subnet}`)} removed={diff.removedServices.map((s) => `${s.name} · ${s.vnet}/${s.subnet}`)} />
                    <DiffSection title="Connections" added={diff.addedConnections.map((c) => `${c.from} → ${c.to}`)} removed={diff.removedConnections.map((c) => `${c.from} → ${c.to}`)} />

                    {isClean(diff) && (
                      <div className="text-sm text-status-pass mt-4 flex items-center gap-2">
                        No structural changes since this snapshot — only layout / settings moved.
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function isClean(d: ReturnType<typeof diffArchitectures>): boolean {
  return d.addedVnets.length + d.removedVnets.length + d.addedSubnets.length + d.removedSubnets.length
       + d.addedServices.length + d.removedServices.length + d.addedConnections.length + d.removedConnections.length === 0;
}

function DiffSection({ title, added, removed }: { title: string; added: string[]; removed: string[] }) {
  if (added.length === 0 && removed.length === 0) return null;
  return (
    <div className="mb-3">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">{title}</div>
      <ul className="space-y-0.5">
        {added.map((a) => <Line key={`a-${a}`} sign="+" text={a} tone="pass" />)}
        {removed.map((r) => <Line key={`r-${r}`} sign="−" text={r} tone="fail" />)}
      </ul>
    </div>
  );
}

function Line({ sign, text, tone }: { sign: string; text: string; tone?: "pass" | "fail" }) {
  const color = tone === "pass" ? "text-status-pass" : tone === "fail" ? "text-status-fail" : "text-status-purple";
  return (
    <li className="flex items-start gap-1.5 text-xs">
      <span className={`font-mono w-3 text-center shrink-0 ${color}`}>{sign}</span>
      <span className="break-all">{text}</span>
    </li>
  );
}

function ImpactTile({ icon: Icon, label, value, tone }: {
  icon: React.ComponentType<{ className?: string }>; label: string; value: string; tone: "pass" | "warn";
}) {
  const color = tone === "pass" ? "text-status-pass" : tone === "warn" ? "text-status-warning" : "";
  return (
    <div className="rounded-md border border-border bg-background p-2.5">
      <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground">
        <Icon className="h-3 w-3" /> {label}
      </div>
      <div className={`text-base font-semibold tabular-nums mt-0.5 ${color}`}>{value}</div>
    </div>
  );
}

function delta(n: number, suffix: string): string {
  if (n === 0) return "—";
  return `${n > 0 ? "+" : ""}${Math.round(n).toLocaleString()}${suffix}`;
}

function relTime(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(ms)) return "—";
  if (ms < 60_000) return "just now";
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min ago`;
  if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)} h ago`;
  return `${Math.round(ms / 86_400_000)} d ago`;
}
