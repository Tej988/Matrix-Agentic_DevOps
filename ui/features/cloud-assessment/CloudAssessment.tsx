// Cloud Assessment — the Q1 flagship surface.
//
// Phase 1 (this commit): Connections tab works end-to-end with Azure SP
// + AWS access-key / assume-role auth, backend stub that validates the
// payload locally + persists in-memory. Scans / Inventory / Findings /
// Imports are visible in the sub-nav with "Phase N — coming" placeholders
// so the user can see the roadmap; each lights up as the phase ships.
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Cloud, ScanLine, Boxes, AlertTriangle, FileCode, Construction,
} from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { ModuleShell, type ShellSection } from "../_shared/ModuleShell";
import { ConnectionsView } from "./views/ConnectionsView";
import { ScansView } from "./views/ScansView";
import { InventoryView } from "./views/InventoryView";
import { FindingsView } from "./views/FindingsView";
import { ImportsView } from "./views/ImportsView";
import { CloudAssessmentSetup } from "./setup/CloudAssessmentSetup";
import { useModuleSetupStatus } from "../_shared/module-setup-state";
import { useActiveProject } from "../../lib/projects";
import { InfraAgentBanner } from "./InfraAgentBanner";

type Tab = "connections" | "scans" | "inventory" | "findings" | "imports";

const SECTIONS: ShellSection[] = [
  { id: "connections", label: "Connections", icon: Cloud,            group: "Connect" },
  { id: "scans",       label: "Scans",       icon: ScanLine,         group: "Discover" },
  { id: "inventory",   label: "Inventory",   icon: Boxes,            group: "Discover" },
  { id: "findings",    label: "Findings",    icon: AlertTriangle,    group: "Assess" },
  { id: "imports",     label: "Terraform imports", icon: FileCode,   group: "Codify" },
];

export default function CloudAssessment() {
  // First-run setup gate — same pattern as Architecture Studio +
  // Operations. Fresh status (no setup completed/skipped for the
  // active project) → render the 2-step setup screen.
  const project = useActiveProject();
  const setupStatus = useModuleSetupStatus("cloud-assessment", project?.id ?? null);
  if (setupStatus === "fresh") return <CloudAssessmentSetup />;

  // Allow the sub-tab to be set via ?tab=… so other surfaces can deep-link
  // (Scans view has a "View inventory" button that does exactly this).
  const [searchParams, setSearchParams] = useSearchParams();
  const initial = (searchParams.get("tab") as Tab) || "connections";
  const [tab, setTab] = useState<Tab>(initial);
  useEffect(() => {
    const q = searchParams.get("tab");
    if (q && q !== tab && SECTIONS.some((s) => s.id === q)) setTab(q as Tab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);
  const onSelect = (id: string) => {
    setTab(id as Tab);
    const next = new URLSearchParams(searchParams);
    if (id === "connections") next.delete("tab");
    else next.set("tab", id);
    setSearchParams(next, { replace: true });
  };
  return (
    <div data-tour="cloud-assessment" className="contents">
      <ModuleShell
        title="Cloud Assessment"
        icon={Cloud}
        sections={SECTIONS}
        active={tab}
        onSelect={onSelect}
        hero={{
          eyebrow: "WORKSPACE · CLOUD ASSESSMENT",
          title: "Live inventory · findings · Terraform import",
          description:
            "Connect Azure + AWS, scan live inventory, surface risk + cost + compliance findings, and codify clickops resources via Terraform import — all through the Infra Agent loop.",
          icon: Cloud,
          accent: "var(--color-agent-infra)",
        }}
        headerRight={<InfraAgentBanner />}
      >
        {tab === "connections" && <ConnectionsView />}
        {tab === "scans"       && <ScansView />}
        {tab === "inventory"   && <InventoryView />}
        {tab === "findings"    && <FindingsView />}
        {tab === "imports"     && <ImportsView />}
      </ModuleShell>
    </div>
  );
}

function ComingSoon({ phase, what, detail }: { phase: string; what: string; detail: string }) {
  return (
    <div className="max-w-3xl">
      <Card><CardContent className="p-6 flex flex-col items-start gap-3">
        <div className="h-10 w-10 rounded-md bg-status-warning/10 text-status-warning flex items-center justify-center">
          <Construction className="h-5 w-5" />
        </div>
        <div>
          <h2 className="text-base font-semibold inline-flex items-center gap-2">
            {what}
            <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-status-warning/10 text-status-warning border border-status-warning/30">{phase} · coming</span>
          </h2>
          <p className="text-sm text-muted-foreground mt-1 leading-relaxed">{detail}</p>
        </div>
        <p className="text-xs text-muted-foreground">
          Tracked in the internal planning doc. Until then, the Connections tab persists your credentials so the moment the scanner ships, you can scan with one click.
        </p>
      </CardContent></Card>
    </div>
  );
}
