import { useEffect, useState } from "react";

// Schema overrides client. The backend stores server-side TF patches
// that propagate fixes across deploys — when the IaC fixer detects a
// structural bug pattern, it writes a `SchemaOverride` here, and the
// architecture studio applies the patch at TF-generation time so
// future canvases never hit the same bug.
//
// Used by `terraform-gen.ts` immediately before rendering services.tf:
// fetch every override, build a `resource_type → patch` lookup, and
// inject the patch_text inside each matching resource block.

export type OverrideKind = "augment_block" | "ensure_required_arg" | "post_resource_emit";

export interface SchemaOverride {
  resource_type: string;
  kind: OverrideKind;
  patch_text: string;
  rationale: string;
  source: "iac_fixer" | "manual";
  hint_count: number;
  created_at: string;
  updated_at: string;
}

async function jsonOrEmpty<T>(res: Response, fallback: T): Promise<T> {
  if (!res.ok) return fallback;
  try { return (await res.json()) as T; }
  catch { return fallback; }
}

/** Fetch every override. Returns [] when the backend is unreachable so
 *  TF generation degrades cleanly (overrides are an enhancement, not
 *  a hard dependency — the rendered TF is still produced). */
export async function listSchemaOverrides(): Promise<SchemaOverride[]> {
  try {
    const res = await fetch("/api/schema-overrides", { cache: "no-store" });
    return await jsonOrEmpty<SchemaOverride[]>(res, []);
  } catch {
    return [];
  }
}

/** Build a `resource_type → override` lookup from a list. Convenience
 *  used by terraform-gen.ts. */
export function indexByResourceType(overrides: SchemaOverride[]): Map<string, SchemaOverride> {
  const map = new Map<string, SchemaOverride>();
  for (const o of overrides) map.set(o.resource_type, o);
  return map;
}

/** Apply augment_block overrides to a rendered Terraform string. For
 *  every `resource "<type>" "<name>" { … }` block, if there's a matching
 *  override AND the patch text isn't already present (idempotent),
 *  inject the patch immediately before the closing brace of that block.
 *
 *  Brace matching is lightweight — counts braces from the opening of
 *  the resource block. HCL doesn't have braces inside string literals
 *  in normal use, so this is good enough for the patterns we generate.
 *  When a patch can't be cleanly placed, the original block is left
 *  alone (we never produce broken HCL). */
export function applyOverridesToTf(
  tf: string,
  overridesByType: Map<string, SchemaOverride>,
): string {
  if (overridesByType.size === 0) return tf;

  // Match: resource "<type>" "<name>" {
  const resourceRe = /resource\s+"([a-z0-9_]+)"\s+"([a-zA-Z0-9_-]+)"\s*\{/g;
  const insertions: { at: number; text: string }[] = [];

  let match: RegExpExecArray | null;
  while ((match = resourceRe.exec(tf)) !== null) {
    const resourceType = match[1];
    const override = overridesByType.get(resourceType);
    if (!override || override.kind !== "augment_block") continue;

    // Find the matching closing brace by counting from after the
    // opening brace of this resource block.
    const openBraceIdx = match.index + match[0].length - 1;
    let depth = 1;
    let cursor = openBraceIdx + 1;
    while (cursor < tf.length && depth > 0) {
      const ch = tf[cursor];
      if (ch === "{") depth += 1;
      else if (ch === "}") depth -= 1;
      cursor += 1;
    }
    if (depth !== 0) continue; // unbalanced — skip
    const closeBraceIdx = cursor - 1;

    // Extract the block body for idempotence check.
    const body = tf.slice(openBraceIdx + 1, closeBraceIdx);
    const patchText = override.patch_text.trim();
    if (!patchText) continue;
    // Skip if the patch's leading line already appears in the block —
    // covers the case where a curated schema already emits the fix.
    const firstNonCommentLine = patchText
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith("#"));
    if (firstNonCommentLine && body.includes(firstNonCommentLine)) continue;

    // Indent the patch text two spaces to match resource-body indent.
    const indented = patchText
      .split("\n")
      .map((l) => (l ? "  " + l : l))
      .join("\n");
    const banner = `  # ── matrix schema-override applied (source: ${override.source}, hint_count=${override.hint_count}) ──`;
    insertions.push({
      at: closeBraceIdx,
      text: `\n${banner}\n${indented}\n`,
    });
  }

  if (insertions.length === 0) return tf;

  // Splice in reverse order so the offsets stay valid as we mutate.
  insertions.sort((a, b) => b.at - a.at);
  let patched = tf;
  for (const ins of insertions) {
    patched = patched.slice(0, ins.at) + ins.text + patched.slice(ins.at);
  }
  return patched;
}


/** React hook — fetches overrides on mount + every ~60s. Returns the
 *  list AND an indexed map. Safe for components that re-render often:
 *  the fetch fires once per mount, the cached result is returned on
 *  every subsequent re-render. */
export function useSchemaOverrides(): {
  overrides: SchemaOverride[];
  index: Map<string, SchemaOverride>;
  loading: boolean;
} {
  const [overrides, setOverrides] = useState<SchemaOverride[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let alive = true;
    const fetch1 = async () => {
      const list = await listSchemaOverrides();
      if (alive) {
        setOverrides(list);
        setLoading(false);
      }
    };
    void fetch1();
    // Soft poll every 60s so overrides applied server-side (by the
    // fixer mid-session) propagate without a hard reload.
    const id = setInterval(() => { void fetch1(); }, 60_000);
    return () => { alive = false; clearInterval(id); };
  }, []);
  const index = indexByResourceType(overrides);
  return { overrides, index, loading };
}


/** Convenience for the IaC bundle pipeline: walks every file in the
 *  bundle, applies overrides to anything that looks like Terraform.
 *  Files whose language isn't HCL (READMEs, ARM JSON) are passed
 *  through untouched. */
export interface OverridableFile { path: string; content: string; language?: string }
export function applyOverridesToBundle<F extends OverridableFile>(
  files: F[],
  overridesByType: Map<string, SchemaOverride>,
): F[] {
  if (overridesByType.size === 0) return files;
  return files.map((f) => {
    const looksLikeHcl = f.language === "hcl" || f.path.endsWith(".tf");
    if (!looksLikeHcl) return f;
    const patched = applyOverridesToTf(f.content, overridesByType);
    if (patched === f.content) return f;
    return { ...f, content: patched };
  });
}
