// PushProviderPicker — modal that opens before a "push to git"
// action. Lets the user pick GitHub vs Azure DevOps, shows each
// provider's current configured/not-configured status, and routes
// to either the connect modal or the push action.
//
// Used by Infra Studio's "Push to Git" card. Previously lived
// inside ArchitectureStudio.tsx; extracted when push moved out of
// the canvas.
import { useEffect, useState } from "react";
import { Boxes } from "lucide-react";

import { AnimatedModal } from "../../components/ui/animated-modal";
import { getProviders, type ProviderStatus } from "../../lib/api/gitops";

export type PushGitProvider = "github" | "azure_devops";

export interface PushProviderPickerProps {
  open: boolean;
  onClose: () => void;
  /** Fires when the user clicks Push next to a configured provider. */
  onPick: (provider: PushGitProvider) => void;
  /** Fires when the user clicks Configure on a provider tile. */
  onConfigure: (provider: PushGitProvider) => void;
}

export function PushProviderPicker({ open, onClose, onPick, onConfigure }: PushProviderPickerProps) {
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  useEffect(() => {
    if (!open) return;
    getProviders().then(setProviders).catch(() => { /* offline / 503 — leave empty */ });
  }, [open]);
  if (!open) return null;
  const gh = providers.find((p) => p.provider === "github");
  const ado = providers.find((p) => p.provider === "azure_devops");
  return (
    <AnimatedModal open={open} onClose={onClose}>
      <div className="w-full max-w-lg bg-card border border-border rounded-lg shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-border">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">GitOps · Push to Repo</div>
          <h2 className="text-base font-semibold">Pick a Git provider</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            The backend stages a "push to git" approval for the chosen provider. The PR opens after you approve.
          </p>
        </div>
        <div className="p-4 space-y-2">
          <ProviderTile
            label="GitHub"
            target={gh?.target}
            configured={!!gh?.configured}
            onPick={() => onPick("github")}
            onConfigure={() => onConfigure("github")}
          />
          <ProviderTile
            label="Azure DevOps"
            target={ado?.target}
            configured={!!ado?.configured}
            onPick={() => onPick("azure_devops")}
            onConfigure={() => onConfigure("azure_devops")}
          />
        </div>
      </div>
    </AnimatedModal>
  );
}

function ProviderTile({ label, target, configured, onPick, onConfigure }: {
  label: string;
  target?: string;
  configured: boolean;
  onPick: () => void;
  onConfigure: () => void;
}) {
  return (
    <div className="rounded-md border border-border p-3 flex items-center gap-3">
      <Boxes className="h-5 w-5 text-muted-foreground shrink-0" />
      <div className="flex-1 min-w-0">
        <div className="text-sm font-medium">{label}</div>
        <div className="text-[11px] text-muted-foreground truncate">
          {configured && target ? (
            <span className="font-mono">{target}</span>
          ) : (
            <span className="text-status-warning">Not configured — Configure first.</span>
          )}
        </div>
      </div>
      {configured ? (
        <>
          <button
            type="button"
            onClick={onConfigure}
            className="text-[11px] px-2 py-1 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
            title="Rotate the stored credentials"
          >
            Configure
          </button>
          <button
            type="button"
            onClick={onPick}
            className="text-xs px-3 py-1.5 rounded-md font-medium bg-status-purple text-primary-foreground hover:brightness-110 transition-all"
            title={`Stage a PR_DEPLOY approval for ${label}`}
          >
            Push →
          </button>
        </>
      ) : (
        <button
          type="button"
          onClick={onConfigure}
          className="text-xs px-3 py-1.5 rounded-md font-medium border border-border bg-card hover:bg-accent transition-colors"
        >
          Configure…
        </button>
      )}
    </div>
  );
}
