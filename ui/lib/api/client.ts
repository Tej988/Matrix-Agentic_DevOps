// Typed API client — minimal wrapper around ``fetch`` that every new
// module-level api file should adopt. Older files (``architecture.ts``,
// ``cloud-connect.ts``, …) roll their own ``post`` helper; they'll
// adopt this one as they get touched. No bulk migration here.
//
// What it does:
//   • Auto-injects ``X-User-Email`` from the current auth-store
//     session. The orgs router uses this header today; when real
//     OAuth lands the swap is one-liner here (inject ``Authorization:
//     Bearer <token>`` instead).
//   • Parses the backend's ``{detail: string}`` error envelope into
//     a typed ``ApiError`` the caller can match on.
//   • ``AbortSignal`` pass-through so per-route hooks can cancel
//     in-flight requests when the user navigates away.
//
// Verbs: ``get`` / ``post`` / ``patch`` / ``delete_``. (``delete``
// is a reserved word in JS-as-class-method contexts, so we suffix
// with an underscore.)
import { getSession } from "../../features/auth/auth-store";


/** A structured error from any API call. The HTTP status is exposed
 *  so callers can branch — e.g. tolerate 404 ("doesn't exist yet"),
 *  surface a toast on 422 ("invalid input"), redirect on 401. */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly detail?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}


interface RequestOpts {
  signal?: AbortSignal;
  /** Override or add headers. Auth + content-type are set automatically. */
  headers?: Record<string, string>;
}


async function request<T>(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body: unknown,
  opts: RequestOpts = {},
): Promise<T> {
  const session = getSession();
  const headers: Record<string, string> = {
    ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    // Bearer token — real auth path. Send when we have a session
    // token; the backend's middleware reads + validates.
    ...(session?.token ? { Authorization: `Bearer ${session.token}` } : {}),
    // Legacy fallback header — kept ONLY for routes that haven't
    // migrated to bearer yet (currently the orgs router). Remove
    // when those routes read from the authenticated session.
    ...(session?.email ? { "X-User-Email": session.email } : {}),
    ...(opts.headers ?? {}),
  };

  const res = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: opts.signal,
  });

  // 401 = expired / revoked bearer. Clear the local session so the
  // AuthGate bounces the user back to /login. Skip if the call was
  // to /api/auth/* itself (login + me are allowed to 401 without
  // triggering a global logout).
  if (res.status === 401 && session?.token && !path.startsWith("/api/auth/")) {
    try {
      localStorage.removeItem("mado.session.v2");
      // Hard-reload so AuthGate re-runs and React state resets.
      window.location.assign("/login");
    } catch { /* best-effort */ }
  }

  if (!res.ok) {
    // Try to lift the backend's `{detail}` payload; fall back to
    // status text if the body isn't JSON.
    let detail: unknown = undefined;
    let message = `${method} ${path} → HTTP ${res.status}`;
    try {
      const data = (await res.json()) as { detail?: unknown };
      detail = data.detail;
      if (typeof data.detail === "string") {
        message = `${method} ${path} → ${res.status}: ${data.detail}`;
      }
    } catch {
      // Body wasn't JSON — keep the basic message.
    }
    throw new ApiError(res.status, message, detail);
  }

  // No-content responses (204) — return null cast through. The caller's
  // TypeScript binding makes the cast safe.
  if (res.status === 204 || res.headers.get("content-length") === "0") {
    return null as T;
  }
  return res.json() as Promise<T>;
}


export const api = {
  get:    <T>(path: string, opts?: RequestOpts)               => request<T>("GET", path, undefined, opts),
  post:   <T>(path: string, body: unknown, opts?: RequestOpts) => request<T>("POST", path, body, opts),
  patch:  <T>(path: string, body: unknown, opts?: RequestOpts) => request<T>("PATCH", path, body, opts),
  delete_: <T>(path: string, opts?: RequestOpts)              => request<T>("DELETE", path, undefined, opts),
};


/** Tiny ergonomic check — "is this error a 404 from the API?".
 *  Used by store helpers that want to differentiate "row doesn't
 *  exist" from "network is down." */
export function isApiNotFound(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404;
}


/** Same shape, for the "validation error" case (422). The orgs
 *  router surfaces blank-name + last-owner refusal here. */
export function isApiValidation(err: unknown): boolean {
  return err instanceof ApiError && err.status === 422;
}
