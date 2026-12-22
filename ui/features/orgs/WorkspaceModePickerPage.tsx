// /welcome/mode route — the premium full-bleed Build vs Operate
// vs Hybrid picker presented immediately after the onboarding
// wizard creates the workspace. Wraps WorkspaceModePicker with the
// persistence + routing decisions that depend on the live org store.
import { Navigate, useNavigate } from "react-router-dom";

import { useSession } from "../auth/auth-store";
import { useActive } from "./org-store";
import { setWorkspaceMode, type WorkspaceMode } from "./workspace-mode";
import { WorkspaceModePicker } from "./WorkspaceModePicker";


export default function WorkspaceModePickerPage() {
  const session = useSession();
  const { workspace } = useActive();
  const navigate = useNavigate();

  // Guard: landing here without an active workspace (refresh
  // mid-flow, manual URL, race between createOrg + setActive)
  // would silently no-op the mode write and loop the user back
  // to this same page on next login. Bounce to /welcome so the
  // wizard re-establishes the org + workspace first.
  if (!workspace?.id) {
    return <Navigate to="/welcome" replace />;
  }

  const firstName = session?.name?.split(" ")[0] ?? "";

  return (
    <WorkspaceModePicker
      greeting={firstName ? `Welcome, ${firstName}` : undefined}
      onPick={async (mode: WorkspaceMode) => {
        setWorkspaceMode(workspace.id, mode);
        // Land users in the surface that best matches their choice.
        // Build / Hybrid → Command Center (the panoramic home with
        // the launcher grid — they pick a module from there).
        // Operate → Operations module (flat /operations route bounces
        // through LegacyRedirect to the project-scoped page, where
        // the OperationsSetup gate then walks them through ticket
        // intake + on-call config).
        navigate(mode === "operate" ? "/operations" : "/");
      }}
    />
  );
}
