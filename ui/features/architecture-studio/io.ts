// Download / upload of an architecture as a portable JSON bundle. This is the
// canvas's "save to file / restore from file" — distinct from generated IaC
// (which is one-way export only). A bundle round-trips the full topology plus
// the user's canvas layout so reopening it looks identical.
import type { Cloud, NetworkArchitecture } from "../../components/arch-editor/types";
import type { IacFormat, Project } from "../../lib/projects";

export const ARCH_EXPORT_KIND = "matrix-architecture";

export interface ArchExport {
  kind: typeof ARCH_EXPORT_KIND;
  version: 1;
  exportedAt: string;
  project: { name: string; cloud: Cloud; iacFormat: IacFormat };
  arch: NetworkArchitecture;
  layout?: Record<string, { x: number; y: number }>;
}

export function buildArchExport(
  project: Project,
  arch: NetworkArchitecture,
  layout?: Record<string, { x: number; y: number }>,
): ArchExport {
  return {
    kind: ARCH_EXPORT_KIND,
    version: 1,
    exportedAt: new Date().toISOString(),
    project: { name: project.name, cloud: project.cloud, iacFormat: project.iacFormat ?? "terraform" },
    arch,
    layout,
  };
}

/** Slugify a project name into a safe file stem. */
export function fileStem(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "architecture";
}

/** Trigger a browser download of `content` as `filename`. */
export function downloadText(filename: string, content: string, mime = "application/json") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** Parse + validate an uploaded architecture bundle. Throws on malformed input. */
export function parseArchExport(text: string): ArchExport {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("Not a valid JSON file.");
  }
  const d = data as Partial<ArchExport>;
  if (!d || d.kind !== ARCH_EXPORT_KIND) {
    throw new Error("Not a Matrix architecture export (missing kind marker).");
  }
  if (!d.arch || !Array.isArray((d.arch as NetworkArchitecture).vnets)) {
    throw new Error("Export is missing a valid architecture.");
  }
  return d as ArchExport;
}
