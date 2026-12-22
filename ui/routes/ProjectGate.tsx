// ProjectGate — wraps every /p/:projectId/* route.
//
// 1. Reads :projectId from the URL.
// 2. Resolves it against the projects store.
// 3. If unknown → redirect back to `/` (the OrgHome). Wrong-id URLs
//    don't 500 the app; they bounce to the project list.
// 4. If known → calls setActiveProjectId() as a convenience pointer
//    (so the existing localStorage-based active-project hooks keep
//    working without every module having to rewrite) and renders
//    <Outlet />.
//
// The URL is the source of truth for active project. Active-project
// localStorage becomes a "last visited" hint used by LegacyRedirect.
import { useEffect } from "react";
import { Navigate, Outlet, useParams } from "react-router-dom";
import { getProject, setActiveProjectId } from "../lib/projects";

export function ProjectGate() {
  const { projectId } = useParams<{ projectId: string }>();
  const project = projectId ? getProject(projectId) : null;

  // Mirror active-project pointer so legacy code paths keep working
  // until Commit 4 moves them to URL-derived lookups.
  useEffect(() => {
    if (project) setActiveProjectId(project.id);
  }, [project]);

  if (!projectId) return <Navigate to="/" replace />;
  if (!project) {
    // Unknown / deleted / typo'd project id — bounce to the org home.
    return <Navigate to="/" replace />;
  }
  return <Outlet />;
}
