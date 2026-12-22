// Per-project Cloud Assessment preferences captured at setup. Read
// by the ScansView when it pre-fills the scan-scope picker. Today
// localStorage-only; a follow-up commit moves this to the backend
// when the cloud_assessment_config table lands.
import { useEffect, useState } from "react";

export type ScanScope =
  | "inventory-only"          // read-only inventory; nothing scored
  | "inventory-and-findings"  // inventory + CAF/CIS findings
  | "full-assess";            // inventory + findings + Terraform codify

export interface CloudAssessmentConfig {
  scanScope: ScanScope;
  updatedAt: string;
}

const KEY = "mado.cloud-assessment.config.v1";
type Map = Record<string, CloudAssessmentConfig>;
type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

function readMap(): Map {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Map) : {};
  } catch {
    return {};
  }
}

function writeMap(map: Map): void {
  try { localStorage.setItem(KEY, JSON.stringify(map)); } catch (err) {
    console.error("Failed to persist cloud assessment config:", err);
    return;
  }
  emit();
}

export function getCloudAssessmentConfig(projectId: string): CloudAssessmentConfig | null {
  return readMap()[projectId] ?? null;
}

export function setCloudAssessmentConfig(
  projectId: string,
  scope: ScanScope,
): CloudAssessmentConfig {
  const next: CloudAssessmentConfig = {
    scanScope: scope,
    updatedAt: new Date().toISOString(),
  };
  const map = readMap();
  map[projectId] = next;
  writeMap(map);
  return next;
}

export function useCloudAssessmentConfig(projectId: string | null | undefined): CloudAssessmentConfig | null {
  const [v, setV] = useState<CloudAssessmentConfig | null>(() =>
    projectId ? getCloudAssessmentConfig(projectId) : null,
  );
  useEffect(() => {
    setV(projectId ? getCloudAssessmentConfig(projectId) : null);
    const l = () => setV(projectId ? getCloudAssessmentConfig(projectId) : null);
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, [projectId]);
  return v;
}
