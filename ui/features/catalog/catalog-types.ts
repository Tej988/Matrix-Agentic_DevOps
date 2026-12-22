// Software Catalog entity model — Backstage-shaped but lighter. Every
// service, system, and API in the platform is reachable from here, with
// owners, lifecycle, and relations. Auto-derived entities come from
// the Architecture Studio (every NetworkService becomes a Component);
// manually registered entities arrive via `catalog-info.yaml` paste
// (B3 phase 2). Shape mirrors the future backend catalog router.

export type EntityKind = "Component" | "System" | "API" | "Resource" | "Group";

/** Component subtype. Service is the common case; library/website
 *  cover the long tail. Resource (databases, queues) is a distinct
 *  kind because it's not the same as a service. */
export type ComponentType = "service" | "website" | "library";

/** Where an entity came from. `derived` is auto-pulled from an
 *  architecture every render; `registered` is a user-pasted
 *  catalog-info.yaml; `discovered` arrives from Modernization. */
export type EntitySource = "derived" | "registered" | "discovered";

export type Lifecycle = "experimental" | "production" | "deprecated";

/** A typed edge to another entity in the catalog. `ref` is the
 *  target's stable ID (e.g. `component:checkout-api`). The render
 *  resolver tolerates broken refs — they show as "unresolved". */
export interface EntityRelation {
  type: "ownedBy" | "partOf" | "dependsOn" | "providesApi" | "consumesApi" | "hasPart";
  ref: string;            // canonical ref: "<kind>:<name>"
  label?: string;         // optional display hint when ref is broken
}

export interface CatalogEntity {
  /** Stable canonical id: `<kind>:<name>` — used for ref resolution. */
  id: string;
  kind: EntityKind;
  /** Human display name (e.g. "payments-api", "Payments Platform"). */
  name: string;
  /** Markdown one-liner shown in tables + entity head. */
  description?: string;
  /** Owner identifier (group name or email). */
  owner?: string;
  /** Domain bucket the entity belongs to (org/business taxonomy). */
  domain?: string;
  /** For Component entities — service / website / library. */
  componentType?: ComponentType;
  /** experimental | production | deprecated. */
  lifecycle?: Lifecycle;
  /** Free-form key/value (e.g. mado/architecture-id, mado/cloud,
   *  backstage.io/source-location). */
  annotations: Record<string, string>;
  /** Tags for filter chips ("payments", "pci", "go", "data-tier"). */
  tags: string[];
  /** Typed edges to other entities. */
  relations: EntityRelation[];
  /** Where this entity came from. */
  source: EntitySource;
  /** ISO timestamp of last update. */
  updatedAt: string;
}

/** Build a stable canonical ref from a kind+name pair. */
export const refOf = (kind: EntityKind, name: string): string =>
  `${kind.toLowerCase()}:${name}`;

/** Parse a canonical ref back into its pieces (best-effort). */
export function parseRef(ref: string): { kind: string; name: string } {
  const [kind, ...rest] = ref.split(":");
  return { kind, name: rest.join(":") };
}
