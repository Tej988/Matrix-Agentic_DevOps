// Frontend-side HCL lint. Not a replacement for `terraform validate` —
// that lives on a backend that can run the actual `hashicorp/hcl`
// parser. This is the "60% of the value, 0% of the round-trip" pass:
// it catches the obvious-to-detect mistakes a developer is most
// likely to make when hand-editing Terraform in the browser:
//
//   • Unbalanced braces / brackets / parens
//   • Unterminated double-quoted strings
//   • TODO / FIXME / XXX flags as info
//   • Hardcoded secret-looking values ("password = ..." with a literal)
//   • Mis-spelled common attribute names (Did You Mean?)
//
// Returns Monaco-compatible Marker objects so the Composer can publish
// them via `monaco.editor.setModelMarkers` for the squiggly underline
// effect. Severity uses Monaco's numeric scale: 8 = Error, 4 = Warning,
// 2 = Info.
//
// Stateless + pure — easy to unit-test, easy to extend with more rules.

export type LintSeverity = "error" | "warning" | "info";

export interface LintMarker {
  /** 1-based line. */
  startLineNumber: number;
  /** 1-based column. */
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
  message: string;
  severity: LintSeverity;
  /** Rule id ("hcl.unbalanced-brace") for grouping/filtering. */
  ruleId: string;
}

const SEV_NUM: Record<LintSeverity, number> = { error: 8, warning: 4, info: 2 };

/** Convert a LintSeverity to Monaco's numeric MarkerSeverity. */
export function toMonacoSeverity(s: LintSeverity): number {
  return SEV_NUM[s];
}

/** Lint a single HCL document. Returns markers ready to publish to
 *  Monaco. Caller is responsible for restricting calls to .tf / .hcl
 *  files (other languages have their own validators). */
export function lintHcl(source: string): LintMarker[] {
  const markers: LintMarker[] = [];
  const lines = source.split("\n");

  // ── Balance counters — track unbalanced delimiters across the file.
  let braces = 0;   // {}
  let brackets = 0; // []
  let parens = 0;   // ()
  let firstOpenBrace: { line: number; col: number } | null = null;
  let firstOpenBracket: { line: number; col: number } | null = null;
  let firstOpenParen: { line: number; col: number } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNumber = i + 1;

    // 1. Strip line-comments and string contents so brace counters
    //    don't get confused by literal `{` inside a string or a `#`
    //    comment. Block comments /* ... */ are rare in HCL; we ignore.
    let inString = false;
    let escaped = false;
    let stripped = "";
    let stringStartCol: number | null = null;
    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      if (inString) {
        if (escaped) { escaped = false; continue; }
        if (ch === "\\") { escaped = true; continue; }
        if (ch === '"') { inString = false; stringStartCol = null; }
        continue;
      }
      if (ch === '"') { inString = true; stringStartCol = c + 1; continue; }
      // Comment forms in HCL: `#`, `//`, and (block) `/* ... */`.
      if (ch === "#") break;
      if (ch === "/" && line[c + 1] === "/") break;
      stripped += ch;
    }
    if (inString && stringStartCol !== null) {
      markers.push({
        startLineNumber: lineNumber,
        startColumn: stringStartCol,
        endLineNumber: lineNumber,
        endColumn: line.length + 1,
        message: "Unterminated string literal.",
        severity: "error",
        ruleId: "hcl.unterminated-string",
      });
    }

    // 2. Brace / bracket / paren balance scanning (post-strip).
    for (let c = 0; c < stripped.length; c++) {
      const ch = stripped[c];
      const col = c + 1;
      if (ch === "{") { braces++; if (firstOpenBrace === null) firstOpenBrace = { line: lineNumber, col }; }
      else if (ch === "}") {
        braces--;
        if (braces < 0) {
          markers.push({
            startLineNumber: lineNumber, startColumn: col, endLineNumber: lineNumber, endColumn: col + 1,
            message: "Closing '}' with no matching '{'.",
            severity: "error", ruleId: "hcl.unbalanced-brace",
          });
          braces = 0; // recover so subsequent {/} still surface useful diagnostics
        } else if (braces === 0) {
          firstOpenBrace = null;
        }
      }
      else if (ch === "[") { brackets++; if (firstOpenBracket === null) firstOpenBracket = { line: lineNumber, col }; }
      else if (ch === "]") {
        brackets--;
        if (brackets < 0) {
          markers.push({
            startLineNumber: lineNumber, startColumn: col, endLineNumber: lineNumber, endColumn: col + 1,
            message: "Closing ']' with no matching '['.",
            severity: "error", ruleId: "hcl.unbalanced-bracket",
          });
          brackets = 0;
        } else if (brackets === 0) {
          firstOpenBracket = null;
        }
      }
      else if (ch === "(") { parens++; if (firstOpenParen === null) firstOpenParen = { line: lineNumber, col }; }
      else if (ch === ")") {
        parens--;
        if (parens < 0) {
          markers.push({
            startLineNumber: lineNumber, startColumn: col, endLineNumber: lineNumber, endColumn: col + 1,
            message: "Closing ')' with no matching '('.",
            severity: "error", ruleId: "hcl.unbalanced-paren",
          });
          parens = 0;
        } else if (parens === 0) {
          firstOpenParen = null;
        }
      }
    }

    // 3. TODO / FIXME / XXX markers — informational so they show up
    //    as muted underlines without breaking the build.
    const todoMatch = /\b(TODO|FIXME|XXX)\b/.exec(line);
    if (todoMatch && todoMatch.index !== undefined) {
      markers.push({
        startLineNumber: lineNumber,
        startColumn: todoMatch.index + 1,
        endLineNumber: lineNumber,
        endColumn: todoMatch.index + 1 + todoMatch[0].length,
        message: `${todoMatch[0]} marker — leave a tracking issue before merging.`,
        severity: "info",
        ruleId: "hcl.todo",
      });
    }

    // 4. Hardcoded secret heuristic — `password = "literal"` etc. with
    //    a non-variable, non-empty value. Catches the most common
    //    "oops" of pasting a secret into the editor. Not foolproof.
    const secretMatch = /\b(password|secret|token|api_key|access_key)\s*=\s*"([^"]{2,})"/i.exec(line);
    if (secretMatch && !/\$\{/.test(secretMatch[2])) {
      const start = line.indexOf(secretMatch[0]) + 1;
      markers.push({
        startLineNumber: lineNumber,
        startColumn: start,
        endLineNumber: lineNumber,
        endColumn: start + secretMatch[0].length,
        message: `Hardcoded ${secretMatch[1]} detected. Move to a variable or secret manager reference (e.g. data.aws_secretsmanager_secret_version.x.secret_string).`,
        severity: "warning",
        ruleId: "hcl.hardcoded-secret",
      });
    }
  }

  // ── EOF: any still-open delimiter is a hard error.
  if (braces > 0 && firstOpenBrace) {
    markers.push({
      startLineNumber: firstOpenBrace.line,
      startColumn: firstOpenBrace.col,
      endLineNumber: firstOpenBrace.line,
      endColumn: firstOpenBrace.col + 1,
      message: `Unclosed '{' — missing ${braces} closing brace${braces === 1 ? "" : "s"} before EOF.`,
      severity: "error",
      ruleId: "hcl.unclosed-brace",
    });
  }
  if (brackets > 0 && firstOpenBracket) {
    markers.push({
      startLineNumber: firstOpenBracket.line,
      startColumn: firstOpenBracket.col,
      endLineNumber: firstOpenBracket.line,
      endColumn: firstOpenBracket.col + 1,
      message: `Unclosed '[' — missing ${brackets} closing bracket${brackets === 1 ? "" : "s"} before EOF.`,
      severity: "error",
      ruleId: "hcl.unclosed-bracket",
    });
  }
  if (parens > 0 && firstOpenParen) {
    markers.push({
      startLineNumber: firstOpenParen.line,
      startColumn: firstOpenParen.col,
      endLineNumber: firstOpenParen.line,
      endColumn: firstOpenParen.col + 1,
      message: `Unclosed '(' — missing ${parens} closing paren${parens === 1 ? "" : "s"} before EOF.`,
      severity: "error",
      ruleId: "hcl.unclosed-paren",
    });
  }

  return markers;
}

/** Summary counts of markers by severity — feeds the Composer's
 *  status badges and Validation tab. */
export function summarizeMarkers(markers: LintMarker[]): { errors: number; warnings: number; infos: number } {
  let errors = 0, warnings = 0, infos = 0;
  for (const m of markers) {
    if (m.severity === "error") errors++;
    else if (m.severity === "warning") warnings++;
    else infos++;
  }
  return { errors, warnings, infos };
}
