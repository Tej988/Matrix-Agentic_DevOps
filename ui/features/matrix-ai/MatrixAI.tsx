// Matrix AI — full-screen Enterprise Platform Engineer route.
//
// Reachable at /p/:projectId/matrix-ai. The primary surface is the
// floating bottom-right launcher (``MatrixAILauncher.tsx``); this
// route exists as the "maximize" affordance — same chat, full page.
// Both share ``<MatrixAIChat />`` so state + logic stay in one place.
import { useActiveProject } from "../../lib/projects";
import { MatrixAIChat } from "./MatrixAIChat";
import { MatrixAILogo } from "./MatrixAILogo";

export default function MatrixAI() {
  const project = useActiveProject();
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="border-b border-border bg-card px-6 py-4">
        <div className="flex items-center gap-3">
          <MatrixAILogo size={40} />
          <div className="min-w-0 flex-1">
            <h1 className="text-base font-semibold text-foreground">
              Matrix AI — Enterprise Platform Engineer
            </h1>
            <p className="text-[12px] text-muted-foreground">
              Principal Platform Engineer · Cloud Architect · DevOps Lead · SRE — combined.
              {project ? (
                <>
                  {" "}Operating in <strong className="text-foreground/85">{project.name}</strong>.
                </>
              ) : (
                <> Open a project to ground answers in your live workspace.</>
              )}
            </p>
          </div>
        </div>
      </header>
      <div className="min-h-0 flex-1">
        <MatrixAIChat density="full" />
      </div>
    </div>
  );
}
