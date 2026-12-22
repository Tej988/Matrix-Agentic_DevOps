// Minimal markdown renderer. `react-markdown` is NOT in
// `ui/package.json` so we ship a deliberately small implementation
// that covers the constructs the Stage-8 generators actually emit:
//
//   • `#`, `##`, `###` headings
//   • Paragraphs
//   • Bullet lists (`- ` and `* `)
//   • Numbered lists (`1. `)
//   • Tables (pipe-separated GFM)
//   • Inline code (` `` `)
//   • Fenced code blocks (```lang … ```)
//      → mermaid blocks are wrapped in `<pre class="mermaid">` so a
//        future Mermaid CDN script can transform them; in the
//        meantime they render as readable monospace.
//   • Bold (`**…**`)
//   • Italic (`*…*`)
//
// Anything outside this set falls back to the literal text — better
// than half-rendering and silently dropping content.
//
// The renderer is line-based: it walks the input top-to-bottom,
// peeking ahead for multi-line constructs (lists, tables, code
// fences). Output is React nodes, not innerHTML, so React's JSX
// escaping keeps the surface XSS-safe.
import { Fragment, type ReactNode } from "react";

interface MarkdownProps {
  source: string;
  /** Optional className applied to the root container. */
  className?: string;
}

export function Markdown({ source, className }: MarkdownProps) {
  // Coerce defensively — callers occasionally hand us an object
  // (e.g. plan.content briefly typed `unknown` during refactors)
  // and React would throw "Objects are not valid as a React child".
  const text: string = typeof source === "string"
    ? source
    : source == null
      ? ""
      : (() => { try { return JSON.stringify(source); } catch { return String(source); } })();
  let blocks: Block[];
  try {
    blocks = parseBlocks(text);
  } catch (e) {
    // Parsing should never throw, but if it does we'd rather show
    // raw text than crash the host page.
    return (
      <div className={`md-prose ${className ?? ""}`}>
        <pre className="text-xs whitespace-pre-wrap break-words">{text}</pre>
        <div className="text-[10px] text-status-warning mt-1">
          Markdown render failed: {(e as Error).message ?? "unknown error"}
        </div>
      </div>
    );
  }
  return (
    <div className={`md-prose ${className ?? ""}`}>
      {blocks.map((b, i) => (
        <Fragment key={i}>{renderBlock(b, i)}</Fragment>
      ))}
    </div>
  );
}

// ── Block parser ──────────────────────────────────────────────────────
type Block =
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "ul"; items: string[] }
  | { kind: "ol"; items: string[] }
  | { kind: "table"; header: string[]; rows: string[][] }
  | { kind: "code"; lang: string; content: string }
  | { kind: "blockquote"; text: string };

function parseBlocks(src: string): Block[] {
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  const out: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const ln = lines[i];

    // Skip blank lines between blocks.
    if (ln.trim() === "") { i++; continue; }

    // Fenced code block.
    const fence = /^```(\w*)\s*$/.exec(ln);
    if (fence) {
      const lang = fence[1] || "";
      const content: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        content.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // closing ```
      out.push({ kind: "code", lang, content: content.join("\n") });
      continue;
    }

    // Heading.
    const h = /^(#{1,3})\s+(.*)$/.exec(ln);
    if (h) {
      out.push({ kind: "heading", level: h[1].length as 1 | 2 | 3, text: h[2].trim() });
      i++;
      continue;
    }

    // Blockquote.
    if (/^>\s?/.test(ln)) {
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      out.push({ kind: "blockquote", text: buf.join(" ") });
      continue;
    }

    // Table — must have a header row followed by a `---` separator.
    if (/\|/.test(ln) && i + 1 < lines.length && /^\s*\|?[\s:-]*\|[\s:-|]*$/.test(lines[i + 1])) {
      const header = splitTableRow(ln);
      i += 2; // skip header + separator
      const rows: string[][] = [];
      while (i < lines.length && /\|/.test(lines[i]) && lines[i].trim() !== "") {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      out.push({ kind: "table", header, rows });
      continue;
    }

    // Unordered list.
    if (/^\s*[-*]\s+/.test(ln)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ""));
        i++;
      }
      out.push({ kind: "ul", items });
      continue;
    }

    // Ordered list.
    if (/^\s*\d+\.\s+/.test(ln)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ""));
        i++;
      }
      out.push({ kind: "ol", items });
      continue;
    }

    // Paragraph — collect contiguous non-blank, non-special lines.
    const buf: string[] = [ln];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^(#{1,3}\s|>|\s*[-*]\s|\s*\d+\.\s|```)/.test(lines[i]) &&
      !(/\|/.test(lines[i]) && i + 1 < lines.length && /^\s*\|?[\s:-]*\|[\s:-|]*$/.test(lines[i + 1]))
    ) {
      buf.push(lines[i]);
      i++;
    }
    out.push({ kind: "paragraph", text: buf.join(" ") });
  }
  return out;
}

function splitTableRow(line: string): string[] {
  // Drop leading/trailing pipes if present, then split.
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((c) => c.trim());
}

// ── Block renderer ────────────────────────────────────────────────────

function renderBlock(b: Block, key: number): ReactNode {
  switch (b.kind) {
    case "heading": {
      const cls = b.level === 1
        ? "text-2xl font-semibold mt-6 mb-3 tracking-tight"
        : b.level === 2
          ? "text-lg font-semibold mt-5 mb-2 tracking-tight"
          : "text-sm font-semibold mt-4 mb-1.5 uppercase tracking-wider text-muted-foreground";
      const Tag = (`h${b.level}` as unknown) as "h1";
      return <Tag key={key} className={cls}>{renderInline(b.text)}</Tag>;
    }
    case "paragraph":
      return <p key={key} className="text-sm leading-relaxed my-2">{renderInline(b.text)}</p>;
    case "ul":
      return (
        <ul key={key} className="list-disc pl-6 my-2 text-sm space-y-1">
          {b.items.map((it, i) => <li key={i}>{renderInline(it)}</li>)}
        </ul>
      );
    case "ol":
      return (
        <ol key={key} className="list-decimal pl-6 my-2 text-sm space-y-1">
          {b.items.map((it, i) => <li key={i}>{renderInline(it)}</li>)}
        </ol>
      );
    case "blockquote":
      return (
        <blockquote key={key} className="border-l-2 border-status-purple/40 bg-status-purple/5 px-3 py-2 my-3 text-sm italic text-foreground/80">
          {renderInline(b.text)}
        </blockquote>
      );
    case "table":
      return (
        <div key={key} className="overflow-x-auto my-3 rounded-md border border-border">
          <table className="w-full text-sm">
            <thead className="bg-secondary/40 text-[10px] uppercase tracking-wider text-muted-foreground">
              <tr>{b.header.map((h, i) => <th key={i} className="text-left font-medium px-3 py-2">{renderInline(h)}</th>)}</tr>
            </thead>
            <tbody>
              {b.rows.map((row, i) => (
                <tr key={i} className="border-t border-border/60">
                  {row.map((cell, j) => <td key={j} className="px-3 py-1.5 align-top">{renderInline(cell)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "code": {
      // Mermaid diagrams get wrapped so a future CDN script can
      // transform them. The default renderer just shows the raw
      // graph definition — readable when copied to GitHub which
      // renders Mermaid natively.
      const isMermaid = b.lang.toLowerCase() === "mermaid";
      if (isMermaid) {
        return (
          <pre key={key} className="mermaid my-3 rounded-md bg-secondary/40 border border-border/60 px-3 py-2 text-[12px] font-mono overflow-x-auto whitespace-pre">
            {b.content}
          </pre>
        );
      }
      return (
        <pre key={key} className="my-3 rounded-md bg-secondary/40 border border-border/60 px-3 py-2 text-[12px] font-mono overflow-x-auto whitespace-pre">
          {b.lang && <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">{b.lang}</div>}
          {b.content}
        </pre>
      );
    }
  }
}

// ── Inline renderer ────────────────────────────────────────────────────
// Handles bold (**), italic (*), and inline code (`). Done in one pass
// per text run so nested forms (e.g. `**bold _italic_**`) degrade
// gracefully rather than silently dropping a layer.
function renderInline(input: unknown): ReactNode {
  // Defensive coercion — generator output is supposed to be a
  // string, but in practice the source pipeline (LLM extraction →
  // plan markdown → arch fields with mixed types) sometimes hands
  // us a number, null, or an object. Coercing to string here keeps
  // the renderer from throwing "Objects are not valid as a React
  // child" deep inside React's reconciler — at the cost of a
  // [object Object] in the worst case, which is debuggable.
  const text: string = typeof input === "string"
    ? input
    : input === null || input === undefined
      ? ""
      : typeof input === "number" || typeof input === "boolean"
        ? String(input)
        : (() => {
            try { return JSON.stringify(input); } catch { return String(input); }
          })();
  // Tokenize on the three constructs. Order matters — code is
  // matched first so backticked stretches aren't re-interpreted as
  // emphasis.
  const tokens: { kind: "text" | "code" | "bold" | "italic"; body: string }[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "`") {
      const end = text.indexOf("`", i + 1);
      if (end !== -1) { tokens.push({ kind: "code", body: text.slice(i + 1, end) }); i = end + 1; continue; }
    }
    if (ch === "*" && text[i + 1] === "*") {
      const end = text.indexOf("**", i + 2);
      if (end !== -1) { tokens.push({ kind: "bold", body: text.slice(i + 2, end) }); i = end + 2; continue; }
    }
    if (ch === "*") {
      const end = text.indexOf("*", i + 1);
      if (end !== -1) { tokens.push({ kind: "italic", body: text.slice(i + 1, end) }); i = end + 1; continue; }
    }
    // Accumulate plain text up to the next special char.
    let j = i;
    while (j < text.length && text[j] !== "`" && text[j] !== "*") j++;
    tokens.push({ kind: "text", body: text.slice(i, j) });
    i = j;
  }
  return tokens.map((t, idx) => {
    switch (t.kind) {
      case "code": return <code key={idx} className="px-1 py-0.5 rounded bg-secondary/60 text-[12px] font-mono">{t.body}</code>;
      case "bold": return <strong key={idx} className="font-semibold">{t.body}</strong>;
      case "italic": return <em key={idx} className="italic">{t.body}</em>;
      case "text": return <span key={idx}>{t.body}</span>;
    }
  });
}
