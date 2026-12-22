// Modernization Discovery — the on-ramp from a customer's existing infra to
// a MATRIX project. Three AI outputs: dependency map · roadmap · landing zone.
// Today the AI calls fall back to a deterministic offline synthesizer so the
// module is useful even before the backend agents land.
import { useState } from "react";
import { Wand2, Network, Rocket, Building2, Inbox, Loader2, Sparkles } from "lucide-react";
import { ModuleShell, type ShellSection } from "../_shared/ModuleShell";
import { useToast } from "../../components/ui/toast";
import { pushNotification } from "../notifications/notifications-store";
import { IntakeForm } from "./IntakeForm";
import { DependencyMapView } from "./DependencyMapView";
import { RoadmapView } from "./RoadmapView";
import { LandingZoneView } from "./LandingZoneView";
import { discover } from "../../lib/api/modernization";
import type { DiscoverResult, ModernizationIntake } from "./types";

type Section = "intake" | "depmap" | "roadmap" | "landing" | "sessions";

export default function ModernizationDiscovery() {
  const toast = useToast();
  const [active, setActive] = useState<Section>("intake");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DiscoverResult | null>(null);

  const onDiscover = async (intake: ModernizationIntake) => {
    setBusy(true);
    try {
      const r = await discover(intake);
      setResult(r);
      setActive("depmap");
      toast.push({ kind: "success", title: "Discovery complete", body: `${r.dependencyMap.nodes.length} components · ${r.roadmap.phases.length} phases · 1 landing zone.` });
      pushNotification({
        channel: "ai",
        title: r.source === "ai" ? "Modernization discovery complete" : "Used offline synthesizer",
        body: r.source === "ai" ? `${r.dependencyMap.nodes.length} components mapped, ${r.roadmap.phases.length}-phase roadmap.` : "AI backend unavailable — generated a baseline discovery from the intake.",
        link: "/modernize",
      });
    } catch (err) {
      toast.push({ kind: "error", title: "Discovery failed", body: err instanceof Error ? err.message : "Unknown error" });
    } finally {
      setBusy(false);
    }
  };

  const sections: ShellSection[] = [
    { id: "intake",   label: "Intake",           icon: Wand2,      group: "Discovery" },
    { id: "depmap",   label: "Dependency Map",   icon: Network,    group: "Results", badge: result?.dependencyMap.nodes.length },
    { id: "roadmap",  label: "Roadmap",          icon: Rocket,     group: "Results", badge: result?.roadmap.phases.length },
    { id: "landing",  label: "Landing Zone",     icon: Building2,  group: "Results" },
    { id: "sessions", label: "Sessions",         icon: Inbox,      group: "History" },
  ];

  return (
    <ModuleShell title="Modernization Discovery" icon={Wand2} sections={sections} active={active} onSelect={(s) => setActive(s as Section)}>
      {busy && (
        <div className="mb-4 flex items-center gap-3 rounded-md border border-status-purple/40 bg-status-purple/5 px-4 py-2.5 text-sm">
          <Loader2 className="h-4 w-4 animate-spin text-status-purple" />
          <span>Running discovery — dependency map, roadmap, and landing zone…</span>
        </div>
      )}

      {result?.source === "offline" && active !== "intake" && (
        <div className="mb-4 inline-flex items-center gap-1.5 rounded-md border border-status-info/40 bg-status-info/5 px-2.5 py-1 text-[11px] text-status-info">
          <Sparkles className="h-3 w-3" /> Offline synthesizer — backend agents will replace this when MADO_LLM_PROVIDER is wired.
        </div>
      )}

      {active === "intake" && <IntakeForm onSubmit={onDiscover} busy={busy} />}

      {active === "depmap" && (result
        ? <DependencyMapView depMap={result.dependencyMap} />
        : <Empty msg="Submit the intake form to see the dependency map." onGo={() => setActive("intake")} />
      )}

      {active === "roadmap" && (result
        ? <RoadmapView roadmap={result.roadmap} />
        : <Empty msg="Submit the intake form to see the modernization roadmap." onGo={() => setActive("intake")} />
      )}

      {active === "landing" && (result
        ? <LandingZoneView landingZone={result.landingZone} intake={result.intake} />
        : <Empty msg="Submit the intake form to see the target landing zone." onGo={() => setActive("intake")} />
      )}

      {active === "sessions" && (
        <div className="max-w-3xl text-sm text-muted-foreground">
          Session history lands when the backend agents are wired (server-side persistence reuses the existing <code className="font-mono text-foreground">sessions</code> table with a <code className="font-mono text-foreground">kind: "modernization"</code> discriminator). For now, each discovery is held in-memory for the current page.
        </div>
      )}
    </ModuleShell>
  );
}

function Empty({ msg, onGo }: { msg: string; onGo: () => void }) {
  return (
    <div className="max-w-md mx-auto text-center py-12">
      <Wand2 className="h-6 w-6 mx-auto mb-2 text-status-purple/70" />
      <p className="text-sm text-muted-foreground">{msg}</p>
      <button onClick={onGo} className="mt-3 text-xs text-status-purple underline">Go to Intake</button>
    </div>
  );
}
