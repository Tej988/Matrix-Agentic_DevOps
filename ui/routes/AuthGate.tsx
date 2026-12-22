// AuthGate — wraps every protected route. When the user has no
// session, redirects to /login and remembers where they were heading
// so the LoginPage can bounce them back on success.
//
// Used as a layout route in main.tsx wrapping the entire app shell.
// Per the Q2 follow-up plan: when real OAuth ships, this gate ALSO
// validates token expiry + kicks off a silent refresh — for now the
// localStorage Session is treated as opaquely valid until signOut.
import { Navigate, Outlet, useLocation } from "react-router-dom";
import { useSession } from "../features/auth/auth-store";
import { MatrixAILauncher } from "../features/matrix-ai/MatrixAILauncher";

export function AuthGate() {
  const session = useSession();
  const location = useLocation();
  if (!session) {
    // Preserve the user's intended destination so LoginPage can
    // bounce them back to it after sign-in.
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  }
  // Global Matrix AI launcher — rendered once at the AuthGate so the
  // floating bottom-right button (and its ⌘K hotkey) is available on
  // every authenticated route, persisting across navigation. The
  // /login and /share routes sit outside AuthGate and therefore do
  // not get the launcher.
  return (
    <>
      <Outlet />
      <MatrixAILauncher />
    </>
  );
}
