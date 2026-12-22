import * as React from "react";
import { Copy, Check } from "lucide-react";
import { cn } from "../../lib/utils";

interface CodeViewerProps {
  code: string;
  language?: string;
  filename?: string;
  /** Lines to highlight (1-indexed). */
  highlightLines?: number[];
  className?: string;
  /** Limit visible height; scrolls inside. */
  maxHeight?: number;
}

/**
 * Read-only code block with line numbers, optional copy button + filename header,
 * and per-line highlighting. No syntax highlighter (keeps deps lean) — uses tone
 * cues instead (background tint per line, monospace font).
 */
export function CodeViewer({
  code, language, filename, highlightLines = [], className, maxHeight = 480,
}: CodeViewerProps) {
  const [copied, setCopied] = React.useState(false);
  const lines = code.split("\n");

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {}
  };

  return (
    <div className={cn("rounded-md border border-border overflow-hidden bg-card", className)}>
      {filename && (
        <div className="flex items-center justify-between px-3 py-2 border-b border-border bg-secondary/40">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-mono text-xs truncate">{filename}</span>
            {language && (
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground shrink-0">
                {language}
              </span>
            )}
          </div>
          <button
            onClick={copy}
            className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-1 shrink-0"
          >
            {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      )}
      <div
        className="overflow-auto bg-secondary/20 font-mono text-[11px] leading-relaxed"
        style={{ maxHeight }}
      >
        <table className="w-full border-collapse">
          <tbody>
            {lines.map((line, i) => {
              const lineNo = i + 1;
              const hl = highlightLines.includes(lineNo);
              return (
                <tr
                  key={i}
                  className={cn(
                    hl && "bg-status-info/10",
                  )}
                >
                  <td className="select-none text-right pr-3 pl-3 py-0 text-muted-foreground/60 w-10 align-top tabular-nums border-r border-border">
                    {lineNo}
                  </td>
                  <td className="pl-3 pr-3 py-0 whitespace-pre">{line || " "}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
