// Live Matrix AI suggestion hook for the Command Center.
//
// Returns a deterministic suggestion immediately (so the card never
// shows "loading…") and, in the background, fires a single
// /api/matrix-ai/ask call to upgrade it with a real LLM answer. The
// AI result is cached in sessionStorage keyed by a coarse hash of the
// workspace state — refreshing the page within the same browser tab
// doesn't burn another LLM call.
//
// Why a hook (not a component): both the AiSuggestionCard render and
// the "Open in Matrix AI" button need the prompt + the response, so
// the state belongs above them.
import { useEffect, useRef, useState } from "react";

import { ask, type MatrixAiResponse, type MatrixAiWorkspaceContext } from "../../lib/api/matrix-ai";

type Status = "deterministic" | "loading" | "ready" | "error";

export interface LiveSuggestion {
  status: Status;
  /** The prompt the hook used — exposed so the "Open in Matrix AI"
   *  button can pre-fill a real thread with the same question. */
  prompt: string;
  /** The hydrated 7-section response, once it lands. */
  response: MatrixAiResponse | null;
  /** Force a fresh call, ignoring the session cache. */
  regenerate: () => void;
}

const CACHE_KEY = "matrix.command-center.suggestion.v1";

interface Cached {
  hash: string;
  prompt: string;
  response: MatrixAiResponse;
  ts: string;
}

function hashContext(ctx: MatrixAiWorkspaceContext, prompt: string): string {
  // Coarse hash — the same (project count + cloud + open tickets +
  // prompt) returns the same cached suggestion. We deliberately
  // don't hash the full project list so adding ONE project doesn't
  // re-fire the LLM; the prompt covers the macro state.
  return JSON.stringify({
    p: (ctx.projects?.length ?? 0),
    c: ctx.clouds.join(","),
    t: ctx.open_tickets,
    a: ctx.has_architecture,
    prompt,
  });
}

function readCache(): Cached | null {
  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    return raw ? (JSON.parse(raw) as Cached) : null;
  } catch {
    return null;
  }
}

function writeCache(v: Cached): void {
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify(v));
  } catch {
    // Cache is best-effort — sessionStorage quota issues are rare
    // but worth swallowing rather than crashing the dashboard.
  }
}

/** Build the prompt from the deterministic suggestion's title +
 *  body so the LLM has the same intent the rule engine picked up.
 *  Kept short — the agent reads workspace context separately and
 *  doesn't need a long preamble. */
function buildPrompt(deterministic: { title: string; body: string }): string {
  return (
    `${deterministic.title}\n\n${deterministic.body}\n\n` +
    `Given the workspace context, give me ONE specific, actionable next move ` +
    `for the next 10 minutes. Keep the summary one sentence and the recommended_action concrete.`
  );
}

export function useLiveMatrixAiSuggestion(
  deterministic: { title: string; body: string },
  context: MatrixAiWorkspaceContext,
): LiveSuggestion {
  const prompt = buildPrompt(deterministic);
  const hash = hashContext(context, prompt);
  const [response, setResponse] = useState<MatrixAiResponse | null>(() => {
    const cached = readCache();
    return cached?.hash === hash ? cached.response : null;
  });
  const [status, setStatus] = useState<Status>(() => {
    const cached = readCache();
    return cached?.hash === hash ? "ready" : "deterministic";
  });
  const [refreshKey, setRefreshKey] = useState(0);
  const inflight = useRef<AbortController | null>(null);

  useEffect(() => {
    // If we already have a fresh cache hit, don't re-call.
    const cached = readCache();
    if (refreshKey === 0 && cached?.hash === hash) {
      setResponse(cached.response);
      setStatus("ready");
      return;
    }
    setStatus("loading");
    const ctrl = new AbortController();
    inflight.current?.abort();
    inflight.current = ctrl;
    (async () => {
      try {
        const r = await ask({
          messages: [{ role: "user", content: prompt }],
          context,
        });
        if (ctrl.signal.aborted) return;
        // ``source==="offline"`` means the client fell back to the
        // deterministic offline path — treat that as an error so we
        // stick with the local deterministic card.
        if (r.source === "offline") {
          setStatus("error");
          return;
        }
        setResponse(r);
        setStatus("ready");
        writeCache({ hash, prompt, response: r, ts: new Date().toISOString() });
      } catch {
        if (!ctrl.signal.aborted) setStatus("error");
      }
    })();
    return () => ctrl.abort();
  }, [hash, prompt, refreshKey, context]);

  return {
    status,
    prompt,
    response,
    regenerate: () => {
      try {
        sessionStorage.removeItem(CACHE_KEY);
      } catch { /* ignore */ }
      setRefreshKey((k) => k + 1);
    },
  };
}
