// MATRIX · Entry-flow Step 1 — Welcome / Sign-In page composer.
//
// The canonical spec is captured in ``_workspace/ENTRY_FLOW.md``.
// This file just composes:
//
//   • <BrandHero />     — the dark left panel (brand + tagline +
//                          4-line value strip + 6 trust pills)
//   • <SignInPanel />   — the white right panel (org-domain +
//                          email + password + remember + forgot +
//                          Sign In, then 4 secondary providers)
//
// Plus the "already signed in → route to the right next step"
// logic that bridges Step 1 to Steps 6-10 of the entry flow.
import { Navigate, useLocation } from "react-router-dom";

import { useSession } from "./auth-store";
import { getActive, listOrgs } from "../orgs/org-store";
import { hasWorkspaceModeBeenPicked } from "../orgs/workspace-mode";
import { BrandHero } from "./BrandHero";
import { SignInPanel } from "./SignInPanel";


export default function LoginPage() {
  const session = useSession();
  const location = useLocation();

  // Already signed in → route through the onboarding chain.
  //
  //   1. No orgs                       → /welcome      (wizard)
  //   2. Has org + active ws + no mode → /welcome/mode (premium picker)
  //   3. Everything ready              → ``from`` state OR /
  //
  // The user's explicit ``from`` (AuthGate sets this when an
  // unauthenticated request hits a protected route) wins ONLY when
  // onboarding is complete — otherwise those decisions are gates,
  // not preferences.
  if (session) {
    const fromIntent = (location.state as { from?: string } | null)?.from;
    const dest = postLoginDestination(fromIntent);
    return <Navigate to={dest} replace />;
  }

  return (
    <div className="min-h-screen w-full bg-background flex">
      <BrandHero />
      <SignInPanel />
    </div>
  );
}


function postLoginDestination(fromIntent: string | undefined): string {
  // Read cached state synchronously. Fresh logins on a new device
  // see empty caches and route to /welcome; subsequent visits
  // bypass onboarding once the choices are made.
  const orgs = listOrgs();
  if (orgs.length === 0) return "/welcome";
  const { workspace } = getActive();
  if (workspace && !hasWorkspaceModeBeenPicked(workspace.id)) {
    return "/welcome/mode";
  }
  return fromIntent ?? "/";
}


// Re-export LogoGlyph for places that don't want the wordmark
// (favicons, chips). Importing from auth/Logo keeps the brand mark
// surface in one place.
export { LogoGlyph } from "./Logo";
