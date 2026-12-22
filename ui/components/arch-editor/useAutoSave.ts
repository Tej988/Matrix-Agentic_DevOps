import { useEffect, useRef, useState } from "react";

import type { NetworkArchitecture, SaveStatus, ValidationReport } from "./types";

const DEBOUNCE_MS = 500;

type SaveResp = {
  architecture: NetworkArchitecture;
  validation: ValidationReport;
};

/**
 * POST the architecture to /api/agents/network/save whenever it changes,
 * debounced. Returns the latest SaveStatus and the most recent ValidationReport.
 *
 * The hook ignores the very first render so we don't fire a save immediately
 * after loading the arch from sessionStorage.
 *
 * The AS C1 ``useValidationStream`` hook runs ALONGSIDE this one and provides
 * the per-element finding stream the canvas needs to render inline badges.
 * This hook stays as the source of the legacy ``ValidationReport`` shape
 * the bottom panel's old Validation tab still reads from.
 */
export function useAutoSave(arch: NetworkArchitecture | null): {
  status: SaveStatus;
  report: ValidationReport | null;
} {
  const [status, setStatus] = useState<SaveStatus>({ state: "idle" });
  const [report, setReport] = useState<ValidationReport | null>(null);
  const isFirstRender = useRef(true);
  const timer = useRef<number | null>(null);
  const inflight = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!arch) return;
    if (isFirstRender.current) {
      isFirstRender.current = false;
      return;
    }
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      void runSave(arch, setStatus, setReport, inflight);
    }, DEBOUNCE_MS);
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, [arch]);

  return { status, report };
}

async function runSave(
  arch: NetworkArchitecture,
  setStatus: (s: SaveStatus) => void,
  setReport: (r: ValidationReport | null) => void,
  inflight: React.MutableRefObject<AbortController | null>,
): Promise<void> {
  inflight.current?.abort();
  const ctrl = new AbortController();
  inflight.current = ctrl;

  setStatus({ state: "saving" });
  try {
    const res = await fetch("/api/agents/network/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ architecture: arch }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data: SaveResp = await res.json();
    setReport(data.validation);
    const errorCount = data.validation.issues.filter((i) => i.severity === "error").length;
    setStatus({ state: "saved", ok: data.validation.ok, errorCount });
  } catch (e) {
    if ((e as { name?: string }).name === "AbortError") return;
    setStatus({ state: "error", message: String((e as Error).message ?? e) });
  }
}
