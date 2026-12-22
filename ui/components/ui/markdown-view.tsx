// Minimal markdown → React renderer. Dependency-free; covers the subset
// SRE runbooks + TechDocs actually use: headings (h1-h4), ordered + unordered
// lists, fenced code blocks, inline code, bold/italic, links, blockquotes,
// horizontal rules, paragraphs. Anything richer (tables, footnotes) is
// rendered as plain text — when we need that, we'll pull in react-markdown.
//
// The trade-off is deliberate: no dep, predictable bundle, and the
// rendering matches the existing aesthetic (Tailwind utility classes).
import { Fragment, type ReactNode } from "react";

interface Block {
  kind: "h1" | "h2" | "h3" | "h4" | "p" | "ul" | "ol" | "code" | "quote" | "hr";
  text?: string;
  items?: string[];
  lang?: string;
}

/** Split a markdown document into a flat list of blocks. */
function parseBlocks(src: string): Block[] {
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const ln = lines[i];
    // Fenced code block — capture until the closing ``` or EOF.
    if (ln.startsWith("```")) {
      const lang = ln.slice(3).trim();
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) { body.push(lines[i]); i++; }
      if (i < lines.length) i++; // consume closing fence
      out.push({ kind: "code", text: body.join("\n"), lang });
      continue;
    }
    // Horizontal rule.
    if (/^---+\s*$/.test(ln)) { out.push({ kind: "hr" }); i++; continue; }
    // Headings.
    const hm = /^(#{1,4})\s+(.*)$/.exec(ln);
    if (hm) {
      const level = hm[1].length as 1 | 2 | 3 | 4;
      out.push({ kind: (`h${level}` as Block["kind"]), text: hm[2].trim() });
      i++;
      continue;
    }
    // Unordered list — greedy collect contiguous list lines.
    if (/^[-*]\s+/.test(ln)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^[-*]\s+/, ""));
        i++;
      }
      out.push({ kind: "ul", items });
      continue;
    }
    // Ordered list.
    if (/^\d+\.\s+/.test(ln)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\d+\.\s+/, ""));
        i++;
      }
      out.push({ kind: "ol", items });
      continue;
    }
    // Blockquote (single-line).
    if (/^>\s?/.test(ln)) { out.push({ kind: "quote", text: ln.replace(/^>\s?/, "") }); i++; continue; }
    // Paragraph — gather until blank line or special-block start.
    if (ln.trim() === "") { i++; continue; }
    const buf: string[] = [];
    while (i < lines.length && lines[i].trim() !== "" && !/^[#>\-*]/.test(lines[i]) && !/^\d+\.\s+/.test(lines[i]) && !lines[i].startsWith("```")) {
      buf.push(lines[i]);
      i++;
    }
    if (buf.length) out.push({ kind: "p", text: buf.join(" ") });
  }
  return out;
}

/** Render inline markdown: **bold**, *italic*, `code`, [text](url). */
function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  // We walk the string with regex segmentation. Order matters: code first
  // (so backticks inside other patterns are preserved), then links, then
  // bold, then italic.
  const tokens: { kind: "text" | "code" | "link" | "bold" | "italic"; raw: string; href?: string }[] = [];
  let buf = text;
  const consume = () => {
    if (!buf) return false;
    const codeM = /^([\s\S]*?)`([^`]+)`/.exec(buf);
    const linkM = /^([\s\S]*?)\[([^\]]+)\]\(([^)]+)\)/.exec(buf);
    const boldM = /^([\s\S]*?)\*\*([^*]+)\*\*/.exec(buf);
    const italicM = /^([\s\S]*?)\*([^*]+)\*/.exec(buf);
    const pick = [codeM && { m: codeM, k: "code" }, linkM && { m: linkM, k: "link" }, boldM && { m: boldM, k: "bold" }, italicM && { m: italicM, k: "italic" }]
      .filter((x): x is { m: RegExpExecArray; k: string } => !!x)
      .sort((a, b) => a.m[1].length - b.m[1].length)[0];
    if (!pick) { tokens.push({ kind: "text", raw: buf }); buf = ""; return false; }
    if (pick.m[1]) tokens.push({ kind: "text", raw: pick.m[1] });
    if (pick.k === "code") { tokens.push({ kind: "code", raw: pick.m[2] }); buf = buf.slice(pick.m[0].length); }
    else if (pick.k === "link") { tokens.push({ kind: "link", raw: pick.m[2], href: pick.m[3] }); buf = buf.slice(pick.m[0].length); }
    else if (pick.k === "bold") { tokens.push({ kind: "bold", raw: pick.m[2] }); buf = buf.slice(pick.m[0].length); }
    else if (pick.k === "italic") { tokens.push({ kind: "italic", raw: pick.m[2] }); buf = buf.slice(pick.m[0].length); }
    return true;
  };
  while (consume()) { /* loop until exhausted */ }
  tokens.forEach((t, i) => {
    switch (t.kind) {
      case "text": nodes.push(<Fragment key={i}>{t.raw}</Fragment>); break;
      case "code": nodes.push(<code key={i} className="rounded bg-secondary px-1 py-0.5 font-mono text-[11px]">{t.raw}</code>); break;
      case "bold": nodes.push(<strong key={i} className="font-semibold">{t.raw}</strong>); break;
      case "italic": nodes.push(<em key={i}>{t.raw}</em>); break;
      case "link":
        nodes.push(<a key={i} href={t.href} target="_blank" rel="noreferrer" className="text-status-purple hover:underline">{t.raw}</a>);
        break;
    }
  });
  return nodes;
}

export function MarkdownView({ source, className = "" }: { source: string; className?: string }) {
  const blocks = parseBlocks(source);
  return (
    <div className={`prose-like text-sm leading-relaxed space-y-3 ${className}`}>
      {blocks.map((b, i) => {
        switch (b.kind) {
          case "h1": return <h1 key={i} className="text-xl font-semibold tracking-tight mt-2">{renderInline(b.text!)}</h1>;
          case "h2": return <h2 key={i} className="text-lg font-semibold tracking-tight mt-2">{renderInline(b.text!)}</h2>;
          case "h3": return <h3 key={i} className="text-base font-semibold mt-1.5">{renderInline(b.text!)}</h3>;
          case "h4": return <h4 key={i} className="text-sm font-semibold uppercase tracking-wider text-muted-foreground mt-1.5">{renderInline(b.text!)}</h4>;
          case "p": return <p key={i} className="leading-relaxed">{renderInline(b.text!)}</p>;
          case "ul": return <ul key={i} className="list-disc pl-5 space-y-1">{b.items!.map((it, j) => <li key={j}>{renderInline(it)}</li>)}</ul>;
          case "ol": return <ol key={i} className="list-decimal pl-5 space-y-1">{b.items!.map((it, j) => <li key={j}>{renderInline(it)}</li>)}</ol>;
          case "code":
            return (
              <pre key={i} className="rounded-md border border-border bg-card p-3 font-mono text-[11px] leading-relaxed overflow-x-auto">
                {b.lang && <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">{b.lang}</div>}
                <code className="whitespace-pre">{b.text}</code>
              </pre>
            );
          case "quote": return <blockquote key={i} className="border-l-2 border-status-purple/40 pl-3 italic text-muted-foreground">{renderInline(b.text!)}</blockquote>;
          case "hr": return <hr key={i} className="border-border" />;
          default: return null;
        }
      })}
    </div>
  );
}
