import { Link } from "react-router-dom";
import { ArrowLeft, Sparkles } from "lucide-react";
import { PageContainer, PageHeader } from "../../components/ui/section";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "../../components/ui/card";
import { Button } from "../../components/ui/button";
import { Badge } from "../../components/ui/badge";
import type { ModuleDef } from "../../lib/registry";

const STAGE_VARIANT: Record<string, "pass" | "info" | "warning" | "outline"> = {
  ga: "pass", beta: "info", alpha: "warning", planned: "outline",
};

/** Scaffold for Mission-Control surfaces not yet implemented. Reuses the design
 * system so the registry/sidebar are fully navigable while modules are built out
 * (see docs/redesign/11-migration-and-phasing.md for phase order). */
export function ModulePlaceholder({ def }: { def: ModuleDef }) {
  const Icon = def.icon;
  return (
    <PageContainer>
      <PageHeader
        title={
          <>
            <Icon className="h-6 w-6 text-status-purple" /> {def.label}
            <Badge variant={STAGE_VARIANT[def.stage] ?? "outline"} className="ml-1">{def.stage}</Badge>
          </>
        }
        description={def.blurb}
        actions={
          <Link to="/"><Button variant="outline" size="sm"><ArrowLeft className="h-4 w-4" /> AI Workspace</Button></Link>
        }
      />
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Feels like: {def.feelsLike}</CardTitle>
          <CardDescription>This surface is scaffolded. Start a run from the AI Workspace to see it light up here as it's built.</CardDescription>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          <Link to="/" className="inline-flex items-center gap-1.5 text-foreground hover:underline">
            <Sparkles className="h-4 w-4 text-status-purple" /> Describe what you want to build →
          </Link>
        </CardContent>
      </Card>
    </PageContainer>
  );
}
