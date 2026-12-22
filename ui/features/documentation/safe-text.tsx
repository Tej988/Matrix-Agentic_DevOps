// Safe text renderer — used at every JSX text position inside the
// Executive Brief where the value comes from data (not a literal).
//
// Motivation: a stale localStorage architecture or an unexpected LLM
// response can hand us `{ text: "..." }` shape objects where the
// schema promised a string. React throws "Objects are not valid as a
// React child" and the whole tree unmounts. This helper:
//
//   • Passes through primitives untouched (string/number/boolean).
//   • Renders null/undefined as empty (React's default for them).
//   • Extracts `text` from `{text: string}` shape objects — the exact
//     shape our recurring bug produces.
//   • JSON-stringifies anything else and logs the culprit + path to
//     the console so we can trace it back to source.
//
// Use it at every `{someVar}` in Brief JSX where `someVar` comes from
// arch / scan / cost / deploy / plan data (i.e. anything mutable).
// Literals like `{`Score ${x}/100`}` don't need wrapping — the
// template literal is already forced to string.

interface TProps {
  v: unknown;
  /** Optional path label — printed in the console warning when v is an
   *  object, so we can trace which JSX site was the leak point. */
  path?: string;
  /** Rendered when v is null/undefined/empty. Defaults to empty. */
  fallback?: string;
}

export function T({ v, path, fallback = "" }: TProps): React.ReactNode {
  if (v == null) return fallback;
  if (typeof v === "string") return v || fallback;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return String(v);
  if (typeof v === "object") {
    // The canonical bug: `{ text: "..." }` shape objects leaking from
    // stale localStorage or unexpected API shapes.
    const asRecord = v as Record<string, unknown>;
    if (typeof asRecord.text === "string") {
      warn(path, v, "extracted .text");
      return asRecord.text;
    }
    // Some LLM responses carry `{ value: "..." }` — same treatment.
    if (typeof asRecord.value === "string") {
      warn(path, v, "extracted .value");
      return asRecord.value;
    }
    // Names + labels commonly appear on domain objects.
    if (typeof asRecord.name === "string") {
      warn(path, v, "extracted .name");
      return asRecord.name;
    }
    if (typeof asRecord.label === "string") {
      warn(path, v, "extracted .label");
      return asRecord.label;
    }
    warn(path, v, "stringify fallback");
    try { return JSON.stringify(v); } catch { return "[unrenderable]"; }
  }
  return String(v);
}

function warn(path: string | undefined, v: unknown, action: string) {
  if (typeof console !== "undefined") {
    console.warn(`[matrix:safe-text] object leaked into JSX at "${path ?? "?"}" (${action}):`, v);
  }
}
