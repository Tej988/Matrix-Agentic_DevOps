// Read-only share view of an architecture — A14.
//
// Renders ``/share?arch=<base64-json>`` as a non-interactive canvas
// for stakeholders who don't have MATRIX access (vendor reviews,
// audit packs, executive walkthroughs). The architecture lives in
// the URL itself; no server-side storage = no revocation, no TTL,
// no permissions overhead. The trade-off: long URLs for very large
// architectures (consider gzip-base64 if a future arch hits the
// 2KB browser URL limit; today's architectures fit comfortably).
//
// Reuses ``archToFlow`` for layout + the same node renderers as
// the editor, but with ReactFlow's interaction props locked OFF.
// Reads like the studio, can't be edited, can be screenshot or
// linked.
import { useMemo } from "react";
import { useSearchParams, Link } from "react-router-dom";
import {
  Background, MiniMap, ReactFlow, ReactFlowProvider,
} from "@xyflow/react";

import { Logo } from "../auth/Logo";
import { archToFlow } from "../../components/arch-editor/arch-to-flow";
import { ServiceNode } from "../../components/arch-editor/nodes/ServiceNode";
import { VNetNode } from "../../components/arch-editor/nodes/VNetNode";
import { SubnetNode } from "../../components/arch-editor/nodes/SubnetNode";
import { RegionNode } from "../../components/arch-editor/nodes/RegionNode";
import { AnnotationNode } from "../../components/arch-editor/nodes/AnnotationNode";
import { ExternalNode } from "../../components/arch-editor/nodes/ExternalNode";
import type { NetworkArchitecture } from "../../components/arch-editor/types";

import "@xyflow/react/dist/style.css";


const NODE_TYPES = {
  service:    ServiceNode,
  vnet:       VNetNode,
  subnet:     SubnetNode,
  region:     RegionNode,
  external:   ExternalNode,
  annotation: AnnotationNode,
};


export default function SharedArchitectureView() {
  const [params] = useSearchParams();
  const encoded = params.get("arch");

  const decoded = useMemo<{ arch: NetworkArchitecture; title?: string } | { error: string }>(() => {
    if (!encoded) return { error: "No architecture in the share link." };
    try {
      // url-safe base64 → string → JSON. Padding restored before
      // decode because URLSafeBase64 strips it.
      const standard = encoded.replace(/-/g, "+").replace(/_/g, "/");
      const padded = standard + "===".slice(0, (4 - standard.length % 4) % 4);
      const json = decodeURIComponent(escape(atob(padded)));
      const parsed = JSON.parse(json);
      const arch: NetworkArchitecture = parsed.arch ?? parsed;
      if (!arch.vnets || !Array.isArray(arch.vnets)) {
        return { error: "Share link is malformed." };
      }
      return { arch, title: parsed.title };
    } catch (e) {
      return { error: `Could not decode share link: ${(e as Error).message}` };
    }
  }, [encoded]);

  if ("error" in decoded) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center px-6 py-10">
        <div className="max-w-md text-center">
          <Logo size={32} wordmark className="mx-auto" />
          <h1 className="mt-6 text-xl font-semibold tracking-tight">Architecture share link</h1>
          <p className="mt-2 text-sm text-muted-foreground">{decoded.error}</p>
          <Link
            to="/"
            className="mt-6 inline-flex rounded-md bg-status-purple hover:brightness-110 text-white text-sm font-medium px-4 py-2"
          >
            Open MATRIX
          </Link>
        </div>
      </div>
    );
  }

  return (
    <ReactFlowProvider>
      <SharedArchitectureCanvas arch={decoded.arch} title={decoded.title} />
    </ReactFlowProvider>
  );
}


function SharedArchitectureCanvas({
  arch, title,
}: { arch: NetworkArchitecture; title?: string }) {
  const flow = useMemo(() => archToFlow(arch), [arch]);

  return (
    <div className="h-screen w-screen flex flex-col bg-background">
      {/* Read-only topbar — branded, with a "Get MATRIX" CTA. */}
      <header className="flex items-center justify-between px-6 py-3 border-b border-border bg-card/95 backdrop-blur">
        <div className="flex items-center gap-3">
          <Logo size={24} wordmark={false} />
          <div className="flex flex-col leading-tight">
            <span className="text-[12.5px] font-semibold tracking-tight">
              {title ?? "Shared architecture"}
            </span>
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
              Read-only · {arch.vnets.length} {arch.vnets.length === 1 ? "VNet" : "VNets"} · {arch.topology_pattern}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-2 text-[11.5px] text-muted-foreground">
          <span>Powered by MATRIX</span>
          <Link
            to="/"
            className="rounded-md border border-border bg-card px-2.5 py-1 hover:border-status-purple/40 hover:text-status-purple transition-colors"
          >
            Get access →
          </Link>
        </div>
      </header>

      {/* Canvas — all interaction props locked OFF. */}
      <div className="flex-1 relative">
        <ReactFlow
          nodes={flow.nodes}
          edges={flow.edges}
          nodeTypes={NODE_TYPES}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          panOnScroll
          minZoom={0.15}
          maxZoom={2.5}
          fitView
          fitViewOptions={{ padding: 0.15 }}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={16} size={1} />
          <MiniMap
            position="bottom-left"
            pannable
            zoomable
            className="bg-card! border! border-border! rounded-md"
            nodeStrokeWidth={2}
            nodeColor={(n) => (n.type === "vnet" ? "#8b5cf6" : n.type === "subnet" ? "#64748b" : "#94a3b8")}
          />
        </ReactFlow>
      </div>
    </div>
  );
}


// ── Encode helper exported for the share-link copy affordance ───
//
// Used by the studio's export menu: takes the architecture (and an
// optional title) and returns the URL-safe base64 payload to append
// as ``?arch=…``. Lives here so any future caller (e.g. backend
// API that stores share links) can decode with the inverse logic.


export function encodeArchForShare(
  arch: NetworkArchitecture,
  opts: { title?: string } = {},
): string {
  const payload = JSON.stringify({ arch, ...(opts.title ? { title: opts.title } : {}) });
  // unescape(encodeURIComponent(s)) is the classic "string → utf-8 bytes"
  // pattern; ``btoa`` only accepts latin-1 so we round-trip through it.
  const b64 = btoa(unescape(encodeURIComponent(payload)));
  // URL-safe variant: '+' → '-', '/' → '_', strip trailing '='.
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}


/** Build a full ``${origin}/share?arch=…`` URL the studio can copy
 *  to the clipboard. Separated from ``encodeArchForShare`` so unit
 *  tests + non-browser callers can build the payload without DOM. */
export function buildShareLink(
  arch: NetworkArchitecture,
  opts: { title?: string; origin?: string } = {},
): string {
  const origin = opts.origin ?? (typeof window !== "undefined" ? window.location.origin : "");
  const encoded = encodeArchForShare(arch, opts);
  return `${origin}/share?arch=${encoded}`;
}
