// MATRIX · Entry-flow Step 1 — Sign-in panel (right side of the
// welcome / sign-in screen).
//
// Order locked to the founder's spec in ``_workspace/ENTRY_FLOW.md``:
//
//   1. Organization Domain          (input — optional today; powers
//                                    Step 2 "Tenant detection" once
//                                    that endpoint lands)
//   2. User ID / Email
//   3. Password
//   4. Remember this device         (checkbox)
//   5. Forgot password?             (link → modal/toast for v1)
//   6. Sign In                      (primary CTA)
//
// Below the form, in order:
//
//   7. Continue with Microsoft Entra ID    (functional when configured)
//   8. Continue with Enterprise SSO        (placeholder; v2)
//   9. Continue with GitHub Enterprise     (placeholder; v2)
//  10. Admin / Demo Login                  (one-click demo seed)
//
// "Create account" is intentionally a small secondary link at the
// bottom — this screen is login-first per enterprise convention.
import { useEffect, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import {
  ArrowRight, Building2, Check, Eye, EyeOff, Github, Globe2, KeyRound,
  Loader2, Lock, Mail, ShieldCheck, UserCircle2,
} from "lucide-react";

import { Input } from "../../components/ui/input";
import { useToast } from "../../components/ui/toast";
import { Logo } from "./Logo";
import {
  AuthError, getProvidersConfigured, postLogin, postRegister, postResetPassword,
  resolveTenant, setSession, startEntra, startGithub, startOidc, startSaml,
  type ProvidersConfigured, type TenantResolution,
} from "./auth-store";


type AuthMode = "login" | "register";


export interface SignInPanelProps {
  /** Optional initial mode — defaults to ``"login"``. */
  initialMode?: AuthMode;
}


export function SignInPanel({ initialMode = "login" }: SignInPanelProps) {
  const reduced = useReducedMotion();
  const toast = useToast();

  // ── State ─────────────────────────────────────────────────────────
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [orgDomain, setOrgDomain] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState<null | "form" | "entra" | "saml" | "oidc" | "github" | "demo">(null);
  const [error, setError] = useState<string | null>(null);
  // Per-provider "configured" map fetched on mount. All four buttons
  // render regardless (per spec); only the ``true`` ones can
  // complete a sign-in. The others 503 with a polite setup-hint
  // toast on click.
  const [providers, setProviders] = useState<ProvidersConfigured>({
    entra: false, saml: false, oidc: false, github: false,
  });

  // Step 2 — tenant resolver. ``undefined`` = haven't asked yet,
  // ``null`` = resolved-but-no-match, ``object`` = resolved tenant.
  const [tenant, setTenant] = useState<TenantResolution | null | undefined>(undefined);
  const [resolving, setResolving] = useState(false);

  // Step 4 — Account lockout (423 Locked). ``unlockAt`` is the ISO
  // timestamp the backend returned in the X-Unlock-At header; the
  // countdown banner ticks once a second until it expires.
  const [lockoutUntil, setLockoutUntil] = useState<Date | null>(null);
  const [now, setNow] = useState<number>(() => Date.now());
  useEffect(() => {
    if (!lockoutUntil) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [lockoutUntil]);
  const lockoutRemainingSec = lockoutUntil
    ? Math.max(0, Math.ceil((lockoutUntil.getTime() - now) / 1000))
    : 0;
  const isLocked = lockoutRemainingSec > 0;
  useEffect(() => {
    if (lockoutUntil && lockoutRemainingSec === 0) setLockoutUntil(null);
  }, [lockoutRemainingSec, lockoutUntil]);

  // Step 4 — "Forgot password?" modal. Two affordances: contact
  // admin (default) + enter a one-time reset code an admin issued.
  const [forgotOpen, setForgotOpen] = useState(false);

  // Debounced tenant resolution — fires 320ms after the user stops
  // typing in the org-domain field. Drives the inline resolution
  // chip + the SSO-required UX collapse below.
  useEffect(() => {
    if (!orgDomain.trim() || orgDomain.trim().length < 4) {
      setTenant(undefined);
      setResolving(false);
      return;
    }
    setResolving(true);
    let cancelled = false;
    const t = window.setTimeout(async () => {
      const r = await resolveTenant(orgDomain);
      if (cancelled) return;
      setTenant(r);
      setResolving(false);
    }, 320);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [orgDomain]);

  // SSO-required tenant → collapse password fields, surface only
  // the matching IdP. Email stays visible (some IdPs route by it).
  const ssoRequired = !!tenant?.sso_required;

  // Detect Entra availability on mount. Other secondary providers
  // Step 3 — fetch the full provider-configuration map on mount.
  // Drives which secondary buttons can actually complete a flow
  // vs. which render but 503 on click with a setup-hint toast.
  useEffect(() => {
    let cancelled = false;
    void getProvidersConfigured().then((p) => { if (!cancelled) setProviders(p); });
    return () => { cancelled = true; };
  }, []);

  // ── Handlers ──────────────────────────────────────────────────────
  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim() || !password) return;
    if (isLocked) return;  // safety — button is disabled anyway
    setBusy("form"); setError(null);
    try {
      const resp = mode === "login"
        ? await postLogin(email.trim(), password)
        : await postRegister(email.trim(), password, name.trim() || undefined);
      // Optional "Remember this device" — captured client-side for
      // now. The session-TTL knob lands when the backend gains a
      // ``long_lived: bool`` parameter on POST /api/auth/login.
      try {
        localStorage.setItem("mado.auth.remember", remember ? "1" : "0");
      } catch { /* best-effort */ }
      // Org domain hint stays local until Step 2 (Tenant detection)
      // backend exists. Persisting it now means returning users see
      // their domain pre-filled.
      if (orgDomain.trim()) {
        try { localStorage.setItem("mado.auth.org-domain", orgDomain.trim()); } catch { /* noop */ }
      }
      setSession({
        userId: resp.user.id,
        email: resp.user.email,
        name: resp.user.name,
        provider: resp.user.provider,
        token: resp.token,
      });
    } catch (err) {
      if (err instanceof AuthError && err.status === 423 && err.unlockAt) {
        // Account lockout — start the countdown banner. Generic
        // 401 messaging is replaced by the locked-out copy below.
        const until = new Date(err.unlockAt);
        if (!Number.isNaN(until.getTime())) {
          setLockoutUntil(until);
          setNow(Date.now());
        }
        setError(null);
      } else {
        setError(err instanceof AuthError ? err.message : "Couldn't reach the server. Try again.");
      }
    } finally {
      setBusy(null);
    }
  }

  async function onProviderClick(
    kind: "entra" | "saml" | "oidc" | "github",
    name: string,
  ) {
    if (busy) return;
    setBusy(kind); setError(null);
    const starters = { entra: startEntra, saml: startSaml, oidc: startOidc, github: startGithub };
    try {
      const url = await starters[kind]("/");
      window.location.assign(url);
    } catch (err) {
      // Stub providers return 503 with a helpful detail; surface
      // it directly so the user knows it's a config gap, not a
      // generic error.
      if (err instanceof AuthError && err.status === 503) {
        toast.push({
          kind: "info",
          title: `${name} not configured yet`,
          body: err.message,
        });
      } else {
        setError(err instanceof AuthError ? err.message : `Couldn't start ${name} sign-in.`);
      }
      setBusy(null);
    }
  }

  const onEntra = () => onProviderClick("entra", "Microsoft Entra ID");
  const onSaml = () => onProviderClick("saml", "SAML SSO");
  const onOidc = () => onProviderClick("oidc", "Generic OIDC");
  const onGithub = () => onProviderClick("github", "GitHub Enterprise");

  async function onDemo() {
    if (busy) return;
    setBusy("demo"); setError(null);
    // Demo login = try login first, register on 401. Single
    // deterministic account so support can repro user reports.
    const demoEmail = "demo@matrix.local";
    const demoPassword = "matrix-demo-pw-987654";
    try {
      let resp;
      try {
        resp = await postLogin(demoEmail, demoPassword);
      } catch (e) {
        if (e instanceof AuthError && e.status === 401) {
          resp = await postRegister(demoEmail, demoPassword, "Demo Admin");
        } else {
          throw e;
        }
      }
      setSession({
        userId: resp.user.id,
        email: resp.user.email,
        name: resp.user.name,
        provider: resp.user.provider,
        token: resp.token,
      });
    } catch (err) {
      setError(err instanceof AuthError ? err.message : "Demo login is unavailable on this deployment.");
      setBusy(null);
    }
  }

  function onForgotPassword(e: React.MouseEvent) {
    e.preventDefault();
    setForgotOpen(true);
  }

  // ── Hydration: pre-fill org domain from last sign-in ──────────────
  useEffect(() => {
    try {
      const stored = localStorage.getItem("mado.auth.org-domain");
      if (stored) setOrgDomain(stored);
      const r = localStorage.getItem("mado.auth.remember");
      if (r === "0") setRemember(false);
    } catch { /* noop */ }
  }, []);

  const isLogin = mode === "login";
  const minPw = isLogin ? 1 : 8;
  // SSO-required tenants hide the password field entirely, so the
  // Sign In button is also hidden — the user goes through the IdP
  // CTA instead. Form-submit becomes a no-op in that branch.
  const canSubmit =
    !ssoRequired && busy === null && !isLocked &&
    email.trim().length >= 5 && password.length >= minPw;

  return (
    <main className="flex flex-1 lg:w-[460px] lg:flex-none lg:max-w-[480px] flex-col items-center justify-center px-6 sm:px-10 py-10 lg:py-14 bg-background">
      <motion.div
        initial={reduced ? false : { opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, ease: [0.4, 0, 0.2, 1] }}
        className="w-full max-w-sm flex flex-col gap-5"
      >
        {/* Mobile-only brand mark — left column is hidden under lg */}
        <div className="lg:hidden mx-auto">
          <Logo size={28} wordmark />
        </div>

        {/* Header */}
        <header className="flex flex-col gap-1.5">
          <p className="text-xs font-medium tracking-wide text-status-purple uppercase">
            {isLogin ? "Sign in" : "Create account"}
          </p>
          <h2 className="text-[22px] font-semibold tracking-tight text-foreground">
            {isLogin ? "Welcome back to MATRIX" : "Get started with MATRIX"}
          </h2>
          <p className="text-[12.5px] text-muted-foreground">
            {isLogin
              ? "Sign in to your enterprise tenant. SSO + password are supported."
              : "Create your account — your admin can add you to a tenant after."}
          </p>
        </header>

        {/* Primary form — org / email / password */}
        <form onSubmit={onSubmit} className="flex flex-col gap-3">
          <FieldRow
            id="org-domain"
            label="Organization domain"
            optional
            help="We use this to route you to your SSO provider when applicable."
            icon={<Building2 className="h-3.5 w-3.5 text-muted-foreground" />}
            trailing={
              resolving ? (
                <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 animate-spin text-muted-foreground" />
              ) : tenant ? (
                <Check className="absolute right-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-status-pass" />
              ) : null
            }
          >
            <Input
              id="org-domain"
              type="text"
              autoComplete="organization"
              value={orgDomain}
              onChange={(e) => setOrgDomain(e.target.value)}
              placeholder="acme.com"
              className="text-sm pl-9 pr-9"
            />
          </FieldRow>

          {/* Resolution chip — renders below the org-domain field
              when a tenant matches OR explicitly when no match. The
              founder spec lists the six fields verbatim, so we
              render each as a labeled row in the chip. */}
          {tenant && <TenantResolutionChip t={tenant} />}
          {tenant === null && orgDomain.trim().length >= 4 && !resolving && (
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              No enterprise tenant found for{" "}
              <span className="font-mono text-foreground">{orgDomain.trim()}</span>.
              {" "}You can still sign in with email below.
            </p>
          )}

          <FieldRow
            id="login-email"
            label={isLogin ? "User ID / Email" : "Work email"}
            icon={<Mail className="h-3.5 w-3.5 text-muted-foreground" />}
          >
            <Input
              id="login-email"
              type="email"
              autoFocus
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@yourcompany.com"
              className="text-sm pl-9"
            />
          </FieldRow>

          {/* Password collapses when the resolved tenant has
              ``sso_required=true`` — admin enforces SSO-only sign-in
              tenant-wide. A friendly notice replaces the field so
              the user knows where to click next. */}
          {ssoRequired ? (
            <div className="rounded-md border border-status-purple/30 bg-status-purple/5 px-3 py-2.5">
              <div className="flex items-start gap-2.5">
                <Lock className="h-3.5 w-3.5 shrink-0 mt-0.5 text-status-purple" />
                <div className="text-[12px] leading-relaxed">
                  <p className="font-medium text-foreground">
                    SSO is required for this tenant.
                  </p>
                  <p className="mt-0.5 text-muted-foreground">
                    Continue with{" "}
                    <span className="font-medium text-foreground">
                      {tenant?.identity_provider_display_name ?? providerLabel(tenant!.identity_provider)}
                    </span>{" "}
                    below. Password sign-in is disabled by your admin.
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <FieldRow
              id="login-password"
              label="Password"
              optional={false}
              help={!isLogin ? "Use 8+ characters with a mix of letters + numbers." : undefined}
              icon={<KeyRound className="h-3.5 w-3.5 text-muted-foreground" />}
              trailing={
                <button
                  type="button"
                  onClick={() => setShowPw(!showPw)}
                  aria-label={showPw ? "Hide password" : "Show password"}
                  className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex h-7 w-7 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                >
                  {showPw ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              }
            >
              <Input
                id="login-password"
                type={showPw ? "text" : "password"}
                required={!ssoRequired}
                autoComplete={isLogin ? "current-password" : "new-password"}
                minLength={minPw}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={isLogin ? "Enter your password" : "Pick a strong password"}
                className="text-sm pl-9 pr-9"
              />
            </FieldRow>
          )}

          {!isLogin && (
            <FieldRow
              id="login-name"
              label="Display name"
              optional
              icon={<UserCircle2 className="h-3.5 w-3.5 text-muted-foreground" />}
            >
              <Input
                id="login-name"
                autoComplete="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Jane Doe"
                className="text-sm pl-9"
              />
            </FieldRow>
          )}

          {/* Remember this device + Forgot password */}
          {isLogin && !ssoRequired && (
            <div className="flex items-center justify-between pt-0.5 text-[12px]">
              <label className="inline-flex items-center gap-1.5 cursor-pointer select-none text-muted-foreground hover:text-foreground transition-colors">
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(e) => setRemember(e.target.checked)}
                  className="h-3.5 w-3.5 accent-status-purple"
                />
                Remember this device
              </label>
              <a
                href="#forgot"
                onClick={onForgotPassword}
                className="text-status-purple font-medium hover:underline underline-offset-4"
              >
                Forgot password?
              </a>
            </div>
          )}

          {/* Lockout countdown banner — replaces the generic error
              banner when the account is locked. Live ticks down once
              a second until the sliding window clears. */}
          {isLocked && (
            <div
              role="alert"
              className="rounded-md border border-status-fail/40 bg-status-fail/10 px-3 py-2 text-[12px] text-status-fail flex items-center gap-2"
            >
              <Lock className="h-3.5 w-3.5 shrink-0" />
              <span>
                Account temporarily locked after repeated failed sign-ins.
                <span className="font-mono ml-1">Try again in {formatRemaining(lockoutRemainingSec)}.</span>
              </span>
            </div>
          )}

          {/* Error banner */}
          {error && !isLocked && (
            <div
              role="alert"
              className="rounded-md border border-status-fail/30 bg-status-fail/10 px-3 py-2 text-[12px] text-status-fail"
            >
              {error}
            </div>
          )}

          {/* Primary CTA — Sign In. Hidden tenant-wide when SSO
              is required; users go through the matching IdP CTA
              below instead. */}
          {!ssoRequired && (
          <button
            type="submit"
            disabled={!canSubmit}
            className="mt-1 inline-flex items-center justify-center gap-1.5 rounded-md bg-status-purple hover:brightness-110 text-white text-sm font-medium px-4 py-2.5 transition-all disabled:opacity-50 disabled:cursor-not-allowed shadow-sm shadow-status-purple/30"
          >
            {busy === "form" ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {isLogin ? "Signing in…" : "Creating account…"}
              </>
            ) : (
              <>
                {isLogin ? "Sign In" : "Create account"}
                <ArrowRight className="h-3.5 w-3.5" />
              </>
            )}
          </button>
          )}
        </form>

        {/* Enterprise login — only render providers whose backend is
            actually configured. Stub providers that return 503 just
            confused operators during demos — they read as "broken
            login options" rather than "future capability". The
            tenant's recommended provider always shows (with primary
            styling) even if unconfigured, so the user can see what
            their admin still needs to set up. */}
        {(providers.entra || providers.saml || providers.oidc || providers.github
          || tenant?.identity_provider === "entra"
          || tenant?.identity_provider === "saml"
          || tenant?.identity_provider === "oidc"
          || tenant?.identity_provider === "github") && (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              Enterprise login
            </span>
            {tenant && (
              <span className="text-[10px] text-muted-foreground/70">
                Recommended for{" "}
                <span className="font-medium text-foreground">{tenant.tenant_name}</span>
              </span>
            )}
          </div>
          {(providers.entra || tenant?.identity_provider === "entra") && (
            <ProviderButton
              label="Microsoft Entra ID"
              sub={
                tenant?.identity_provider === "entra"
                  ? "Recommended — matches your tenant"
                  : "Azure AD · OIDC"
              }
              disabled={busy !== null}
              busy={busy === "entra"}
              isPrimary={tenant?.identity_provider === "entra"}
              onClick={onEntra}
              icon={<MicrosoftLogo />}
            />
          )}
          {(providers.saml || tenant?.identity_provider === "saml") && (
            <ProviderButton
              label="SAML SSO"
              sub={
                tenant?.identity_provider === "saml"
                  ? "Recommended — matches your tenant"
                  : "Okta · OneLogin · Ping · Azure AD"
              }
              disabled={busy !== null}
              busy={busy === "saml"}
              isPrimary={tenant?.identity_provider === "saml"}
              onClick={onSaml}
              icon={<ShieldCheck className="h-4 w-4 text-status-purple" />}
            />
          )}
          {(providers.oidc || tenant?.identity_provider === "oidc") && (
            <ProviderButton
              label="Generic OIDC"
              sub={
                tenant?.identity_provider === "oidc"
                  ? "Recommended — matches your tenant"
                  : "Auth0 · Keycloak · Cognito · Custom IdP"
              }
              disabled={busy !== null}
              busy={busy === "oidc"}
              isPrimary={tenant?.identity_provider === "oidc"}
              onClick={onOidc}
              icon={<KeyRound className="h-4 w-4 text-status-info" />}
            />
          )}
          {(providers.github || tenant?.identity_provider === "github") && (
            <ProviderButton
              label="GitHub Enterprise"
              sub={
                tenant?.identity_provider === "github"
                  ? "Recommended — matches your tenant"
                  : "OAuth via your GHE instance"
              }
              disabled={busy !== null}
              busy={busy === "github"}
              isPrimary={tenant?.identity_provider === "github"}
              onClick={onGithub}
              icon={<Github className="h-4 w-4" />}
            />
          )}
        </div>
        )}

        {/* Secondary login — demo / sandbox / non-SSO customers per
            the founder spec. Visually deprioritised below the
            enterprise group so SSO reads as the primary path. */}
        <div className="flex flex-col gap-1.5">
          <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            Secondary login
          </span>
          <ProviderButton
            label="Admin / Demo Login"
            sub="Sandbox tenant · demo@matrix.local · resets nightly"
            disabled={busy !== null}
            busy={busy === "demo"}
            onClick={onDemo}
            icon={<UserCircle2 className="h-4 w-4 text-status-info" />}
            accent="info"
          />
        </div>

        {/* Mode toggle — small secondary link */}
        <p className="text-[11.5px] text-muted-foreground text-center">
          {isLogin ? (
            <>
              New to MATRIX?{" "}
              <button
                type="button"
                onClick={() => { setMode("register"); setError(null); }}
                className="text-status-purple font-medium hover:underline underline-offset-4"
              >
                Create account
              </button>
            </>
          ) : (
            <>
              Already have an account?{" "}
              <button
                type="button"
                onClick={() => { setMode("login"); setError(null); }}
                className="text-status-purple font-medium hover:underline underline-offset-4"
              >
                Sign in
              </button>
            </>
          )}
        </p>

        {/* Footer */}
        <footer className="flex flex-col gap-2 mt-1">
          <div className="flex items-center justify-center gap-3 text-[10.5px] text-muted-foreground">
            <a className="hover:text-foreground transition-colors" href="https://status.matrix.dev">Status</a>
            <Dot />
            <a className="hover:text-foreground transition-colors" href="/legal/privacy">Privacy</a>
            <Dot />
            <a className="hover:text-foreground transition-colors" href="/legal/terms">Terms</a>
            <Dot />
            <a className="hover:text-foreground transition-colors" href="mailto:security@matrix.dev">Security</a>
          </div>
          <p className="text-[10px] text-muted-foreground/70 text-center">
            © {new Date().getFullYear()} MATRIX · Enterprise-grade · SOC 2 · ISO 27001 · GDPR · HIPAA-ready
          </p>
        </footer>
      </motion.div>

      {/* Step 4 — Forgot Password modal. Mounted outside the panel
          motion.div so the backdrop fades over the whole screen. */}
      <ForgotPasswordModal
        open={forgotOpen}
        onClose={() => setForgotOpen(false)}
        tenantName={tenant?.tenant_name ?? null}
        tenantDomain={tenant?.tenant_domain ?? orgDomain.trim() ?? null}
      />
    </main>
  );
}


// ─── Sub-components ─────────────────────────────────────────────────


interface FieldRowProps {
  id: string;
  label: string;
  /** Visible "(optional)" tag next to the label. */
  optional?: boolean;
  /** Help text below the input. */
  help?: string;
  /** Icon rendered absolutely at left:3 inside the field. */
  icon?: React.ReactNode;
  /** Element rendered absolutely at right:2 inside the field
   *  (e.g. password show/hide eye). */
  trailing?: React.ReactNode;
  children: React.ReactNode;
}

function FieldRow({ id, label, optional, help, icon, trailing, children }: FieldRowProps) {
  return (
    <div>
      <label htmlFor={id} className="flex items-center justify-between mb-1 text-[11.5px] font-medium text-foreground">
        <span>{label}</span>
        {optional && <span className="text-[10px] text-muted-foreground/70 font-normal">optional</span>}
      </label>
      <div className="relative">
        {icon && (
          <span className="absolute left-3 top-1/2 -translate-y-1/2 z-10">{icon}</span>
        )}
        {children}
        {trailing}
      </div>
      {help && <p className="mt-1 text-[10.5px] text-muted-foreground/80 leading-snug">{help}</p>}
    </div>
  );
}


interface ProviderButtonProps {
  label: string;
  sub: string;
  icon: React.ReactNode;
  busy?: boolean;
  disabled?: boolean;
  /** Step 3 — when the resolved tenant's identity_provider matches
   *  this button, render it as the recommended path: brand-accent
   *  border, slightly larger CTA target, "RECOMMENDED" chip. */
  isPrimary?: boolean;
  accent?: "purple" | "info" | "neutral";
  onClick: () => void;
}

function ProviderButton({
  label, sub, icon, busy, disabled, isPrimary, accent = "neutral", onClick,
}: ProviderButtonProps) {
  // Primary button = brand purple ring + filled-purple background
  // halo. The accent prop is still honored for the demo-tinted
  // (info) Admin/Demo button so it doesn't pop visually against
  // an SSO-required path.
  const ring = isPrimary
    ? "border-status-purple bg-status-purple/5 shadow-sm shadow-status-purple/20 hover:border-status-purple hover:shadow-md hover:shadow-status-purple/30"
    : accent === "info" ? "border-status-info/25 hover:border-status-info/45" :
      accent === "purple" ? "border-status-purple/30 hover:border-status-purple/55" :
                            "border-border hover:border-foreground/30";
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      className={[
        "group w-full inline-flex items-center gap-3 rounded-lg border bg-card px-3.5 py-2.5 text-left transition-all",
        ring,
        disabled ? "opacity-70 cursor-not-allowed hover:shadow-none" : "hover:shadow-sm cursor-pointer",
      ].join(" ")}
    >
      <span className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-secondary/60 ring-1 ring-border/60 group-hover:bg-secondary/80 transition-colors">
        {busy ? <Loader2 className="h-4 w-4 animate-spin text-status-purple" /> : icon}
      </span>
      <span className="flex flex-col flex-1 leading-tight min-w-0">
        <span className="text-[13px] font-medium text-foreground flex items-center gap-1.5">
          {label}
          {isPrimary && (
            <span className="rounded-sm bg-status-purple/15 px-1 py-0.5 text-[8.5px] font-bold uppercase tracking-wider text-status-purple">
              Recommended
            </span>
          )}
        </span>
        <span className="text-[10.5px] text-muted-foreground truncate">{sub}</span>
      </span>
      <ArrowRight className={
        "h-4 w-4 shrink-0 transition-colors " +
        (isPrimary ? "text-status-purple" : "text-muted-foreground group-hover:text-foreground")
      } />
    </button>
  );
}


function MicrosoftLogo() {
  return (
    <svg viewBox="0 0 23 23" className="h-4 w-4" aria-hidden>
      <rect x="1"  y="1"  width="10" height="10" fill="#F25022" />
      <rect x="12" y="1"  width="10" height="10" fill="#7FBA00" />
      <rect x="1"  y="12" width="10" height="10" fill="#00A4EF" />
      <rect x="12" y="12" width="10" height="10" fill="#FFB900" />
    </svg>
  );
}


// ─── Step 2 — Tenant Resolution chip ────────────────────────────────


/** Premium tenant-detail chip rendered below the org-domain field
 *  once the resolver returns a match. Six rows in spec order:
 *  Tenant · Identity Provider · Products Enabled · Region ·
 *  Compliance Profile · SSO Required. */
function TenantResolutionChip({ t }: { t: TenantResolution }) {
  return (
    <div
      role="status"
      className="rounded-md border border-status-pass/30 bg-status-pass/5 px-3 py-2.5 text-[11.5px]"
    >
      <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-status-pass">
        <Check className="h-3 w-3" />
        Tenant resolved
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-2.5 gap-y-1">
        <Row label="Tenant" value={`${t.tenant_name} · ${t.tenant_domain}`} icon={<Globe2 className="h-3 w-3" />} />
        <Row
          label="Identity Provider"
          value={t.identity_provider_display_name ?? providerLabel(t.identity_provider)}
          icon={<ShieldCheck className="h-3 w-3" />}
        />
        <Row
          label="Products Enabled"
          value={
            t.enabled_products.length
              ? t.enabled_products.map((p) => (p === "build" ? "Build" : "Operate")).join(" + ")
              : "(none)"
          }
        />
        <Row label="Region" value={prettyRegion(t.region)} />
        <Row label="Compliance Profile" value={titleCase(t.compliance_profile)} />
        <Row
          label="SSO Required"
          value={t.sso_required ? "Yes" : "No"}
          emphasis={t.sso_required ? "warn" : "muted"}
        />
      </dl>
    </div>
  );
}


function Row({
  label, value, icon, emphasis,
}: {
  label: string;
  value: string;
  icon?: React.ReactNode;
  emphasis?: "warn" | "muted";
}) {
  return (
    <>
      <dt className="text-muted-foreground inline-flex items-center gap-1">
        {icon}
        <span>{label}</span>
      </dt>
      <dd className={
        emphasis === "warn"  ? "font-medium text-status-warning" :
        emphasis === "muted" ? "text-muted-foreground" :
                                "font-medium text-foreground"
      }>
        {value}
      </dd>
    </>
  );
}


function providerLabel(p: "local" | "entra" | "saml" | "oidc" | "google" | "github"): string {
  switch (p) {
    case "entra":  return "Microsoft Entra ID";
    case "saml":   return "Enterprise SSO (SAML 2.0)";
    case "oidc":   return "Generic OIDC";
    case "google": return "Google Workspace";
    case "github": return "GitHub Enterprise";
    case "local":  return "Local (email + password)";
  }
}


function prettyRegion(r: string): string {
  switch (r) {
    case "europe":   return "Europe";
    case "us-east":  return "US East";
    case "us-west":  return "US West";
    case "apac":     return "Asia-Pacific";
    case "anz":      return "Australia / NZ";
    default:         return titleCase(r);
  }
}


function titleCase(s: string): string {
  return s.split(/[-_\s]+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}


function Dot() {
  return <span className="h-0.5 w-0.5 rounded-full bg-muted-foreground/50" aria-hidden />;
}


function formatRemaining(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}


// ─── Step 4 — Forgot Password modal ─────────────────────────────────


interface ForgotPasswordModalProps {
  open: boolean;
  onClose: () => void;
  tenantName: string | null;
  tenantDomain: string | null;
}


/** Two affordances:
 *
 *   1. "Contact your admin"  (default — for users without a reset code)
 *   2. "I have a reset code" (for users an admin has issued a token to)
 *
 * Self-service email-driven reset is deferred to go-live (tracked in
 * ``_workspace/GO_LIVE_TRACKER.md``). Until then the flow is:
 * admin issues a token via the admin reset endpoint → out-of-band
 * delivery to user → user pastes here. */
function ForgotPasswordModal({ open, onClose, tenantName, tenantDomain }: ForgotPasswordModalProps) {
  const [tab, setTab] = useState<"contact" | "code">("contact");
  const [token, setToken] = useState("");
  const [newPw, setNewPw] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!open) {
      // Reset on close so re-opening is fresh.
      setTab("contact");
      setToken(""); setNewPw(""); setConfirmPw("");
      setErr(null); setDone(false); setSubmitting(false);
    }
  }, [open]);

  if (!open) return null;

  const adminEmail = tenantDomain ? `it-admin@${tenantDomain}` : "your IT administrator";
  const canSubmit =
    !submitting && token.trim().length >= 8 && newPw.length >= 8 && newPw === confirmPw;

  async function onRedeem(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true); setErr(null);
    try {
      await postResetPassword(token.trim(), newPw);
      setDone(true);
    } catch (e2) {
      setErr(e2 instanceof AuthError ? e2.message : "Couldn't redeem reset token.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      role="dialog" aria-modal="true" aria-labelledby="forgot-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-[min(420px,calc(100vw-2rem))] rounded-lg border border-border bg-card shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-border flex items-center justify-between">
          <h2 id="forgot-title" className="text-sm font-semibold inline-flex items-center gap-1.5">
            <KeyRound className="h-3.5 w-3.5 text-status-purple" />
            Reset your password
          </h2>
          <button
            onClick={onClose}
            className="text-muted-foreground hover:text-foreground text-xs"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        <div className="px-4 pt-3">
          <div className="flex gap-1 text-[11px]">
            <button
              onClick={() => setTab("contact")}
              className={
                "px-2.5 py-1 rounded-md border transition-colors " +
                (tab === "contact"
                  ? "border-status-purple/40 bg-status-purple/10 text-foreground"
                  : "border-border text-muted-foreground hover:text-foreground")
              }
            >
              Contact admin
            </button>
            <button
              onClick={() => setTab("code")}
              className={
                "px-2.5 py-1 rounded-md border transition-colors " +
                (tab === "code"
                  ? "border-status-purple/40 bg-status-purple/10 text-foreground"
                  : "border-border text-muted-foreground hover:text-foreground")
              }
            >
              I have a reset code
            </button>
          </div>
        </div>

        {tab === "contact" && (
          <div className="px-4 py-3 space-y-2 text-[12px] text-muted-foreground">
            <p>
              Self-service password reset is not yet available on this
              deployment. Your administrator can issue a one-time reset
              code from the Admin portal.
            </p>
            <div className="rounded-md border border-border bg-muted/30 px-3 py-2">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground/80">
                Contact
              </div>
              <div className="font-medium text-foreground mt-0.5">
                {tenantName ? `${tenantName} — ${adminEmail}` : adminEmail}
              </div>
            </div>
            <p className="text-[11px] text-muted-foreground/80">
              Once they share a code with you, switch to <em>I have a reset code</em>.
            </p>
          </div>
        )}

        {tab === "code" && !done && (
          <form onSubmit={onRedeem} className="px-4 py-3 space-y-2.5 text-[12px]">
            <label className="block">
              <div className="mb-1 text-[10px] uppercase tracking-wider text-muted-foreground">
                Reset code (from your admin)
              </div>
              <Input
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="e.g. A4F9C2…"
                autoFocus
              />
            </label>
            <label className="block">
              <div className="mb-1 text-[10px] uppercase tracking-wider text-muted-foreground">
                New password (min 8 chars)
              </div>
              <Input
                type="password"
                value={newPw}
                onChange={(e) => setNewPw(e.target.value)}
              />
            </label>
            <label className="block">
              <div className="mb-1 text-[10px] uppercase tracking-wider text-muted-foreground">
                Confirm new password
              </div>
              <Input
                type="password"
                value={confirmPw}
                onChange={(e) => setConfirmPw(e.target.value)}
              />
              {newPw && confirmPw && newPw !== confirmPw && (
                <div className="text-status-fail text-[11px] mt-1">Passwords don&apos;t match.</div>
              )}
            </label>
            {err && (
              <div role="alert" className="rounded-md border border-status-fail/30 bg-status-fail/10 px-2.5 py-1.5 text-status-fail text-[11.5px]">
                {err}
              </div>
            )}
            <button
              type="submit"
              disabled={!canSubmit}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-md bg-status-purple hover:brightness-110 text-white text-[12.5px] font-medium px-3 py-2 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Resetting…
                </>
              ) : (
                <>
                  Reset password
                  <ArrowRight className="h-3 w-3" />
                </>
              )}
            </button>
          </form>
        )}

        {tab === "code" && done && (
          <div className="px-4 py-3 text-[12px] space-y-2">
            <div className="inline-flex items-center gap-1.5 text-status-pass font-medium">
              <Check className="h-3.5 w-3.5" /> Password updated.
            </div>
            <p className="text-muted-foreground">
              All active sessions on this account were revoked. Sign in
              again with your new password.
            </p>
            <button
              onClick={onClose}
              className="mt-1 w-full rounded-md border border-border px-3 py-1.5 text-[12px] hover:bg-muted/40"
            >
              Back to sign in
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
