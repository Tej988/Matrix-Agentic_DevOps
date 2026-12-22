// Catalog presentation metadata. Pulled out of the components so the
// drawer + table + tile views can share the same icon/tone source of truth.
import { Boxes, Layers, Plug, Database, Users } from "lucide-react";
import type { EntityKind, Lifecycle } from "./catalog-types";

export const KIND_META: Record<EntityKind, {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = {
  Component: { label: "Component", icon: Boxes },
  System:    { label: "System",    icon: Layers },
  API:       { label: "API",       icon: Plug },
  Resource:  { label: "Resource",  icon: Database },
  Group:     { label: "Group",     icon: Users },
};

export const LIFECYCLE_TONE: Record<Lifecycle, "pass" | "info" | "warning"> = {
  production: "pass",
  experimental: "info",
  deprecated: "warning",
};
