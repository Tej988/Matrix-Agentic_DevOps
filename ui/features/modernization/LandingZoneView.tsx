// Modernization Discovery — landing-zone preview + bridge to Architecture
// Studio (C2c). Scores via analyzeArchitecture + detectPatterns so the
// preview shows the same compliance/security/cost numbers the Studio will.
// "Open in Architecture Studio" creates a new project + architecture seeded
// from the landing zone and navigates to /architecture.
import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { Building2, ArrowRight, ShieldCheck, PiggyBank, Brain, Layers } from "lucide-react";
import { Button } from "../../components/ui/button";
import {
  CLOUD_META, addArchitecture, createProject, setActiveArch, type Cloud,
} from "../../lib/projects";
import { analyzeArchitecture } from "../architecture-studio/analyze";
import { detectPatterns } from "../architecture-studio/patterns";
import { pushNotification } from "../notifications/notifications-store";
import type { ModernizationIntake, ModernizationLandingZone } from "./types";

export function LandingZoneView({ landingZone, intake }: {
  landingZone: ModernizationLandingZone;
  intake: ModernizationIntake;
}) {
  const navigate = useNavigate();
  const analysis = useMemo(() => analyzeArchitecture(landingZone, 1), [landingZone]);
  const patterns = useMemo(() => detectPatterns(landingZone), [landingZone]);
  const cm = CLOUD_META[intake.target_cloud];
  const totalServices = landingZone.vnets.reduce((s, v) => s + v.subnets.reduce((ss, sub) => ss + sub.services.length, 0), 0);

  const openInStudio = () => {
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const slug = (intake.hint?.trim() || "modernization")
      .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "modernization";
    const name = `${slug}-${stamp}`;
    const project = createProject(name, intake.target_cloud as Cloud, {
      iacFormat: intake.target_iac,
      owner: intake.hint || undefined,
      compliance: intake.constraints?.compliance,
      region: intake.constraints?.regions,
    });
    const env = project.environments[0]; // createProject seeds a "Development" env
    const arch = addArchitecture(project.id, env.id, "Landing Zone v1", { arch: landingZone });
    setActiveArch(project.id, env.id, arch.id);
    pushNotification({
      channel: "ai", title: "Landing zone opened in Studio",
      body: `Created project ${name} with the modernization landing zone.`,
      link: "/architecture",
    });
    // Use a freshly-built path so the new project (just created above)
    // is the prefix, not whatever was active before this call.
    navigate(`/p/${project.id}/architecture`);
  };

  return (
    <div className="max-w-4xl">
      <div className="flex items-start justify-between gap-4 mb-5">
        <div>
          <h2 className="text-base font-semibold flex items-center gap-2"><Building2 className="h-4 w-4 text-status-purple" /> Target landing zone</h2>
          <p className="text-xs text-muted-foreground mt-1">A best-practice {cm.label} target the modernisation roadmap will land into. Open it in the Architecture Studio to refine and publish.</p>
        </div>
        <Button onClick={openInStudio} className="gap-2 shrink-0">
          Open in Architecture Studio <ArrowRight className="h-3.5 w-3.5" />
        </Button>
      </div>

      {/* Scorecards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-5">
        <Tile icon={ShieldCheck} label="Compliance" value={`${analysis.complianceScore}%`} tone={analysis.complianceScore >= 85 ? "pass" : "warning"} />
        <Tile icon={ShieldCheck} label="Security" value={`${analysis.securityScore}%`} tone={analysis.securityScore >= 85 ? "pass" : "warning"} />
        <Tile icon={PiggyBank} label="Est. cost / mo" value={`$${analysis.monthlyUsd.toLocaleString()}`} />
        <Tile icon={Layers} label="DR readiness" value={analysis.drReadiness} tone={analysis.drReadiness === "High" ? "pass" : analysis.drReadiness === "Low" ? "fail" : "warning"} />
      </div>

      {/* Patterns */}
      {patterns.length > 0 && (
        <div className="mb-5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2 flex items-center gap-1.5"><Brain className="h-3.5 w-3.5 text-status-purple" /> Detected patterns</h3>
          <div className="flex flex-wrap gap-1.5">
            {patterns.map((p) => (
              <span key={p.id} className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded bg-status-purple/10 text-status-purple"
                title={p.evidence.join(" · ")}>
                {p.name} · {Math.round(p.confidence * 100)}%
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Topology summary */}
      <div className="rounded-xl border border-border bg-card p-5">
        <div className="flex items-center gap-2 mb-3">
          <span className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded"
            style={{ background: `${cm.color}1a`, color: cm.color }}>{cm.label}</span>
          <span className="text-xs text-muted-foreground">{landingZone.topology_pattern}</span>
          <span className="text-xs text-muted-foreground ml-auto">{landingZone.vnets.length} VNet{landingZone.vnets.length === 1 ? "" : "s"} · {totalServices} service{totalServices === 1 ? "" : "s"}</span>
        </div>

        <ul className="space-y-3">
          {landingZone.vnets.map((v) => (
            <li key={v.name} className="rounded-md border border-border bg-background p-3">
              <div className="flex items-center gap-2 text-sm">
                <span className="font-medium">{v.name}</span>
                <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-secondary text-muted-foreground">{v.role}</span>
                <span className="text-xs text-muted-foreground font-mono">{v.cidr}</span>
                <span className="text-xs text-muted-foreground ml-auto">{v.region}</span>
              </div>
              <ul className="mt-2 space-y-1">
                {v.subnets.map((s) => (
                  <li key={s.name} className="text-xs text-muted-foreground flex items-center gap-2">
                    <span className="font-mono text-foreground">{s.name}</span>
                    <span className="font-mono">{s.cidr}</span>
                    <span className="text-muted-foreground/80">[{s.purpose}]</span>
                    {s.services.length > 0 && (
                      <span className="ml-auto">{s.services.length} service{s.services.length === 1 ? "" : "s"}</span>
                    )}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function Tile({ icon: Icon, label, value, tone }: {
  icon: React.ComponentType<{ className?: string }>; label: string; value: string;
  tone?: "pass" | "warning" | "fail";
}) {
  const color = tone === "pass" ? "text-status-pass" : tone === "warning" ? "text-status-warning" : tone === "fail" ? "text-status-fail" : "";
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground"><Icon className="h-3 w-3" /> {label}</div>
      <div className={`text-lg font-semibold tabular-nums mt-0.5 ${color}`}>{value}</div>
    </div>
  );
}
