// IaC Assistant — Claude-style chat panel embedded in the Infrastructure
// Composer's AI tab. The user asks about / refactors / hardens the active
// IaC bundle; the backend agent (modules/iac_assistant) replies with text +
// concrete edit suggestions per file. Offline fallback keeps the panel
// usable when the backend isn't reachable.
//
// MCP server bridge is P1 — it'll re-use this same iacChat() under an MCP
// resource/tool surface so external Claude Code clients can connect.
import { useEffect, useRef, useState } from "react";
import { Sparkles, Send, FileCode2, Copy, CornerDownLeft, ServerOff, Bot } from "lucide-react";
import { Button } from "../../components/ui/button";
import { useToast } from "../../components/ui/toast";
import type { IacFile } from "../architecture-studio/iac-gen";
import type { Cloud, IacFormat } from "../../lib/projects";
import { iacChat, type IacChatMessage, type IacEdit } from "../../lib/api/iac-assistant";

interface ChatTurn {
  role: "user" | "assistant";
  content: string;
  edits?: IacEdit[];
  offline?: boolean;
  ts: string;
}

const SUGGESTIONS = [
  "Harden the storage accounts to CAF baseline.",
  "Add private endpoints to every data service.",
  "Refactor main.tf into reusable modules.",
  "Estimate the cost impact of multi-AZ for the database.",
  "What security gaps do you see in this bundle?",
];

export function IacAssistantPanel({ iacFiles, cloud, iacFormat }: {
  iacFiles: IacFile[];
  cloud: Cloud;
  iacFormat: IacFormat;
}) {
  const toast = useToast();
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth" }); }, [turns, busy]);

  const send = async (q: string) => {
    const userTurn: ChatTurn = { role: "user", content: q, ts: new Date().toISOString() };
    const history: IacChatMessage[] = [...turns, userTurn].map((t) => ({ role: t.role, content: t.content }));
    setTurns((cur) => [...cur, userTurn]);
    setInput("");
    setBusy(true);
    try {
      const res = await iacChat({ messages: history, iac_files: iacFiles, cloud, iac_format: iacFormat });
      setTurns((cur) => [...cur, {
        role: "assistant",
        content: res.message,
        edits: res.edits,
        offline: res.source === "offline",
        ts: new Date().toISOString(),
      }]);
    } catch (err) {
      toast.push({ kind: "error", title: "Assistant failed", body: err instanceof Error ? err.message : "Unknown error" });
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    const q = input.trim();
    if (!q || busy) return;
    send(q);
  };

  return (
    <div className="flex flex-col h-[calc(100vh-14rem)] max-h-[820px] rounded-xl border border-border bg-card overflow-hidden">
      <div className="px-4 py-3 border-b border-border flex items-center gap-2">
        <span className="h-7 w-7 rounded-md bg-status-purple/15 text-status-purple flex items-center justify-center"><Bot className="h-3.5 w-3.5" /></span>
        <div className="flex-1">
          <div className="text-sm font-semibold">IaC Assistant</div>
          <div className="text-[10px] text-muted-foreground">Claude/gpt-4.1 · operates on {iacFiles.length} file{iacFiles.length === 1 ? "" : "s"} · {cloud.toUpperCase()} · {iacFormat}</div>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {turns.length === 0 && !busy && (
          <div className="text-center py-6">
            <Sparkles className="h-6 w-6 mx-auto mb-2 text-status-purple/70" />
            <p className="text-sm font-medium">Ask the assistant about your scripts</p>
            <p className="text-xs text-muted-foreground mt-1">It sees every file in the active bundle and proposes concrete edits with rationale.</p>
            <div className="flex flex-wrap gap-1.5 justify-center mt-4">
              {SUGGESTIONS.map((s) => (
                <button key={s} onClick={() => send(s)}
                  className="text-[11px] rounded-md border border-border bg-background px-2.5 py-1.5 hover:border-status-purple/40 transition-colors">
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {turns.map((t, i) => <Turn key={i} turn={t} />)}

        {busy && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="h-2 w-2 rounded-full bg-status-purple animate-subtle-pulse" />
            Assistant thinking…
          </div>
        )}
        <div ref={endRef} />
      </div>

      <form onSubmit={onSubmit} className="border-t border-border p-3 flex gap-2">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder='Try: "harden storage.tf to CAF baseline" or "refactor main.tf into modules"'
          className="flex-1 h-9 px-3 text-sm bg-background border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-status-purple/40"
        />
        <Button type="submit" disabled={busy || !input.trim()} className="gap-1.5 shrink-0">
          <Send className="h-3.5 w-3.5" /> Send <kbd className="hidden md:inline text-[9px] opacity-60">↵</kbd>
        </Button>
      </form>
    </div>
  );
}

function Turn({ turn }: { turn: ChatTurn }) {
  const isUser = turn.role === "user";
  return (
    <div className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
      <div className={`max-w-[85%] rounded-lg px-3 py-2 ${isUser ? "bg-status-purple/10 text-foreground" : "bg-secondary"}`}>
        {!isUser && turn.offline && (
          <div className="flex items-center gap-1 text-[10px] text-status-warning mb-1">
            <ServerOff className="h-3 w-3" /> Offline fallback
          </div>
        )}
        <div className="text-sm whitespace-pre-wrap leading-relaxed">{turn.content}</div>
        {turn.edits && turn.edits.length > 0 && (
          <div className="mt-2 space-y-1.5">
            {turn.edits.map((e, i) => <EditCard key={i} edit={e} />)}
          </div>
        )}
      </div>
    </div>
  );
}

function EditCard({ edit }: { edit: IacEdit }) {
  return (
    <div className="rounded-md border border-status-purple/30 bg-status-purple/5 p-2.5">
      <div className="flex items-center gap-1.5 text-[10px] font-mono">
        <FileCode2 className="h-3 w-3 text-status-purple" />
        <span className="truncate flex-1">{edit.file}</span>
        {edit.suggested_content && (
          <button
            onClick={() => { navigator.clipboard?.writeText(edit.suggested_content ?? ""); }}
            title="Copy suggested content"
            className="text-muted-foreground hover:text-foreground"
          >
            <Copy className="h-3 w-3" />
          </button>
        )}
      </div>
      <div className="text-xs text-muted-foreground mt-1 leading-relaxed">{edit.rationale}</div>
      {edit.suggested_content && (
        <details className="mt-2">
          <summary className="text-[10px] uppercase tracking-wider text-status-purple cursor-pointer">
            View suggested replacement <CornerDownLeft className="inline h-3 w-3" />
          </summary>
          <pre className="mt-1.5 text-[10px] font-mono bg-background rounded p-2 overflow-x-auto whitespace-pre-wrap">{edit.suggested_content}</pre>
        </details>
      )}
    </div>
  );
}
