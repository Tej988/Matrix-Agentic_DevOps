// Session + auth store. Real auth backed by ``/api/auth/*`` (since
// commit 3c3241f); the bearer token is stored client-side here and
// the ``api/client.ts`` request layer reads it on every call.
//
// Listener-pattern persistence — same shape as notifications-store /
// projects.ts / cloud-connect mock store. Stored in localStorage so
// a page reload keeps the session.
//
// Provider list mirrors the backend's ``User.provider`` enum.
import { useEffect, useState } from "react";

export type AuthProvider = "local" | "entra" | "saml" | "oidc" | "google" | "github";

export interface Session {
  /** Backend user id — opaque to the client; needed for some
   *  per-user store keys (`auth_store.cache` etc). */
  userId: string;
  email: string;
  name: string;
  provider: AuthProvider;
  /** ISO timestamp of last sign-in. */
  signedInAt: string;
  /** Bearer token — sent as ``Authorization: Bearer <token>`` on
   *  every API call. NEVER read this on the server; the cookie /
   *  Bearer header is the canonical source. */
  token: string;
}

const LKEY = "mado.session.v2";
// Older mock-session shape from before real auth — clear it on
// boot so users who upgrade don't see a half-valid session that
// fails every API call.
const LEGACY_KEY = "mado.session.v1";
// Remembers which email last held a session on this browser.
// When a new sign-in arrives with a different email we wipe every
// user-scoped store so user B never sees user A's projects /
// recents / catalog / dashboard state.
const LAST_EMAIL_KEY = "mado.session.lastEmail.v1";

// LocalStorage keys (and key prefixes) that hold *per-user* data.
// Every entry here is wiped on sign-out + on cross-user sign-in.
// The session key itself is intentionally NOT in this list —
// write(null) handles it.
const USER_SCOPED_KEYS: readonly string[] = [
  "mado.projects.v1",
  "mado.activeProject.v1",
  "mado.activeArch.v1",
  "mado.recent.v1",
  "mado.notifications.v1",
  "mado.catalog.entities.v1",
  "mado.techdocs.v1",
  "mado.archLibrary.v1",
  "mado.pipelineTemplates.v1",
  "mado.composer.staged.v1",
  "mado.composer.edits.v1",
  "mado.composer.added.v1",
  "mado.composer.deleted.v1",
  "mado.studio.layer.v1",
  "mado.studio.focus.v1",
  "mado.orgs.cache.v2",
  "mado.orgs.active.v2",
  "mado.workspace.modes.v1",
  "mado.cloud-assessment.config.v1",
  "mado.operations.config.v1",
  "mado.activeProject.lastVisited",
];

// Key *prefixes* — for stores that namespace by entity id (dashboard
// widgets per project, cloudConnect per connection id, etc.).
const USER_SCOPED_PREFIXES: readonly string[] = [
  "mado.dashboard.",
  "mado.cloudConnect.",
  "mado.module-setup.",
  "mado.tour.",
];

function clearUserScopedStorage(): void {
  try {
    for (const k of USER_SCOPED_KEYS) {
      localStorage.removeItem(k);
    }
    // Walk the whole keyspace once to catch every prefixed key.
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (USER_SCOPED_PREFIXES.some((p) => k.startsWith(p))) toRemove.push(k);
    }
    for (const k of toRemove) localStorage.removeItem(k);
  } catch {
    // localStorage can throw in private-browse mode / quota-full;
    // we'd rather log out cleanly than crash the auth flow.
  }
}

type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

function read(): Session | null {
  try {
    // One-time legacy cleanup — runs at most once per browser.
    try { localStorage.removeItem(LEGACY_KEY); } catch { /* ignore */ }
    const raw = localStorage.getItem(LKEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !parsed.token) return null;
    return parsed as Session;
  } catch { return null; }
}

function write(s: Session | null): void {
  try {
    if (s) localStorage.setItem(LKEY, JSON.stringify(s));
    else localStorage.removeItem(LKEY);
  } catch (e) { console.error("Failed to persist session:", e); return; }
  emit();
}

// ── Public API ─────────────────────────────────────────────────────────────


export function getSession(): Session | null { return read(); }


/** Persist a freshly-authenticated session. Called by LoginPage
 *  after a successful POST to ``/api/auth/login`` or by the
 *  /auth/callback route after the Entra OAuth flow returns. */
export function setSession(input: {
  userId: string;
  email: string;
  name: string | null;
  provider: AuthProvider;
  token: string;
}): Session {
  const trimmedEmail = input.email.trim();
  const trimmedName = (input.name ?? "").trim() || guessName(trimmedEmail);

  // Cross-user sign-in detection. If the previous session belonged
  // to a different email, wipe every user-scoped local store so the
  // new user never sees the previous user's projects / recents /
  // dashboard / catalog. The session-token cookie + bearer header
  // are the canonical identity boundary; everything else in
  // localStorage is convenience cache that MUST NOT leak.
  let previousEmail: string | null = null;
  try { previousEmail = localStorage.getItem(LAST_EMAIL_KEY); } catch { /* ignore */ }
  if (previousEmail && previousEmail !== trimmedEmail.toLowerCase()) {
    clearUserScopedStorage();
  }
  try {
    localStorage.setItem(LAST_EMAIL_KEY, trimmedEmail.toLowerCase());
  } catch { /* ignore */ }

  const session: Session = {
    userId: input.userId,
    email: trimmedEmail,
    name: trimmedName,
    provider: input.provider,
    signedInAt: new Date().toISOString(),
    token: input.token,
  };
  write(session);
  return session;
}


/** Drop the local session. Fire-and-forget the backend revoke so a
 *  network outage doesn't keep the user stranded on this device.
 *
 *  We deliberately do NOT wipe user-scoped local storage here.
 *  Projects, recents, catalog, etc. live in localStorage only
 *  (no server backend), so a wipe-on-signOut would permanently
 *  destroy the user's own data. Same-user re-login should restore
 *  the workspace.
 *
 *  The privacy boundary — preventing user B from seeing user A's
 *  data on a shared browser — is enforced in `setSession` instead:
 *  it compares the incoming email against `LAST_EMAIL_KEY` and
 *  wipes only when they differ. Same-email signOut + signIn keeps
 *  the workspace; cross-user wipes everything before the new
 *  session is established. */
export function signOut(): void {
  const s = read();
  write(null);
  if (s?.token) {
    void fetch("/api/auth/logout", {
      method: "POST",
      headers: { Authorization: `Bearer ${s.token}` },
    }).catch(() => { /* best-effort */ });
  }
}


export function useSession(): Session | null {
  const [v, setV] = useState<Session | null>(read);
  useEffect(() => {
    const l = () => setV(read());
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  return v;
}

// ── Helpers ────────────────────────────────────────────────────────────────


/** Guess a display name from an email when the backend didn't
 *  return one (e.g. Entra users with no ``name`` claim). */
function guessName(email: string): string {
  const local = email.split("@")[0] ?? "";
  return local
    .replace(/[.\-_]+/g, " ")
    .split(" ")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ") || "User";
}


/** Initials for the avatar circle in the UserMenu. */
export function initialsFor(session: Session): string {
  const parts = session.name.trim().split(/\s+/);
  const first = parts[0]?.[0] ?? "";
  const last = parts.length > 1 ? parts[parts.length - 1][0] : "";
  return (first + last).toUpperCase() || session.email[0]?.toUpperCase() || "U";
}


/** Typed client for the auth endpoints. Returned object includes
 *  the token; callers MUST persist via ``setSession()`` so the
 *  api/client.ts layer sees the bearer on subsequent calls. */
export interface AuthResponse {
  user: { id: string; email: string; name: string | null; provider: AuthProvider };
  token: string;
}


export async function postLogin(email: string, password: string): Promise<AuthResponse> {
  const res = await fetch("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    // Account lockout: the backend returns 423 with an ``X-Unlock-At``
    // header (and an ISO timestamp inside detail). Surface it on the
    // error so the panel can render a live countdown.
    const unlockHeader = res.headers.get("X-Unlock-At");
    const err = new AuthError(res.status, data.detail ?? `Login failed (${res.status})`);
    if (unlockHeader) err.unlockAt = unlockHeader;
    throw err;
  }
  return res.json();
}


/** Submit a one-time admin-issued reset token + new password.
 *  Server response is 204 on success. ``token`` is the value the
 *  admin pasted to the user out-of-band. */
export async function postResetPassword(token: string, newPassword: string): Promise<void> {
  const res = await fetch("/api/auth/reset-password", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, new_password: newPassword }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new AuthError(res.status, data.detail ?? `Reset failed (${res.status})`);
  }
}


export async function postRegister(
  email: string, password: string, name?: string,
): Promise<AuthResponse> {
  const res = await fetch("/api/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, name: name || null }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new AuthError(res.status, data.detail ?? `Registration failed (${res.status})`);
  }
  return res.json();
}


/** Check whether Entra is wired on this deployment. UI uses this
 *  to show or hide the "Continue with Microsoft" button. */
export async function isEntraConfigured(): Promise<boolean> {
  try {
    const res = await fetch("/api/auth/entra/configured");
    if (!res.ok) return false;
    const data = await res.json();
    return !!data.configured;
  } catch {
    return false;
  }
}


// ─── Step 3 — Login Method Selection ────────────────────────────────


export interface ProvidersConfigured {
  entra: boolean;
  saml: boolean;
  oidc: boolean;
  github: boolean;
}


/** Fetch which secondary providers are functional on this
 *  deployment. The Sign-In panel renders all four buttons
 *  regardless (per spec) but only the ``configured`` ones can
 *  complete a sign-in; the others 503 with a setup hint. */
export async function getProvidersConfigured(): Promise<ProvidersConfigured> {
  const fallback: ProvidersConfigured = {
    entra: false, saml: false, oidc: false, github: false,
  };
  try {
    const res = await fetch("/api/auth/providers/configured");
    if (!res.ok) return fallback;
    return (await res.json()) as ProvidersConfigured;
  } catch {
    return fallback;
  }
}


type OAuthStartFn = (returnTo?: string) => Promise<string>;

function makeStarter(slug: string, name: string): OAuthStartFn {
  return async (returnTo?: string) => {
    const q = returnTo ? `?return_to=${encodeURIComponent(returnTo)}` : "";
    const res = await fetch(`/api/auth/${slug}/start${q}`);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new AuthError(res.status, data.detail ?? `${name} start failed.`);
    }
    const data = await res.json();
    return data.authorize_url;
  };
}


/** Start the Microsoft Entra ID OAuth flow. Functional today. */
export const startEntra: OAuthStartFn = makeStarter("entra", "Entra");

/** Start the SAML SSO flow. **Stub** — 503 until SAML config env
 *  vars exist on the deployment (tracked in GO_LIVE_TRACKER.md). */
export const startSaml: OAuthStartFn = makeStarter("saml", "SAML SSO");

/** Start the Generic OIDC flow. **Stub** — 503 until OIDC config
 *  env vars exist (tracked in GO_LIVE_TRACKER.md). */
export const startOidc: OAuthStartFn = makeStarter("oidc", "OIDC");

/** Start the GitHub Enterprise OAuth flow. **Stub** — 503 until
 *  GitHub Enterprise config env vars exist (tracked in
 *  GO_LIVE_TRACKER.md). */
export const startGithub: OAuthStartFn = makeStarter("github", "GitHub Enterprise");


export class AuthError extends Error {
  /** ISO-8601 timestamp populated only on 423 Locked responses. */
  unlockAt?: string;
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = "AuthError";
  }
}


// ─── Step 2 — Tenant Resolver ───────────────────────────────────────


export interface TenantResolution {
  tenant_id: string;
  tenant_name: string;
  tenant_domain: string;
  identity_provider: "local" | "entra" | "saml" | "oidc" | "google" | "github";
  identity_provider_display_name: string | null;
  enabled_products: ("build" | "operate")[];
  region: string;
  compliance_profile: "public" | "enterprise" | "regulated";
  sso_required: boolean;
}


/** Domain → tenant lookup. Called debounced from the Sign-In panel
 *  as the user types in the Organization Domain field. Returns
 *  ``null`` when no enterprise tenant matches (the panel then
 *  shows the password-only path). Network / 5xx errors are swallowed
 *  and surfaced as ``null`` so a transient outage doesn't block
 *  sign-in. */
export async function resolveTenant(domain: string): Promise<TenantResolution | null> {
  const trimmed = domain.trim();
  if (!trimmed) return null;
  try {
    const res = await fetch(`/api/auth/tenant/resolve?domain=${encodeURIComponent(trimmed)}`);
    if (!res.ok) return null;
    const body = await res.json();
    return body ?? null;
  } catch {
    return null;
  }
}
