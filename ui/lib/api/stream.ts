import { useCallback, useEffect, useRef, useState } from "react";
import { buildMockRun } from "./mock-run";
import type { RunEvent } from "./types";

/**
 * Subscribe to a run's event stream. Today it replays the mock run locally; the
 * real implementation swaps `buildMockRun` for an SSE/WS subscription to
 * `/api/runs/{id}/events` — the event shape is identical, so the UI is unchanged.
 */
export function useRunStream() {
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [running, setRunning] = useState(false);
  const [prompt, setPrompt] = useState<string>("");
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const seq = useRef(0);

  const clearTimers = () => {
    timers.current.forEach((t) => clearTimeout(t));
    timers.current = [];
  };

  const reset = useCallback(() => {
    clearTimers();
    setEvents([]);
    setRunning(false);
    setPrompt("");
    seq.current = 0;
  }, []);

  const start = useCallback((p: string) => {
    clearTimers();
    seq.current = 0;
    setEvents([]);
    setPrompt(p);
    setRunning(true);
    for (const { at, ev } of buildMockRun(p)) {
      const timer = setTimeout(() => {
        setEvents((prev) => [...prev, { ...ev, seq: seq.current++, ts: new Date().toISOString() }]);
        if (ev.type === "run.finished") setRunning(false);
      }, at);
      timers.current.push(timer);
    }
  }, []);

  useEffect(() => () => clearTimers(), []);

  return { events, running, prompt, start, reset };
}
