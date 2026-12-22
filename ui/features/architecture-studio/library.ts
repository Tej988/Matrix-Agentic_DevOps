// Architecture library — a pick-and-choose catalog of reusable architectures.
// Ships built-in reference templates (generated deterministically) and lets users
// upload their own (persisted in localStorage). Selecting one loads it onto the
// canvas; uploads come from the same .matrix.json export format (io.ts).
import { useEffect, useState } from "react";
import type { Cloud, NetworkArchitecture } from "../../components/arch-editor/types";
import type { CanvasAnnotation } from "../../lib/projects";
import { buildProjectArchitecture } from "./sample-arch";

export interface LibraryItem {
  id: string;
  name: string;
  description: string;
  cloud: Cloud;
  arch: NetworkArchitecture;
  layout?: Record<string, { x: number; y: number }>;
  annotations?: CanvasAnnotation[];
  builtin: boolean;
  createdAt: string;
}

const LKEY = "mado.archLibrary.v1";
type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

const BUILTIN_SPECS: { id: string; name: string; description: string; cloud: Cloud; prompt: string }[] = [
  { id: "blt_aks", name: "Azure Kubernetes Platform", description: "AKS + WAF + private data tier + observability", cloud: "azure", prompt: "Production Kubernetes platform with ingress WAF, autoscaling, private data tier, key vault, and observability." },
  { id: "blt_bank", name: "Banking Landing Zone (Azure)", description: "PCI-DSS · private endpoints · multi-region DR", cloud: "azure", prompt: "PCI-compliant landing zone with Kubernetes, WAF, private endpoints, multi-region DR, key vault, and CI/CD." },
  { id: "blt_data", name: "Azure Data Lakehouse", description: "ADLS + Databricks + ADF · medallion", cloud: "azure", prompt: "Data platform / lakehouse with ADLS Gen2, Azure Databricks, Data Factory ingestion, analytics, and private networking." },
  { id: "blt_ai", name: "Azure AI Inference", description: "Azure OpenAI + GPU compute + data lake", cloud: "azure", prompt: "AI inference platform with Azure OpenAI, GPU compute, model endpoints, private networking, and a data lake." },
  { id: "blt_eks", name: "AWS EKS Platform", description: "EKS + ALB/WAF + RDS + CloudWatch", cloud: "aws", prompt: "Production EKS platform on AWS with ALB and WAF, autoscaling, private RDS, KMS, and CloudWatch observability." },
  { id: "blt_gke", name: "GCP GKE Platform", description: "GKE + Cloud Armor + Cloud SQL + monitoring", cloud: "gcp", prompt: "Production GKE platform on GCP with Cloud Load Balancing + Cloud Armor, private Cloud SQL, Cloud KMS, and Cloud Monitoring." },
];

// Built once (deterministic) so list refs are stable.
const BUILTIN_ITEMS: LibraryItem[] = BUILTIN_SPECS.map((b) => ({
  id: b.id, name: b.name, description: b.description, cloud: b.cloud,
  arch: buildProjectArchitecture(b.cloud, b.prompt), builtin: true, createdAt: "",
}));

function readUser(): LibraryItem[] {
  try { const v = JSON.parse(localStorage.getItem(LKEY) ?? "[]"); return Array.isArray(v) ? v : []; }
  catch { return []; }
}
function writeUser(items: LibraryItem[]) {
  try { localStorage.setItem(LKEY, JSON.stringify(items)); } catch { /* quota */ }
  emit();
}

export function listLibrary(): LibraryItem[] {
  return [...readUser().sort((a, b) => b.createdAt.localeCompare(a.createdAt)), ...BUILTIN_ITEMS];
}

export function addToLibrary(item: Omit<LibraryItem, "id" | "builtin" | "createdAt">): LibraryItem {
  const full: LibraryItem = { ...item, id: "lib_" + Math.random().toString(36).slice(2, 10), builtin: false, createdAt: new Date().toISOString() };
  writeUser([full, ...readUser()]);
  return full;
}

export function removeFromLibrary(id: string): void {
  writeUser(readUser().filter((i) => i.id !== id));
}

export function useLibrary(): LibraryItem[] {
  const [v, setV] = useState<LibraryItem[]>(listLibrary);
  useEffect(() => {
    const l = () => setV(listLibrary());
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  return v;
}
