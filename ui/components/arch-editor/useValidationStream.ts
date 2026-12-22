// Live validation stream — Architecture Studio C1 (frontend).
//
// Replaces the debounced "POST + wait for the full report" UX of
// ``useAutoSave`` with an SSE stream over ``fetch``. The backend
// endpoint at ``POST /api/agents/network/validate/stream`` yields
// each finding as a separate ``validation.finding`` event with a
// structured ``target`` (vnet / subnet / service / connection /
// global) — the hook collects them into an array the canvas can
// render on the affected element as the user edits.
//
// Implementation:
//   • ``fetch`` not ``EventSource`` because the architecture is too
//     large to pass via the URL — POST body required.
//   • 200ms debounce on arch changes — tighter than the legacy 500ms
//     because each event is small + streaming feels alive at sub-300ms.
//   • Abort-on-change so an in-flight stream is dropped the moment a
//     newer architecture mutation supersedes it (no stale findings).
//   • Findings array is REPLACED per request, not appended, so the
//     consumer never sees stale findings from an earlier architecture
//     state interleaved with a fresher one.
import { useEffect, useRef, useState } from "react";

import type { NetworkArchitecture, ValidationFinding } from "./types";

const DEBOUNCE_MS = 200;

export interface ValidationStreamState {
  /** Findings produced for the currently-rendered architecture. While
   *  a stream is in flight, this is the IN-PROGRESS list — findings
   *  appear as they arrive so the UI animates the badges in. */
  findings: ValidationFinding[];
  /** True between "first event arrived" and ``validation.complete``;
   *  drives the spinner in the bottom panel's Validation tab. */
  isValidating: boolean;
  /** ISO timestamp of the last completed validation run, for the
   *  "validated 2s ago" affordance the Validation tab renders. */
  completedAt: string | null;
  /** ``error_count`` from the ``validation.complete`` summary. The
   *  status pill in the topbar can render the count without
   *  re-counting the findings array on every render. */
  errorCount: number;
  warningCount: number;
}


/** Run live validation on every architecture mutation.
 *
 * Pass ``arch=null`` (or set ``enabled=false``) when the editor is
 * showing a non-editable architecture (read-only library preview,
 * for instance) — the hook unsubscribes and clears findings.
 */
export function useValidationStream(
  arch: NetworkArchitecture | null,
  opts: { enabled?: boolean } = {},
): ValidationStreamState {
  const { enabled = true } = opts;
  const [findings, setFindings] = useState<ValidationFinding[]>([]);
  const [isValidating, setIsValidating] = useState(false);
  const [completedAt, setCompletedAt] = useState<string | null>(null);
  const [errorCount, setErrorCount] = useState(0);
  const [warningCount, setWarningCount] = useState(0);

  const debounceTimer = useRef<number | null>(null);
  const inflight = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!enabled || !arch) {
      // Clear findings + abort any in-flight stream when validation
      // turns off or the arch goes away.
      inflight.current?.abort();
      setFindings([]);
      setIsValidating(false);
      return;
    }

    if (debounceTimer.current !== null) {
      window.clearTimeout(debounceTimer.current);
    }
    debounceTimer.current = window.setTimeout(() => {
      void runStream(
        arch,
        { setFindings, setIsValidating, setCompletedAt, setErrorCount, setWarningCount },
        inflight,
      );
    }, DEBOUNCE_MS);

    return () => {
      if (debounceTimer.current !== null) {
        window.clearTimeout(debounceTimer.current);
      }
    };
  }, [arch, enabled]);

  return { findings, isValidating, completedAt, errorCount, warningCount };
}


// ── Stream runner ─────────────────────────────────────────────────


interface StreamSetters {
  setFindings: (updater: ValidationFinding[] | ((prev: ValidationFinding[]) => ValidationFinding[])) => void;
  setIsValidating: (v: boolean) => void;
  setCompletedAt: (v: string | null) => void;
  setErrorCount: (v: number) => void;
  setWarningCount: (v: number) => void;
}


async function runStream(
  arch: NetworkArchitecture,
  s: StreamSetters,
  inflight: React.MutableRefObject<AbortController | null>,
): Promise<void> {
  // Abort any in-flight stream — stale findings get dropped the moment
  // a newer architecture mutation overtakes the request.
  inflight.current?.abort();
  const ctrl = new AbortController();
  inflight.current = ctrl;

  s.setIsValidating(true);
  // Reset the findings array at request boundary so the UI doesn't
  // interleave stale + fresh findings during the streaming window.
  s.setFindings([]);

  try {
    const res = await fetch("/api/agents/network/validate/stream", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // Match the SSE Accept header so a proxy doesn't downgrade.
        "Accept": "text/event-stream",
      },
      body: JSON.stringify({ architecture: arch }),
      signal: ctrl.signal,
    });

    if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      // SSE events are separated by a blank line (``\n\n``). Pull each
      // complete event off the buffer; keep the trailing partial chunk
      // for the next read.
      let idx: number;
      while ((idx = buffer.indexOf("\n\n")) !== -1) {
        const raw = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        handleEvent(raw, s);
      }
    }
  } catch (e) {
    if ((e as { name?: string }).name === "AbortError") return;
    // Surface failures by clearing the validating state — the canvas
    // keeps the last successful findings. Network blips don't blow
    // away the existing badges, which is what an editor expects.
    s.setIsValidating(false);
    console.warn("[validation.stream] failed:", e);
  }
}


/** Parse one SSE event block and route by ``event:`` line. */
function handleEvent(raw: string, s: StreamSetters): void {
  const lines = raw.split("\n");
  let eventType = "message";
  const dataLines: string[] = [];
  for (const line of lines) {
    if (line.startsWith(":")) continue; // SSE comment (heartbeat)
    if (line.startsWith("event:")) {
      eventType = line.slice("event:".length).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice("data:".length).trim());
    }
  }
  const payload = dataLines.length ? dataLines.join("\n") : "";

  if (eventType === "validation.started") {
    // Started signal; nothing to record. The setIsValidating(true) +
    // setFindings([]) at request boundary already covered the UI.
    return;
  }
  if (eventType === "validation.finding") {
    try {
      const finding = JSON.parse(payload) as ValidationFinding;
      s.setFindings((prev) => [...prev, finding]);
    } catch (err) {
      console.warn("[validation.stream] bad finding:", err, payload);
    }
    return;
  }
  if (eventType === "validation.complete") {
    try {
      const complete = JSON.parse(payload) as {
        ok: boolean; issue_count: number; error_count: number;
        warning_count: number; info_count: number;
      };
      s.setErrorCount(complete.error_count);
      s.setWarningCount(complete.warning_count);
    } catch (err) {
      console.warn("[validation.stream] bad complete:", err, payload);
    }
    s.setIsValidating(false);
    s.setCompletedAt(new Date().toISOString());
    return;
  }
  // Unknown event type — log + continue. Future server-side additions
  // (e.g. ``validation.cost``) won't crash the client.
  console.debug("[validation.stream] unknown event:", eventType);
}


// ── Per-element selectors ─────────────────────────────────────────
//
// Pure helpers so consumers can ask "does this service have findings?"
// without re-walking the findings array on every render. Memoised by
// the caller via useMemo.


/** True when any finding targets the given service. */
export function findingsForService(
  findings: ValidationFinding[],
  vnetName: string,
  subnetName: string,
  serviceIndex: number,
): ValidationFinding[] {
  return findings.filter(
    (f) =>
      f.target.kind === "service" &&
      f.target.vnet === vnetName &&
      f.target.subnet === subnetName &&
      f.target.service_index === serviceIndex,
  );
}


/** Findings whose ``target.vnet`` is this vnet AND the target kind is
 *  ``vnet`` (NOT subnet/service inside it — those bubble up via the
 *  child node's own badges). */
export function findingsForVnet(
  findings: ValidationFinding[],
  vnetName: string,
): ValidationFinding[] {
  return findings.filter(
    (f) => f.target.kind === "vnet" && f.target.vnet === vnetName,
  );
}


/** Findings whose ``target.subnet`` matches. */
export function findingsForSubnet(
  findings: ValidationFinding[],
  vnetName: string,
  subnetName: string,
): ValidationFinding[] {
  return findings.filter(
    (f) =>
      f.target.kind === "subnet" &&
      f.target.vnet === vnetName &&
      f.target.subnet === subnetName,
  );
}


/** Findings on a specific connection edge by its index. */
export function findingsForConnection(
  findings: ValidationFinding[],
  index: number,
): ValidationFinding[] {
  return findings.filter(
    (f) => f.target.kind === "connection" && f.target.connection_index === index,
  );
}


/** Worst severity in a findings list, or null when empty. Used by the
 *  node renderers to pick a single badge colour. */
export function worstSeverity(
  findings: ValidationFinding[],
): "error" | "warning" | "info" | null {
  if (findings.some((f) => f.severity === "error")) return "error";
  if (findings.some((f) => f.severity === "warning")) return "warning";
  if (findings.some((f) => f.severity === "info")) return "info";
  return null;
}
