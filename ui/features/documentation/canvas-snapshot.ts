// Snapshot the live react-flow canvas as SVG — including the actual
// service icons, edges, and node styling the user sees.
//
// Why this is non-trivial:
// The `.canvas-preview` container has `overflow: hidden` and a fixed
// height, so it clips. Its inner `.react-flow__viewport` has a CSS
// transform (translate + scale) that react-flow adjusts via fitView
// to make everything visible inside that clip. When html-to-image
// snapshots any of these elements it honors the transform + clip,
// producing an SVG showing only the currently-visible viewport — the
// "half arch" bug the user reported.
//
// Fix: temporarily reset the viewport transform to identity so every
// node sits at its raw world coordinates, compute the union bounding
// box of all `.react-flow__node` children, snapshot the viewport at
// that explicit size (bypassing the parent's clip because we're
// snapshotting the viewport DIRECTLY, not through .canvas-preview),
// then restore the original transform.
//
// Result: an SVG containing every VNet / subnet / service node with
// their real icons + edges + role colors + private-endpoint chips,
// positioned exactly as the user arranged them.

import { toSvg } from "html-to-image";

const NODE_SEL = ".react-flow__node";
const VIEWPORT_SEL = ".react-flow__viewport";

interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Compute the union bounding box of all react-flow nodes inside a
 *  viewport, in the viewport's own coordinate space.
 *
 *  react-flow positions each node via CSS `transform: translate(x, y)`
 *  (with `top:0; left:0`), so `offsetLeft/Top` return 0 for every
 *  node — using them produces a zero-sized bounds. `getBoundingClientRect`
 *  respects CSS transforms and returns real pixel coordinates. We
 *  subtract the viewport's rect to get positions in viewport-relative
 *  space (which, after resetting the viewport transform to identity,
 *  are the raw world coordinates). */
function computeNodeBounds(viewport: HTMLElement): Bounds | null {
  const nodes = viewport.querySelectorAll<HTMLElement>(NODE_SEL);
  if (nodes.length === 0) return null;
  const vRect = viewport.getBoundingClientRect();
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const el of nodes) {
    const r = el.getBoundingClientRect();
    const x = r.left - vRect.left;
    const y = r.top - vRect.top;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x + r.width > maxX) maxX = x + r.width;
    if (y + r.height > maxY) maxY = y + r.height;
  }
  if (!isFinite(minX) || !isFinite(maxX)) return null;
  return { minX, minY, maxX, maxY };
}

/** Snapshot the live canvas as an SVG data-URI. Returns null on any
 *  failure — caller falls back to the data-model SVG. */
export async function snapshotCanvasSvg(previewSelector = ".canvas-preview"): Promise<string | null> {
  const container = document.querySelector<HTMLElement>(previewSelector);
  if (!container) return null;
  const viewport = container.querySelector<HTMLElement>(VIEWPORT_SEL);
  if (!viewport) return null;

  // 1. Save + reset the viewport transform. react-flow writes the
  //    transform as a CSS translate3d + scale via `transform: ...` on
  //    the inline style, so restoring is a straight assignment.
  const originalTransform = viewport.style.transform;
  const originalTransformOrigin = viewport.style.transformOrigin;
  viewport.style.transform = "translate(0px, 0px) scale(1)";
  viewport.style.transformOrigin = "0 0";

  try {
    // 2. Let the browser repaint so subsequent offsetTop/offsetLeft
    //    reads reflect the reset transform. rAF is enough; a full
    //    setTimeout(0) also works but is coarser.
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

    const bounds = computeNodeBounds(viewport);
    if (!bounds) return null;

    // 12px padding around the diagram is enough — the containing
    // <div class="arch-image"> in the report adds its own visual
    // frame + 8px, so anything larger just wastes space and makes
    // the diagram look small when scaled down to fit the page.
    const PAD = 12;
    const width = Math.ceil(bounds.maxX - bounds.minX + PAD * 2);
    const height = Math.ceil(bounds.maxY - bounds.minY + PAD * 2);

    // 3. Shift the viewport so nodes are inside the visible bounds
    //    when html-to-image walks the DOM. Without this a VNet at
    //    x=-50 world coordinate ends up cut off in the snapshot.
    viewport.style.transform = `translate(${PAD - bounds.minX}px, ${PAD - bounds.minY}px) scale(1)`;
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

    // 4. Snapshot the viewport with explicit dimensions. Passing
    //    width/height overrides html-to-image's default of using the
    //    element's own getBoundingClientRect (which would still
    //    reflect the parent's clip).
    const svg = await toSvg(viewport, {
      backgroundColor: "#ffffff",
      width,
      height,
      canvasWidth: width,
      canvasHeight: height,
      style: {
        // Ensure the snapshot honors our reset transform and doesn't
        // accidentally inherit the .canvas-preview overflow clip.
        overflow: "visible",
        margin: "0",
        padding: "0",
      },
      filter: (el) => {
        // Drop the minimap + attribution chips + selection halo —
        // they're chrome, not the diagram.
        if (!(el instanceof HTMLElement)) return true;
        const cls = el.classList;
        return !cls.contains("react-flow__minimap")
            && !cls.contains("react-flow__attribution")
            && !cls.contains("react-flow__nodesselection")
            && !cls.contains("react-flow__pane");
      },
    });
    return svg;
  } catch (e) {
    console.warn("[brief] canvas snapshot failed:", e);
    return null;
  } finally {
    // 5. Restore the viewport so the on-screen canvas looks the same
    //    to the user as it did before we borrowed it.
    viewport.style.transform = originalTransform;
    viewport.style.transformOrigin = originalTransformOrigin;
  }
}
