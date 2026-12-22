// Monaco-backed code editor — lazy-loaded so the ~5MB Monaco bundle
// is only pulled in when a user actually opens an editor surface
// (Composer's edit mode). Registers a minimal HCL tokenizer once on
// first mount because Monaco doesn't ship one out of the box.
//
// Public API mirrors CodeViewer (code, language, filename) plus an
// onChange so the editor can be wired into a save flow. Theme tracks
// the document's `class="dark"` so it matches the rest of the app.
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import type * as monaco from "monaco-editor";
import { cn } from "../../lib/utils";

// Lazy import — keeps Monaco out of the main bundle.
const Editor = lazy(() => import("@monaco-editor/react").then((m) => ({ default: m.Editor })));
// DiffEditor is a separate Monaco component bundled by @monaco-editor/react;
// lazy-load it under its own chunk so it only ships when a user actually
// flips a "Diff vs generated" toggle.
const DiffEditor = lazy(() => import("@monaco-editor/react").then((m) => ({ default: m.DiffEditor })));

// Map our `language` field to Monaco language IDs. HCL we register
// ourselves; the rest are built-in.
const LANG_MAP: Record<string, string> = {
  hcl: "hcl",
  terraform: "hcl",
  tf: "hcl",
  json: "json",
  yaml: "yaml",
  yml: "yaml",
  markdown: "markdown",
  md: "markdown",
  shell: "shell",
  bash: "shell",
  plaintext: "plaintext",
};

function resolveLanguage(lang?: string): string {
  if (!lang) return "plaintext";
  return LANG_MAP[lang.toLowerCase()] ?? lang.toLowerCase();
}

let hclRegistered = false;
/** Register a minimal HCL Monarch tokenizer on the supplied monaco instance.
 *  Idempotent — Monaco refuses to overwrite an existing language, and we
 *  keep a module-level guard so subsequent mounts don't re-emit warnings. */
function registerHcl(m: typeof monaco) {
  if (hclRegistered) return;
  if (m.languages.getLanguages().some((l) => l.id === "hcl")) { hclRegistered = true; return; }
  m.languages.register({ id: "hcl", extensions: [".tf", ".tfvars", ".hcl"], aliases: ["Terraform", "HCL", "terraform"] });
  m.languages.setMonarchTokensProvider("hcl", {
    keywords: [
      "resource", "data", "variable", "output", "locals", "module", "provider",
      "terraform", "backend", "required_providers", "required_version", "depends_on",
      "count", "for_each", "lifecycle", "dynamic", "true", "false", "null",
    ],
    operators: ["=", "==", "!=", ">", "<", ">=", "<=", "&&", "||", "!", "?", ":"],
    tokenizer: {
      root: [
        [/#.*$/, "comment"],
        [/\/\/.*$/, "comment"],
        [/\/\*/, "comment", "@comment"],
        [/"([^"\\]|\\.)*$/, "string.invalid"],
        [/"/, "string", "@string"],
        [/\$\{/, { token: "delimiter.curly", next: "@interp" }],
        [/[a-zA-Z_][\w-]*/, { cases: { "@keywords": "keyword", "@default": "identifier" } }],
        [/[{}()[\]]/, "@brackets"],
        [/[<>!=]+|&&|\|\||\?|:/, "operator"],
        [/\d+\.\d+([eE][\-+]?\d+)?/, "number.float"],
        [/\d+/, "number"],
        [/[;,.]/, "delimiter"],
      ],
      string: [
        [/[^\\"$]+/, "string"],
        [/\$\{/, { token: "delimiter.curly", next: "@interp" }],
        [/\\./, "string.escape"],
        [/"/, "string", "@pop"],
      ],
      interp: [
        [/\}/, { token: "delimiter.curly", next: "@pop" }],
        [/[^}]+/, "variable"],
      ],
      comment: [
        [/[^/*]+/, "comment"],
        [/\*\//, "comment", "@pop"],
        [/[/*]/, "comment"],
      ],
    },
  });
  m.languages.setLanguageConfiguration("hcl", {
    comments: { lineComment: "#", blockComment: ["/*", "*/"] },
    brackets: [["{", "}"], ["[", "]"], ["(", ")"]],
    autoClosingPairs: [
      { open: "{", close: "}" }, { open: "[", close: "]" }, { open: "(", close: ")" },
      { open: '"', close: '"', notIn: ["string"] },
    ],
  });
  hclRegistered = true;
}

/** Watch `document.documentElement.classList` for `dark` toggles so the
 *  editor theme tracks the app's theme without us threading a context. */
function useIsDark(): boolean {
  const [dark, setDark] = useState(() =>
    typeof document !== "undefined" && document.documentElement.classList.contains("dark"));
  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    const obs = new MutationObserver(() => setDark(root.classList.contains("dark")));
    obs.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => obs.disconnect();
  }, []);
  return dark;
}

/** Marker shape compatible with Monaco's IMarkerData. Severities use
 *  Monaco's numeric scale: 8 = Error, 4 = Warning, 2 = Info, 1 = Hint.
 *  Owner key namespaces our markers so external sources (Monaco's
 *  built-in JSON / YAML validators) coexist. */
export interface EditorMarker {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
  message: string;
  severity: number;
}

export interface MonacoEditorProps {
  value: string;
  language?: string;
  onChange?: (next: string) => void;
  /** Read-only when omitted. */
  readOnly?: boolean;
  /** Fixed height in pixels. */
  height?: number;
  className?: string;
  /** Min font + dense lines for the IaC use-case (CodeViewer parity). */
  dense?: boolean;
  /** Inline lint markers published via setModelMarkers on every change.
   *  Owner is fixed at "matrix" so we don't collide with Monaco's
   *  built-in language validators. */
  markers?: EditorMarker[];
}

function Fallback({ height }: { height: number }) {
  return (
    <div className="rounded-md border border-border bg-card overflow-hidden flex items-center justify-center text-xs text-muted-foreground" style={{ height }}>
      Loading editor…
    </div>
  );
}

/** Monaco-backed editor. Lazy-loads; suspense fallback fills the same
 *  footprint so the surrounding layout doesn't reflow on mount. */
export function MonacoEditor({ value, language, onChange, readOnly, height = 420, className, dense = true, markers }: MonacoEditorProps) {
  const dark = useIsDark();
  const monacoRef = useRef<typeof monaco | null>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);

  const handleMount: (editor: monaco.editor.IStandaloneCodeEditor, m: typeof monaco) => void = useCallback((editor, m) => {
    monacoRef.current = m;
    editorRef.current = editor;
    registerHcl(m);
  }, []);

  // Publish markers whenever they change. Owner "matrix" namespaces
  // our hint set so Monaco's built-in JSON / YAML validators stay
  // visible alongside.
  useEffect(() => {
    const m = monacoRef.current;
    const ed = editorRef.current;
    if (!m || !ed) return;
    const model = ed.getModel();
    if (!model) return;
    m.editor.setModelMarkers(model, "matrix", markers ?? []);
  }, [markers, value]);

  return (
    <div className={cn("rounded-md border border-border overflow-hidden", className)}>
      <Suspense fallback={<Fallback height={height} />}>
        <Editor
          height={height}
          theme={dark ? "vs-dark" : "vs"}
          language={resolveLanguage(language)}
          value={value}
          onChange={(v) => onChange?.(v ?? "")}
          onMount={handleMount}
          options={{
            readOnly: !!readOnly,
            minimap: { enabled: false },
            fontSize: dense ? 12 : 13,
            lineHeight: dense ? 18 : 20,
            scrollBeyondLastLine: false,
            renderLineHighlight: "line",
            roundedSelection: false,
            tabSize: 2,
            automaticLayout: true,
            scrollbar: { useShadows: false, verticalScrollbarSize: 8, horizontalScrollbarSize: 8 },
            wordWrap: "on",
            padding: { top: 8, bottom: 8 },
            renderWhitespace: "none",
            occurrencesHighlight: "off",
          }}
        />
      </Suspense>
    </div>
  );
}

/** Side-by-side diff view, original (left) vs modified (right). Lazy-
 *  loads Monaco's DiffEditor; same theme tracking + dense font as the
 *  primary editor. Read-only on both sides — callers wire the diff
 *  view as a preview surface, not a merge tool. */
export function MonacoDiffViewer({
  original, modified, language, height = 420, className,
}: {
  original: string;
  modified: string;
  language?: string;
  height?: number;
  className?: string;
}) {
  const dark = useIsDark();
  return (
    <div className={cn("rounded-md border border-border overflow-hidden", className)}>
      <Suspense fallback={<Fallback height={height} />}>
        <DiffEditor
          height={height}
          theme={dark ? "vs-dark" : "vs"}
          language={resolveLanguage(language)}
          original={original}
          modified={modified}
          options={{
            // DiffEditor's options omit a few fields the regular Editor
            // accepts (tabSize, padding) — they're managed by the
            // inner editors instead, so we keep the option bag minimal.
            readOnly: true,
            minimap: { enabled: false },
            fontSize: 12,
            lineHeight: 18,
            renderSideBySide: true,
            scrollBeyondLastLine: false,
            automaticLayout: true,
            scrollbar: { useShadows: false, verticalScrollbarSize: 8, horizontalScrollbarSize: 8 },
            renderWhitespace: "none",
          }}
        />
      </Suspense>
    </div>
  );
}
