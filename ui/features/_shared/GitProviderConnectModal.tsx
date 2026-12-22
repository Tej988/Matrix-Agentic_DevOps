// Generic Git provider connect modal — handles GitHub OR Azure DevOps
// via a `provider` prop. Mirrors the CloudConnectionModal pattern:
// open as a gate before "Push to Repo" fires, on success invoke
// `onConnected` so the caller can re-fire the push that failed for
// "not configured".
//
// Why two providers in one modal: GitHub needs token+owner+repo;
// ADO needs org_url+project+repo+PAT. The shape is similar enough
// that a unified component is less duplication than two parallel
// files; the field labels + the configure POST body adapt off the
// `provider` prop.
import { useEffect, useState } from "react";
import { GitBranch, Loader2, Lock, X, CheckCircle2 } from "lucide-react";

import { AnimatedModal } from "../../components/ui/animated-modal";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { useToast } from "../../components/ui/toast";
import { configureProvider, getProviders, type ProviderStatus } from "../../lib/api/gitops";

type SupportedProvider = "github" | "azure_devops";

export interface GitProviderConnectModalProps {
  open: boolean;
  onClose: () => void;
  provider: SupportedProvider;
  /** Fires after the configure POST returns ok so the caller can
   *  resume whatever push the user was trying to do. */
  onConnected: () => void;
}

const COPY: Record<SupportedProvider, { label: string; subtitle: string; eyebrow: string; placeholder: string; tokenLabel: string; tokenHint: string; tokenPlaceholder: string }> = {
  github: {
    label: "GitHub",
    eyebrow: "GitOps · GitHub",
    subtitle: "Paste a Personal Access Token + owner + repo so Push-to-Repo can open PRs.",
    placeholder: "ghp_…",
    tokenLabel: "Personal access token",
    tokenHint: "Needs the `repo` scope. Tokens never leave the server.",
    tokenPlaceholder: "ghp_…",
  },
  azure_devops: {
    label: "Azure DevOps",
    eyebrow: "GitOps · Azure DevOps",
    subtitle: "Paste a PAT + organization URL + project + repo so Push-to-Repo can open PRs.",
    placeholder: "https://dev.azure.com/<org>",
    tokenLabel: "Personal access token (PAT)",
    tokenHint: "Needs `Code (read & write)` + `Pull Request (read & write)` scopes.",
    tokenPlaceholder: "Paste your ADO PAT",
  },
};

export function GitProviderConnectModal({ open, onClose, provider, onConnected }: GitProviderConnectModalProps) {
  const toast = useToast();
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  // Shared fields
  const [token, setToken] = useState("");
  // GitHub fields
  const [owner, setOwner] = useState("");
  const [repo, setRepo] = useState("");
  // ADO fields
  const [orgUrl, setOrgUrl] = useState("");
  const [project, setProject] = useState("");
  const [adoRepo, setAdoRepo] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    // Reset secrets on open; pre-fill non-secret fields from the
    // current backend config so the common "rotate token only" path
    // is one paste + Save.
    setToken("");
    getProviders()
      .then((p) => {
        setProviders(p);
        const row = p.find((x) => x.provider === provider);
        if (!row?.target) return;
        if (provider === "github" && row.target.includes("/")) {
          const [o, r] = row.target.split("/");
          setOwner(o); setRepo(r);
        } else if (provider === "azure_devops" && row.target.includes("/")) {
          const [proj, r] = row.target.split("/");
          setProject(proj); setAdoRepo(r);
        }
      })
      .catch(() => { /* non-fatal */ });
  }, [open, provider]);

  const meta = COPY[provider];
  const current = providers.find((p) => p.provider === provider);

  const onSubmit = async () => {
    if (provider === "github") {
      if (!token.trim() || !owner.trim() || !repo.trim()) {
        toast.push({
          kind: "error", title: "Missing field",
          body: "Personal access token, owner, and repo are all required.",
        });
        return;
      }
    } else {
      if (!token.trim() || !orgUrl.trim() || !project.trim() || !adoRepo.trim()) {
        toast.push({
          kind: "error", title: "Missing field",
          body: "PAT, org URL, project, and repo are all required.",
        });
        return;
      }
    }
    setSubmitting(true);
    try {
      const body = provider === "github"
        ? { provider: "github" as const, token: token.trim(), owner: owner.trim(), repo: repo.trim() }
        : { provider: "azure_devops" as const, pat: token.trim(), org_url: orgUrl.trim(), project: project.trim(), repo: adoRepo.trim() };
      const updated = await configureProvider(body);
      const row = updated.find((p) => p.provider === provider);
      if (row?.configured) {
        toast.push({
          kind: "success", title: `${meta.label} connected`,
          body: `Token saved (in-memory). Pushes will target ${row.target}.`,
        });
        onConnected();
        onClose();
      } else {
        toast.push({
          kind: "error", title: "Couldn't connect",
          body: `Backend reported ${meta.label} isn't configured after save. Re-check the credentials.`,
        });
      }
    } catch (e) {
      toast.push({
        kind: "error", title: "Configure failed",
        body: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AnimatedModal open={open} onClose={onClose}>
      <div className="w-full max-w-lg bg-card border border-border rounded-lg shadow-2xl flex flex-col">
        <div className="px-5 py-4 border-b border-border flex items-start gap-3">
          <span className="h-9 w-9 rounded-md flex items-center justify-center shrink-0 bg-status-info/10 text-status-info">
            <GitBranch className="h-4 w-4" />
          </span>
          <div className="flex-1 min-w-0">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{meta.eyebrow}</div>
            <h2 className="text-base font-semibold">Connect to {meta.label}</h2>
            <p className="text-xs text-muted-foreground mt-0.5">{meta.subtitle} Token stays in backend memory only (lost on restart).</p>
          </div>
          <button onClick={onClose} className="p-1 rounded hover:bg-secondary text-muted-foreground shrink-0" title="Close (Esc)">
            <X className="h-4 w-4" />
          </button>
        </div>

        {current?.configured && (
          <div className="px-5 py-3 border-b border-border bg-status-pass/5 flex items-center gap-2 text-xs">
            <CheckCircle2 className="h-3.5 w-3.5 text-status-pass" />
            <span className="text-foreground/80">Currently connected to</span>
            <span className="font-mono">{current.target}</span>
            <span className="text-muted-foreground">— update fields below to rotate.</span>
          </div>
        )}

        <div className="p-5 space-y-4">
          <Field label={meta.tokenLabel} hint={meta.tokenHint}>
            <div className="relative">
              <Lock className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
              <Input
                type="password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder={meta.tokenPlaceholder}
                autoComplete="off"
                className="pl-8 font-mono"
              />
            </div>
          </Field>

          {provider === "github" ? (
            <div className="grid grid-cols-2 gap-3">
              <Field label="Owner / org" hint="Repo owner, e.g. `acme` or `octocat`.">
                <Input value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="acme" />
              </Field>
              <Field label="Repo" hint="Repo name only (no owner prefix).">
                <Input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="cloud-infrastructure" />
              </Field>
            </div>
          ) : (
            <>
              <Field label="Organization URL" hint="Full URL to your ADO org, e.g. https://dev.azure.com/acme.">
                <Input value={orgUrl} onChange={(e) => setOrgUrl(e.target.value)} placeholder="https://dev.azure.com/acme" />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Project" hint="ADO project name.">
                  <Input value={project} onChange={(e) => setProject(e.target.value)} placeholder="Platform" />
                </Field>
                <Field label="Repo" hint="Git repo name inside the project.">
                  <Input value={adoRepo} onChange={(e) => setAdoRepo(e.target.value)} placeholder="cloud-infrastructure" />
                </Field>
              </div>
            </>
          )}

          <div className="text-[11px] text-muted-foreground leading-relaxed">
            Tip: create a fine-grained PAT in your {meta.label} settings limited to a single repo. The credential is held in
            backend memory only — restart the server and you'll be asked again. For prod, set the env vars in
            <span className="font-mono"> backend/.env</span>.
          </div>
        </div>

        <div className="border-t border-border p-4 flex items-center justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={submitting}>Cancel</Button>
          <Button size="sm" onClick={onSubmit} disabled={submitting} className="gap-1.5">
            {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <GitBranch className="h-3.5 w-3.5" />}
            {submitting ? "Saving…" : "Save & continue"}
          </Button>
        </div>
      </div>
    </AnimatedModal>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-foreground/80">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-muted-foreground">{hint}</span>}
    </label>
  );
}
