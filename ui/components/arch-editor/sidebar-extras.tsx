// Two small additions to the left ResourceDrawer:
//   • TemplatesTab     — read-only list of architecture library blueprints.
//   • BottomAccordions — minimal Design accordion (text note + image upload).
//
// What was removed by the cull pass:
//   • VloStrip (niche IaC-debugging counter)
//   • Modules accordion (mock-only catalog)
//   • Shape / Icon / Logo pickers (overkill chrome — a design tool isn't a
//     generic vector editor)
//   • Containers accordion duplicates (containers now drag from the
//     palette's "Containers" section at the top of the resource list)
import { useState } from "react";
import { ChevronDown, ChevronRight, Boxes, Type, BookMarked, FilePlus } from "lucide-react";
import { useLibrary, type LibraryItem } from "../../features/architecture-studio/library";
import type { CanvasAnnotation } from "../../lib/projects";

/* ────────────────────────── Templates tab ────────────────────────── */

export function TemplatesTab({ lockCloud, onUseLibraryItem }: {
  lockCloud?: string;
  onUseLibraryItem?: (item: LibraryItem) => void;
}) {
  const all = useLibrary();
  const items = lockCloud ? all.filter((it) => it.cloud === lockCloud) : all;
  if (items.length === 0) {
    return (
      <div className="px-3 py-6 text-center text-xs text-muted-foreground">
        <BookMarked className="h-5 w-5 mx-auto mb-2 text-muted-foreground/70" />
        No templates yet. Save an architecture to your library to see it here.
      </div>
    );
  }
  return (
    <div className="px-2 py-2 space-y-1.5">
      {items.map((it) => (
        <button
          key={it.id}
          onClick={() => onUseLibraryItem?.(it)}
          className="w-full text-left rounded-md border border-border bg-background p-2 hover:border-status-purple/40 transition-colors"
        >
          <div className="flex items-center gap-2">
            <BookMarked className="h-3.5 w-3.5 text-status-purple shrink-0" />
            <span className="text-xs font-medium truncate flex-1">{it.name}</span>
            <span className="text-[9px] uppercase tracking-wider text-muted-foreground">{it.cloud}</span>
          </div>
          <div className="text-[10px] text-muted-foreground mt-0.5 line-clamp-2">{it.description}</div>
        </button>
      ))}
    </div>
  );
}

/* ────────────────────────── Bottom accordions ────────────────────── */
//
// Cull pass — now a single "Design" section with two tiles: Text note +
// Image upload. The Modules / Containers / VLO / Shape / Icon / Logo
// accordions were either mock or duplicated container-palette
// affordances; cut from this surface. ``onAddVNet`` / ``onAddSubnet``
// / ``onOpenLibrary`` props kept as optional no-ops so older call
// sites compile without change.


type SectionKey = "design";
const LKEY = "mado.studio.drawer.sections.v1";


function readCollapsed(): Record<SectionKey, boolean> {
  try {
    const raw = localStorage.getItem(LKEY);
    if (!raw) return { design: false };
    const parsed = JSON.parse(raw) as Partial<Record<SectionKey, boolean>>;
    return { design: !!parsed.design };
  } catch {
    return { design: false };
  }
}
function writeCollapsed(v: Record<SectionKey, boolean>): void {
  try { localStorage.setItem(LKEY, JSON.stringify(v)); } catch { /* ignore */ }
}


export function BottomAccordions({
  onAddNote, onAddAnnotation,
  // The next three props are kept ONLY so existing call sites
  // (passing them from ResourceDrawer wiring) compile unchanged.
  // The cull pass deleted the buttons that consumed them.
  onOpenLibrary: _unusedLibrary,
  onAddVNet: _unusedAddVNet,
  onAddSubnet: _unusedAddSubnet,
}: {
  onOpenLibrary?: () => void;
  onAddNote?: () => void;
  onAddVNet?: () => void;
  onAddSubnet?: () => void;
  onAddAnnotation?: (patch: Partial<CanvasAnnotation> & { type: CanvasAnnotation["type"] }) => void;
}) {
  const [collapsed, setCollapsed] = useState<Record<SectionKey, boolean>>(readCollapsed);
  const toggle = (k: SectionKey) => {
    setCollapsed((c) => {
      const next = { ...c, [k]: !c[k] };
      writeCollapsed(next);
      return next;
    });
  };

  // Hidden file input for Image uploads — triggered by the Image tile.
  // Inline (no separate component) since the cull dropped the
  // ``CustomUpload`` + ``useCustomUploadTrigger`` helpers.
  const onImageClick = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.onchange = () => {
      const f = input.files?.[0];
      if (!f) return;
      if (f.size > 500 * 1024) {
        alert("File too large (>500 KB cap). Resize first.");
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") {
          onAddAnnotation?.({ type: "image", src: reader.result });
        }
      };
      reader.readAsDataURL(f);
    };
    input.click();
  };

  // Silence the unused-binding warnings for the back-compat props.
  void _unusedLibrary;
  void _unusedAddVNet;
  void _unusedAddSubnet;

  return (
    <div className="border-t border-border">
      <Section icon={Boxes} label="Design" open={!collapsed.design} onToggle={() => toggle("design")}>
        <div className="grid grid-cols-2 gap-1">
          <DesignTile label="Text note" icon={Type}     onClick={() => onAddNote?.()} />
          <DesignTile label="Image"     icon={FilePlus} onClick={onImageClick} />
        </div>
        <Hint>Text notes + image uploads — draggable + resizable on the canvas.</Hint>
      </Section>
    </div>
  );
}


function DesignTile({ label, icon: Icon, onClick }: {
  label: string; icon: React.ComponentType<{ className?: string }>; onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      className="rounded-md border border-border bg-background hover:border-status-purple/40 hover:bg-status-purple/5 p-2 flex flex-col items-center gap-1 transition-colors"
    >
      <Icon className="h-3.5 w-3.5 text-status-purple" />
      <span className="text-[9px] uppercase tracking-wider text-muted-foreground">{label}</span>
    </button>
  );
}


function Section({ icon: Icon, label, open, onToggle, children }: {
  icon: React.ComponentType<{ className?: string }>; label: string; open: boolean; onToggle: () => void; children: React.ReactNode;
}) {
  return (
    <div className="border-b border-border">
      <button onClick={onToggle} className="w-full flex items-center gap-2 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground hover:bg-secondary">
        {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        <Icon className="h-3 w-3" /> {label}
      </button>
      {open && <div className="px-2 py-1.5">{children}</div>}
    </div>
  );
}
function Hint({ children }: { children: React.ReactNode }) {
  return <div className="text-[10px] text-muted-foreground/80 mt-1">{children}</div>;
}
