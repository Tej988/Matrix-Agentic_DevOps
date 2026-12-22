// Free-form canvas decoration: sticky notes, logos/images, geometric shapes,
// and lucide icons. Movable (React Flow drag) + resizable (NodeResizer) +
// editable. D4 — extended with `shape` kinds (rect, rounded, ellipse, diamond,
// triangle, hexagon, parallelogram, cylinder, cloud, sticky, arrow, line) and
// `icon` (lucide-react names) for the Brainboard-style Design palette.
import { memo, useState } from "react";
import { NodeResizer, type NodeProps } from "@xyflow/react";
import {
  Trash2, Database, HardDrive, Server, Cloud, CloudUpload, Archive, Box,
  Cpu, Container, Activity, Zap, Network, Globe, Wifi, Router, Link as LinkIcon,
  Lock, Shield, ShieldCheck, Key, Fingerprint, Eye, Bell, AlertCircle, TrendingUp,
  Gauge, User, Users, Settings, Code, Terminal, FileText, FolderGit2, GitBranch,
  Sparkles, Brain, Search, Bot, Mail, Megaphone, Heart, Star,
} from "lucide-react";
import type { CanvasAnnotation } from "../../../lib/projects";

export type AnnotationData = {
  anno: CanvasAnnotation;
  onEdit: (id: string, patch: Partial<CanvasAnnotation>) => void;
  onDelete: (id: string) => void;
};

/** Curated subset of lucide-react icons exposed to the Icons picker. To extend,
 *  just add the import above + an entry below. Keeps the bundle predictable. */
export const ICON_REGISTRY: Record<string, React.ComponentType<{ className?: string }>> = {
  Database, HardDrive, Server, Cloud, CloudUpload, Archive, Box,
  Cpu, Container, Activity, Zap,
  Network, Globe, Wifi, Router, Link: LinkIcon,
  Lock, Shield, ShieldCheck, Key, Fingerprint,
  Eye, Bell, AlertCircle, TrendingUp, Gauge,
  User, Users, Settings, Code, Terminal, FileText, FolderGit2, GitBranch,
  Sparkles, Brain, Search, Bot, Mail, Megaphone, Heart, Star,
};

export const AnnotationNode = memo(function AnnotationNode({ id, data, selected }: NodeProps) {
  const { anno, onEdit, onDelete } = data as unknown as AnnotationData;
  const [editing, setEditing] = useState(false);

  return (
    <div className="relative h-full w-full group">
      <NodeResizer
        isVisible={!!selected}
        minWidth={48}
        minHeight={32}
        onResizeEnd={(_, p) => onEdit(id, { width: Math.round(p.width), height: Math.round(p.height) })}
        lineClassName="!border-status-purple"
        handleClassName="!bg-status-purple !border-2 !border-white"
      />
      <button
        onClick={(e) => { e.stopPropagation(); onDelete(id); }}
        className={`nodrag absolute -top-2 -right-2 z-10 h-5 w-5 rounded-full bg-card border border-border text-muted-foreground hover:text-status-fail flex items-center justify-center transition-opacity ${selected ? "" : "opacity-0 group-hover:opacity-100"}`}
        title="Delete"
      >
        <Trash2 className="h-3 w-3" />
      </button>

      {anno.type === "image" && (
        anno.src
          ? <img src={anno.src} alt="logo" className="h-full w-full object-contain pointer-events-none select-none" />
          : <div className="h-full w-full flex items-center justify-center text-[11px] text-muted-foreground border border-dashed border-border rounded">no image</div>
      )}

      {anno.type === "icon" && <IconView anno={anno} />}

      {anno.type === "shape" && <ShapeView anno={anno} />}

      {anno.type === "text" && (
        editing ? (
          <textarea
            autoFocus
            defaultValue={anno.text}
            onBlur={(e) => { onEdit(id, { text: e.target.value }); setEditing(false); }}
            className="nodrag h-full w-full resize-none rounded-md border border-status-purple/50 bg-card p-2 text-xs outline-none"
            placeholder="Type a note…"
          />
        ) : (
          <div
            onDoubleClick={() => setEditing(true)}
            className="h-full w-full rounded-md border border-border bg-status-warning/10 p-2 text-xs whitespace-pre-wrap overflow-hidden cursor-text"
            title="Double-click to edit"
          >
            {anno.text || "Double-click to edit…"}
          </div>
        )
      )}
    </div>
  );
});

// ─── Icon renderer ─────────────────────────────────────────────────────────
function IconView({ anno }: { anno: CanvasAnnotation }) {
  const Icon = (anno.icon && ICON_REGISTRY[anno.icon]) || Box;
  const color = anno.color ?? "#8b5cf6";
  return (
    <div className="h-full w-full flex flex-col items-center justify-center gap-1 p-2 rounded-md bg-card border border-border">
      <Icon className="h-2/3 w-2/3" />
      {anno.text && <div className="text-[10px] font-medium text-center truncate w-full" style={{ color }}>{anno.text}</div>}
    </div>
  );
}

// ─── Shape renderer (SVG) ──────────────────────────────────────────────────
function ShapeView({ anno }: { anno: CanvasAnnotation }) {
  const color = anno.color ?? "#8b5cf6";
  const fill = `${color}1f`;
  const stroke = `${color}99`;
  const kind = anno.shape ?? "rect";

  if (kind === "sticky") {
    return (
      <div className="h-full w-full rounded-sm p-2 text-xs whitespace-pre-wrap overflow-hidden shadow-md"
        style={{ background: `${color}33`, color }}
      >
        {anno.text || "Sticky note"}
      </div>
    );
  }

  if (kind === "rect" || kind === "rounded") {
    return (
      <div
        className={`h-full w-full border ${kind === "rounded" ? "rounded-2xl" : "rounded-md"}`}
        style={{ background: fill, borderColor: stroke }}
      >
        {anno.text && <div className="p-2 text-xs font-semibold" style={{ color }}>{anno.text}</div>}
      </div>
    );
  }

  return (
    <div className="relative h-full w-full">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full">
        {kind === "ellipse" && <ellipse cx="50" cy="50" rx="48" ry="48" fill={fill} stroke={stroke} strokeWidth="1.5" />}
        {kind === "diamond" && <polygon points="50,2 98,50 50,98 2,50" fill={fill} stroke={stroke} strokeWidth="1.5" />}
        {kind === "triangle" && <polygon points="50,5 95,95 5,95" fill={fill} stroke={stroke} strokeWidth="1.5" />}
        {kind === "hexagon" && <polygon points="25,5 75,5 95,50 75,95 25,95 5,50" fill={fill} stroke={stroke} strokeWidth="1.5" />}
        {kind === "parallelogram" && <polygon points="20,10 100,10 80,90 0,90" fill={fill} stroke={stroke} strokeWidth="1.5" />}
        {kind === "cylinder" && <>
          <ellipse cx="50" cy="15" rx="46" ry="10" fill={fill} stroke={stroke} strokeWidth="1.5" />
          <path d="M4,15 L4,85 A46,10 0 0 0 96,85 L96,15" fill={fill} stroke={stroke} strokeWidth="1.5" />
          <ellipse cx="50" cy="15" rx="46" ry="10" fill="none" stroke={stroke} strokeWidth="1.5" />
        </>}
        {kind === "cloud" && <path d="M30,75 Q15,75 15,60 Q15,45 30,45 Q30,30 50,30 Q70,30 70,45 Q85,45 85,60 Q85,75 70,75 Z" fill={fill} stroke={stroke} strokeWidth="1.5" />}
        {kind === "arrow" && <>
          <line x1="5" y1="50" x2="85" y2="50" stroke={stroke} strokeWidth="3" strokeLinecap="round" />
          <polygon points="85,40 99,50 85,60" fill={stroke} />
        </>}
        {kind === "line" && <line x1="5" y1="50" x2="95" y2="50" stroke={stroke} strokeWidth="3" strokeLinecap="round" />}
      </svg>
      {anno.text && (
        <div className="absolute inset-0 flex items-center justify-center p-2 text-[11px] font-semibold pointer-events-none" style={{ color }}>
          {anno.text}
        </div>
      )}
    </div>
  );
}
