// Onboarding tour content — five stops that mirror the new IA
// (Org-scope → Project-scope → modules). Pre-Beast-Mode steps targeted
// the legacy `/modules/*` flat routes which no longer exist; this
// rewrite drives the user through the live surface.
//
// The Tour primitive (`components/ui/tour.tsx`) consumes a static array
// of TourStep — but our deep links want to land inside a specific
// project's scope. We therefore export a builder that takes the
// active project id (set by the sample-data seed on first run) and
// produces fully-qualified routes.
//
// Selector convention — every tour stop targets `data-tour="<slug>"`
// on the live element. New stops should pick a fresh slug and the
// host module tags the right node with `data-tour="..."`.
import { getActiveProjectId } from "./projects";
import type { TourStep } from "../components/ui/tour";

/** Build the 5-stop onboarding tour, anchored to the currently-active
 *  project (the sample-data seed lands one there). When there is no
 *  active project — e.g. the user dismissed every seeded project —
 *  the project-scoped stops omit the navigate hint and the spotlight
 *  falls back to a centered modal-style card. */
export function buildDemoTourSteps(projectId?: string): TourStep[] {
  const pid = projectId ?? getActiveProjectId() ?? null;
  const pp = (sub: string) => (pid ? `/p/${pid}/${sub}` : undefined);
  return [
    {
      id: "org-home",
      title: "Your projects live here",
      navigate: "/",
      target: '[data-tour="org-projects"]',
      side: "bottom",
      body: (
        <div>
          <p>
            Every workspace starts at <b>Projects</b> — a project bundles its
            architecture, environments, IaC and pipelines. Click a tile to
            enter that project's scope; the sidebar appears once you're in.
          </p>
          <p className="mt-2 text-xs text-muted-foreground">
            Two demo projects are seeded for the tour — feel free to delete or
            archive them after you've explored.
          </p>
        </div>
      ),
    },
    {
      id: "project-shell",
      title: "Each project is its own workspace",
      navigate: pp(""),
      target: 'aside',
      side: "right",
      body: (
        <div>
          <p>
            Once you're inside a project the sidebar exposes its modules —
            architecture, infrastructure, pipelines, governance, operations
            and more. Projects are isolated; you can't accidentally jump
            sideways into a different project's data.
          </p>
        </div>
      ),
    },
    {
      id: "architecture-studio",
      title: "Architecture Studio — drag, drop, generate",
      navigate: pp("architecture"),
      target: '[data-tour="studio-canvas"]',
      side: "left",
      body: (
        <div>
          <p>
            Drop services from the catalog, wire them up on a React-Flow
            canvas, then export to <b>Terraform / ARM / CloudFormation /
            Deployment Manager</b>. The Generate button is plugged into a
            multi-cloud agent — type a prompt and the canvas builds.
          </p>
          <p className="mt-2 text-xs text-muted-foreground">
            ClickOps already on the cloud? Cloud Assessment generates the
            import bundle for you — next stop.
          </p>
        </div>
      ),
    },
    {
      id: "cloud-assessment",
      title: "Cloud Assessment — connect, scan, codify",
      navigate: pp("cloud-assessment"),
      target: '[data-tour="cloud-assessment"]',
      side: "right",
      body: (
        <div>
          <p>
            Connect a real Azure subscription or AWS account → MATRIX runs a
            read-only inventory → assessment rules grade <b>risk · cost ·
            compliance</b> → ClickOps resources come back as <b>Terraform
            import blocks</b> ready to commit.
          </p>
          <p className="mt-2 text-xs text-muted-foreground">
            The demo project ships with a pre-populated scan — open the
            Findings tab to see two high-severity issues.
          </p>
        </div>
      ),
    },
    {
      id: "knowledge",
      title: "Knowledge Hub — federated search",
      navigate: pp("knowledge"),
      target: '[data-tour="knowledge"]',
      side: "bottom",
      body: (
        <div>
          <p>
            One search box over Confluence, GitHub, Notion, your TechDocs and
            the platform's own catalog. Results synthesize into a sourced
            answer instead of a list of links.
          </p>
          <p className="mt-2 text-xs text-muted-foreground">
            That's the tour. Press <kbd className="font-mono">?</kbd> any
            time for keyboard shortcuts, or the help icon to replay this.
          </p>
        </div>
      ),
    },
  ];
}

/** Legacy alias — keeps existing imports working until callers migrate
 *  to `buildDemoTourSteps()`. New code should call the builder. */
export const TOUR_STEPS: TourStep[] = buildDemoTourSteps();
