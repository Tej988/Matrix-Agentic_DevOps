// Register-entity modal — paste a JSON CatalogEntity, validate it, upsert
// into the registered layer. YAML support is deferred to phase 3 (needs a
// dep) — JSON is the lower-friction primitive for the in-browser-only build.
//
// Validation rules:
//   • id derived from kind+name if missing (so users don't have to know
//     the canonical-ref format)
//   • kind must be one of the declared union values
//   • annotations + tags + relations default to empty
//   • updatedAt stamped on accept
import { useState } from "react";
import { Save, X, AlertCircle, Sparkles } from "lucide-react";
import { Button } from "../../components/ui/button";
import { useToast } from "../../components/ui/toast";
import { MonacoEditor } from "../../components/ui/monaco-editor";
import { upsertEntity } from "./catalog-store";
import type { CatalogEntity, EntityKind } from "./catalog-types";
import { refOf } from "./catalog-types";
import { AnimatedModal } from "../../components/ui/animated-modal";

const VALID_KINDS: EntityKind[] = ["Component", "System", "API", "Resource", "Group"];

const SAMPLE_JSON = `{
  "kind": "Component",
  "name": "checkout-api",
  "description": "Cart checkout HTTP API",
  "owner": "team-payments",
  "componentType": "service",
  "lifecycle": "production",
  "tags": ["payments", "pci"],
  "annotations": {
    "backstage.io/source-location": "url:https://github.com/example/checkout-api"
  },
  "relations": [
    { "type": "providesApi", "ref": "api:checkout-v1" }
  ]
}`;

/** Best-effort JSON → CatalogEntity. Returns either the entity or an
 *  error string; never throws so the UI can surface the message inline. */
function parseEntity(text: string): CatalogEntity | string {
  let parsed: unknown;
  try { parsed = JSON.parse(text); }
  catch (e) { return `Invalid JSON — ${e instanceof Error ? e.message : "unknown error"}.`; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "Expected a JSON object.";
  const obj = parsed as Record<string, unknown>;
  const kind = obj.kind;
  if (typeof kind !== "string" || !VALID_KINDS.includes(kind as EntityKind)) {
    return `kind must be one of: ${VALID_KINDS.join(", ")}.`;
  }
  const name = obj.name;
  if (typeof name !== "string" || !name.trim()) return "name is required.";
  const id = typeof obj.id === "string" && obj.id.trim() ? obj.id : refOf(kind as EntityKind, name);
  return {
    id,
    kind: kind as EntityKind,
    name,
    description: typeof obj.description === "string" ? obj.description : undefined,
    owner: typeof obj.owner === "string" ? obj.owner : undefined,
    domain: typeof obj.domain === "string" ? obj.domain : undefined,
    componentType: ["service", "website", "library"].includes(obj.componentType as string)
      ? (obj.componentType as CatalogEntity["componentType"]) : undefined,
    lifecycle: ["experimental", "production", "deprecated"].includes(obj.lifecycle as string)
      ? (obj.lifecycle as CatalogEntity["lifecycle"]) : undefined,
    annotations: (obj.annotations && typeof obj.annotations === "object" && !Array.isArray(obj.annotations))
      ? (obj.annotations as Record<string, string>) : {},
    tags: Array.isArray(obj.tags) ? obj.tags.filter((t): t is string => typeof t === "string") : [],
    relations: Array.isArray(obj.relations)
      ? obj.relations.filter((r): r is CatalogEntity["relations"][number] =>
          !!r && typeof r === "object" && typeof (r as Record<string, unknown>).type === "string" && typeof (r as Record<string, unknown>).ref === "string")
      : [],
    source: "registered",
    updatedAt: new Date().toISOString(),
  };
}

export function RegisterEntityModal({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const [text, setText] = useState(SAMPLE_JSON);
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    const parsed = parseEntity(text);
    if (typeof parsed === "string") { setError(parsed); return; }
    upsertEntity(parsed);
    toast.push({ kind: "success", title: "Entity registered", body: `${parsed.kind} · ${parsed.name} added to the catalog.` });
    onClose();
  };

  return (
    <AnimatedModal open onClose={onClose}>
      <div className="bg-card border border-border rounded-lg shadow-xl max-w-2xl mx-auto flex flex-col">
        <header className="px-4 py-3 border-b border-border flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-status-purple" />
          <div className="flex-1">
            <div className="font-semibold text-sm">Register entity</div>
            <div className="text-[11px] text-muted-foreground">Paste a JSON entity definition. Backstage YAML support coming in phase 3.</div>
          </div>
          <button onClick={onClose} className="p-1 rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"><X className="h-3.5 w-3.5" /></button>
        </header>
        <div className="p-4 flex flex-col gap-2 min-h-0">
          <MonacoEditor
            value={text}
            language="json"
            onChange={(v) => { setText(v); setError(null); }}
            height={340}
          />
          {error && (
            <div className="text-xs text-status-fail inline-flex items-start gap-1.5 rounded-md border border-status-fail/40 bg-status-fail/5 px-2.5 py-1.5">
              <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" /> {error}
            </div>
          )}
        </div>
        <footer className="px-4 py-3 border-t border-border flex items-center justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={submit}><Save className="h-3.5 w-3.5" /> Register</Button>
        </footer>
      </div>
    </AnimatedModal>
  );
}
