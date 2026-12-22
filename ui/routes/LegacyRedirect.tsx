// LegacyRedirect — bookmarks survival.
//
// Every old flat route (`/architecture`, `/operations`, …) was moved
// under `/p/:projectId/<route>` in Commit 3 of the nav restructure.
// Direct visits to the old URL no longer match anything in the route
// table. This component is the per-old-route wrapper that:
//
//   • Looks up the last-visited project from `mado.activeProject.v1`
//     (the existing helper).
//   • Builds the new URL `/p/:lastVisited/<route>` and `<Navigate>`s.
//   • If no last-visited project: bounces to `/` (the OrgHome).
//
// Keeps existing bookmarks + in-product deep-links working through a
// router redirect rather than a 404.
import { Navigate } from "react-router-dom";
import { getActiveProjectId } from "../lib/projects";

export function LegacyRedirect({ to }: { to: string }) {
  const last = getActiveProjectId();
  if (!last) return <Navigate to="/" replace />;
  return <Navigate to={`/p/${last}/${to}`} replace />;
}
