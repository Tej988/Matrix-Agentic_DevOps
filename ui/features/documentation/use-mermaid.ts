// One-time Mermaid loader — pulls the library from a CDN, initialises
// it once per page load, then runs `mermaid.run()` against the live
// DOM. After load, the hook still calls `run()` on every invocation so
// fresh `<pre class="mermaid">` blocks (e.g. when the user switches doc
// tabs) get transformed.
//
// Why a CDN: keeping `mermaid` out of the npm tree avoids a ~600 KB
// bundle hit (Mermaid pulls dagre + cytoscape). The CDN script loads
// async, runs on idle, and the page is still readable while it loads
// — Mermaid blocks remain visible as code until the script lands.
import { useEffect } from "react";

declare global {
  interface Window {
    mermaid?: { initialize: (opts: object) => void; run: (opts?: object) => Promise<void> };
    __matrixMermaidLoading?: Promise<void>;
  }
}

const CDN_URL = "https://cdn.jsdelivr.net/npm/mermaid@10/dist/mermaid.min.js";

function loadMermaid(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (window.mermaid) return Promise.resolve();
  if (window.__matrixMermaidLoading) return window.__matrixMermaidLoading;
  window.__matrixMermaidLoading = new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = CDN_URL;
    s.async = true;
    s.onload = () => {
      if (window.mermaid) {
        window.mermaid.initialize({
          startOnLoad: false,
          theme: prefersDark() ? "dark" : "default",
          securityLevel: "loose",
          fontFamily: "ui-sans-serif, system-ui, sans-serif",
        });
        resolve();
      } else {
        reject(new Error("Mermaid loaded but window.mermaid is missing"));
      }
    };
    s.onerror = () => reject(new Error("Failed to load Mermaid from CDN"));
    document.head.appendChild(s);
  });
  return window.__matrixMermaidLoading;
}

function prefersDark(): boolean {
  if (typeof window === "undefined") return false;
  return document.documentElement.classList.contains("dark")
    || (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
}

/** Run Mermaid render across the document. Call after a new doc is
 *  mounted that contains `<pre class="mermaid">` blocks. Cheap when
 *  there's nothing to render — `mermaid.run()` is idempotent. */
export function useMermaid(deps: unknown[] = []): void {
  useEffect(() => {
    let alive = true;
    loadMermaid()
      .then(() => {
        if (!alive || !window.mermaid) return;
        // Reset already-rendered nodes so they re-render against the
        // current content. Mermaid marks transformed `<pre>` elements
        // with `data-processed="true"`; clearing that lets `.run()`
        // pick them up again.
        document.querySelectorAll<HTMLElement>('pre.mermaid[data-processed="true"]').forEach((el) => {
          el.removeAttribute("data-processed");
          // Restore the original source if Mermaid replaced the inner
          // HTML with an SVG (it stashes the source in textContent
          // before render — but if we have it as a data attr, use that).
          const src = el.getAttribute("data-source");
          if (src) el.textContent = src;
        });
        // Stash source on first mount so re-renders can restore it.
        document.querySelectorAll<HTMLElement>("pre.mermaid").forEach((el) => {
          if (!el.getAttribute("data-source")) {
            el.setAttribute("data-source", el.textContent ?? "");
          }
        });
        window.mermaid.run({ querySelector: "pre.mermaid" }).catch(() => {
          // Render errors per-block — Mermaid leaves a friendly
          // message in the DOM. No need to propagate.
        });
      })
      .catch(() => {
        // CDN blocked / offline — code block remains readable as text.
      });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
