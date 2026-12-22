import { useRef, useState } from "react";
import { Library, Search, Upload, X, ArrowRight, Trash2, Plus, Layers } from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { useToast } from "../../components/ui/toast";
import { CLOUD_META } from "../../lib/projects";
import { useLibrary, addToLibrary, removeFromLibrary, type LibraryItem } from "./library";
import { parseArchExport } from "./io";

function resourceCount(it: LibraryItem): number {
  return it.arch.vnets.reduce((n, v) => n + v.subnets.reduce((m, s) => m + s.services.length, 0), 0);
}

/** Pick-and-choose architecture catalog. Built-in reference templates + user
 *  uploads (.matrix.json). Selecting one loads it onto the canvas. */
export function ArchitectureLibrary({ open, onClose, onUse, onSaveCurrent, canSave }: {
  open: boolean;
  onClose: () => void;
  onUse: (item: LibraryItem) => void;
  onSaveCurrent: (name: string) => void;
  canSave: boolean;
}) {
  const items = useLibrary();
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [saveName, setSaveName] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const onUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const bundle = parseArchExport(await file.text());
      addToLibrary({
        name: file.name.replace(/\.(matrix\.)?json$/i, "") || "Uploaded architecture",
        description: `Uploaded · ${bundle.project?.cloud ?? "azure"}`,
        cloud: bundle.project?.cloud ?? "azure",
        arch: bundle.arch, layout: bundle.layout,
      });
      toast.push({ kind: "success", title: "Added to library", body: `“${file.name}” is now pick-and-choose.` });
    } catch (err) {
      toast.push({ kind: "error", title: "Couldn't import", body: err instanceof Error ? err.message : "Invalid file." });
    }
  };

  if (!open) return null;
  const q = query.trim().toLowerCase();
  const filtered = items.filter((i) => !q || i.name.toLowerCase().includes(q) || i.description.toLowerCase().includes(q) || i.cloud.includes(q));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40" onClick={onClose}>
      <div className="w-full max-w-5xl max-h-[85vh] flex flex-col rounded-xl border border-border bg-card shadow-2xl" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="flex items-center gap-3 px-5 h-14 border-b border-border shrink-0">
          <Library className="h-4 w-4 text-status-purple" />
          <span className="font-semibold">Architecture Library</span>
          <span className="text-xs text-muted-foreground">{items.length} architectures</span>
          <div className="relative ml-2 flex-1 max-w-xs">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search architectures…" className="pl-8 h-9 text-sm" />
          </div>
          <input ref={fileRef} type="file" accept="application/json,.json" className="hidden" onChange={onUpload} />
          <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}><Upload className="h-3.5 w-3.5" /> Upload</Button>
          <button onClick={onClose} className="p-1.5 rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"><X className="h-4 w-4" /></button>
        </div>

        {/* Save current */}
        {canSave && (
          <div className="flex items-center gap-2 px-5 py-2.5 border-b border-border bg-secondary/20">
            <span className="text-xs text-muted-foreground inline-flex items-center gap-1.5"><Plus className="h-3.5 w-3.5" /> Save current canvas:</span>
            <Input value={saveName} onChange={(e) => setSaveName(e.target.value)} placeholder="template name" className="h-8 text-sm max-w-xs" />
            <Button size="sm" disabled={!saveName.trim()} onClick={() => { onSaveCurrent(saveName.trim()); setSaveName(""); toast.push({ kind: "success", title: "Saved to library" }); }}>Save</Button>
          </div>
        )}

        {/* Grid */}
        <div className="flex-1 overflow-y-auto p-5">
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {filtered.map((it) => (
              <Card key={it.id} className="hover:border-status-purple/40 transition-colors group">
                <CardContent className="p-4 flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-sm truncate">{it.name}</span>
                    <span className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded shrink-0" style={{ background: `${CLOUD_META[it.cloud].color}1a`, color: CLOUD_META[it.cloud].color }}>{CLOUD_META[it.cloud].label}</span>
                  </div>
                  <div className="text-xs text-muted-foreground leading-snug min-h-[2rem]">{it.description}</div>
                  <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                    <span className="inline-flex items-center gap-1"><Layers className="h-3 w-3" /> {it.arch.vnets.length} net · {resourceCount(it)} resources</span>
                    {it.builtin ? <span className="text-[10px] text-muted-foreground/70">built-in</span> : (
                      <button onClick={() => removeFromLibrary(it.id)} className="text-muted-foreground hover:text-status-fail opacity-0 group-hover:opacity-100" title="Remove"><Trash2 className="h-3 w-3" /></button>
                    )}
                  </div>
                  <Button size="sm" className="mt-1" onClick={() => { onUse(it); onClose(); }}>Use this architecture <ArrowRight className="h-3.5 w-3.5" /></Button>
                </CardContent>
              </Card>
            ))}
          </div>
          {filtered.length === 0 && <div className="text-sm text-muted-foreground text-center py-12">No architectures match “{query}”.</div>}
        </div>
      </div>
    </div>
  );
}
