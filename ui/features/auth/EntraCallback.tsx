// Entra OAuth callback — the page Microsoft redirects to after a
// successful Entra sign-in.
//
// The backend's ``/api/auth/entra/callback`` route exchanges the
// auth code, creates a session, then redirects here with the
// bearer token + ``return_to`` in the URL fragment (NOT the query
// string — so the token never hits server access logs or referer
// headers).
//
// We parse the fragment, fetch ``/api/auth/me`` to populate the
// rest of the session shape, persist the session, then navigate
// to ``return_to`` (defaulting to ``/``).
import { useEffect, useState } from "react";
import { Navigate } from "react-router-dom";
import { Loader2 } from "lucide-react";

import { setSession } from "./auth-store";


export default function EntraCallback() {
  const [status, setStatus] = useState<"working" | "done" | "error">("working");
  const [error, setError] = useState<string>("");
  const [returnTo, setReturnTo] = useState<string>("/");

  useEffect(() => {
    (async () => {
      try {
        // Fragment format: ``#token=<...>&return_to=<...>``.
        const frag = window.location.hash.replace(/^#/, "");
        const params = new URLSearchParams(frag);
        const token = params.get("token");
        const rt = params.get("return_to") || "/";
        if (!token) {
          setStatus("error");
          setError("Microsoft sign-in did not return a token.");
          return;
        }

        // Pull the user's email + name from /api/auth/me so the
        // local session has everything the rest of the app expects.
        const meRes = await fetch("/api/auth/me", {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!meRes.ok) {
          setStatus("error");
          setError("Couldn't validate the Microsoft session. Please try again.");
          return;
        }
        const me = await meRes.json();

        setSession({
          userId: me.id,
          email: me.email,
          name: me.name,
          provider: me.provider,
          token,
        });

        // Scrub the fragment from the URL so a back-button doesn't
        // re-show the token in the location bar.
        try {
          window.history.replaceState(null, "", "/auth/callback");
        } catch { /* best-effort */ }

        setReturnTo(rt);
        setStatus("done");
      } catch (err) {
        setStatus("error");
        setError(err instanceof Error ? err.message : "Microsoft sign-in failed.");
      }
    })();
  }, []);

  if (status === "done") {
    return <Navigate to={returnTo} replace />;
  }

  return (
    <div className="min-h-screen w-full flex items-center justify-center bg-slate-950 text-slate-100 px-6">
      <div className="max-w-md w-full text-center">
        {status === "working" && (
          <>
            <Loader2 className="mx-auto h-7 w-7 animate-spin text-indigo-400" />
            <h1 className="mt-5 text-base font-semibold tracking-tight">
              Finishing your Microsoft sign-in…
            </h1>
            <p className="mt-1.5 text-[12px] text-slate-400">
              Validating the token and resolving your workspace.
            </p>
          </>
        )}
        {status === "error" && (
          <>
            <h1 className="text-base font-semibold tracking-tight text-rose-400">
              Sign-in didn't complete
            </h1>
            <p className="mt-1.5 text-[12px] text-slate-400">{error}</p>
            <a
              href="/login"
              className="mt-5 inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-4 py-2 text-[12.5px] font-medium text-white hover:brightness-110"
            >
              Back to sign in
            </a>
          </>
        )}
      </div>
    </div>
  );
}
