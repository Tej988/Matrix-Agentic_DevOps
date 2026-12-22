// Software Templates — the type contract every template implements.
// Templates are Backstage-style golden-path scaffolders: a parameter
// schema + a `run` function that produces a concrete output (a new
// project, a new architecture, a new service) and tells the UI where
// to navigate next.
//
// The schema is deliberately small. We don't need Backstage's full
// react-jsonschema-form because every parameter type maps cleanly to a
// handful of inputs (text, textarea, select, boolean, cloud), and the
// validator is just "required ? value != null".
import type { ComponentType } from "react";

export type TemplateCategory = "Project" | "Architecture" | "Service" | "Environment";

/** Each parameter renders to one input on the run-template form. */
export type TemplateParameter =
  | { kind: "text"; key: string; label: string; description?: string; required?: boolean; placeholder?: string; default?: string }
  | { kind: "textarea"; key: string; label: string; description?: string; required?: boolean; placeholder?: string; default?: string; rows?: number }
  | { kind: "select"; key: string; label: string; description?: string; required?: boolean; default?: string; options: { value: string; label: string; description?: string }[] }
  | { kind: "boolean"; key: string; label: string; description?: string; default?: boolean }
  | { kind: "cloud"; key: string; label: string; description?: string; default?: "azure" | "aws" | "gcp" };

export type TemplateValues = Record<string, string | boolean | undefined>;

/** Returned by `run` — tells the UI what happened + how to navigate
 *  the user to the output so they can immediately continue work. */
export interface TemplateResult {
  /** Plain-text headline for the success toast / card. */
  message: string;
  /** Optional deep-link to navigate the user to the created artefact. */
  navigateTo?: string;
  /** Optional set-active hint — when the result is an architecture, this
   *  tells the projects store to pin it before navigating. */
  setActive?: { projectId: string; environmentId?: string; architectureId?: string };
}

export interface Template {
  id: string;
  name: string;
  category: TemplateCategory;
  description: string;
  icon: ComponentType<{ className?: string }>;
  /** Free-form tags surfaced in the browse view filter chips. */
  tags: string[];
  /** Function so templates that depend on live project state (e.g. "pick
   *  an existing architecture") re-evaluate their options every time the
   *  run modal opens, not at module-load time. Templates with no dynamic
   *  inputs simply return a constant. */
  parameters: () => TemplateParameter[];
  /** Synchronous so we don't have to deal with mid-form loading states.
   *  Async paths (e.g. AI-assisted templates) will become a Promise in
   *  phase 2 — defer until we have a concrete use-case. */
  run: (values: TemplateValues) => TemplateResult;
}
