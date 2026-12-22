// Pipeline template library — built-in blueprints + user-uploaded pipeline YAML
// templates (persisted in localStorage), so teams can pick-and-choose or bring
// their own. Mirrors the architecture library pattern.
import { useEffect, useState } from "react";
import { TEMPLATES } from "./pipeline-data";

export interface PipelineTemplateItem {
  id: string;
  name: string;
  desc: string;
  tags: string[];
  yaml?: string;     // present for uploaded templates
  builtin: boolean;
  createdAt: string;
}

const LKEY = "mado.pipelineTemplates.v1";
type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

const BUILTIN_ITEMS: PipelineTemplateItem[] = TEMPLATES.map((t) => ({ ...t, builtin: true, createdAt: "" }));

function readUser(): PipelineTemplateItem[] {
  try { const v = JSON.parse(localStorage.getItem(LKEY) ?? "[]"); return Array.isArray(v) ? v : []; }
  catch { return []; }
}
function writeUser(items: PipelineTemplateItem[]) {
  try { localStorage.setItem(LKEY, JSON.stringify(items)); } catch { /* quota */ }
  emit();
}

export function listTemplates(): PipelineTemplateItem[] {
  return [...readUser().sort((a, b) => b.createdAt.localeCompare(a.createdAt)), ...BUILTIN_ITEMS];
}
export function addTemplate(item: { name: string; desc: string; tags: string[]; yaml: string }): void {
  writeUser([{ ...item, id: "ptl_" + Math.random().toString(36).slice(2, 10), builtin: false, createdAt: new Date().toISOString() }, ...readUser()]);
}
export function removeTemplate(id: string): void {
  writeUser(readUser().filter((i) => i.id !== id));
}
export function useTemplates(): PipelineTemplateItem[] {
  const [v, setV] = useState<PipelineTemplateItem[]>(listTemplates);
  useEffect(() => { const l = () => setV(listTemplates()); listeners.add(l); return () => { listeners.delete(l); }; }, []);
  return v;
}
