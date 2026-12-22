// Per-resource configuration form (shown when a service node is selected).
// Mirrors the Brainboard resource form: a Form/Code toggle, Metadata (resource
// name + the Terraform resource type it maps to), and grouped parameters with
// required markers, best-practice badges, and help. Every edit flows through the
// updateService mutator into the architecture; the Code tab renders the exact
// best-practice Terraform that will be generated from the current inputs.
import { useMemo, useState } from "react";
import { Trash2, FileCode2, SlidersHorizontal, AlertCircle, ShieldCheck, ArrowRight, ArrowLeft, Network, MessageSquare } from "lucide-react";
import { removeService, updateService } from "./mutators";
import {
  resolveSchema, defaultConfig, missingRequired, tfResourceBlock, tfSlug,
  type SchemaField, type TfContext,
} from "../../features/architecture-studio/resource-schemas";
import { buildGraph, dependencies, dependents } from "../../features/architecture-studio/graph";
import type { Cloud, ConfigValue, NetworkArchitecture, Selection } from "./types";

type ServiceSel = Extract<Selection, { kind: "service" }>;

export function ResourceForm({ arch, selection, cloud, onChange, onClearSelection }: {
  arch: NetworkArchitecture;
  selection: ServiceSel;
  cloud: Cloud;
  onChange: (next: NetworkArchitecture) => void;
  onClearSelection: () => void;
}) {
  const [tab, setTab] = useState<"form" | "code">("form");
  const vnet = arch.vnets.find((v) => v.name === selection.vnetName);
  const subnet = vnet?.subnets.find((s) => s.name === selection.subnetName);
  const svc = subnet?.services[selection.serviceIndex];

  const resolvedCloud: Cloud = vnet?.cloud ?? cloud;
  const schema = useMemo(() => (svc ? resolveSchema(svc, resolvedCloud) : null), [svc, resolvedCloud]);

  if (!vnet || !subnet || !svc || !schema) {
    return <div className="p-4 text-center text-sm text-muted-foreground">Service not found.</div>;
  }

  const args = [vnet.name, subnet.name, selection.serviceIndex] as const;
  const cfg: Record<string, ConfigValue> = { ...defaultConfig(schema), ...(svc.config ?? {}) };
  const missing = missingRequired(schema, cfg);

  const setField = (id: string, value: ConfigValue) =>
    onChange(updateService(arch, ...args, { tfType: schema.tfType, config: { ...(svc.config ?? {}), [id]: value } }));

  const ctx: TfContext = {
    cloud: resolvedCloud,
    resourceName: tfSlug(`${vnet.name}_${svc.name}`),
    displayName: svc.name,
    vnetName: vnet.name,
    subnetName: subnet.name,
    subnetPurpose: subnet.purpose,
  };

  // A3 — inferred dependency graph (see features/architecture-studio/graph.ts).
  const graph = useMemo(() => buildGraph(arch), [arch]);
  const nodeId = `svc::${vnet.name}::${subnet.name}::${selection.serviceIndex}`;
  const deps = useMemo(() => dependencies(graph, nodeId), [graph, nodeId]);
  const reverseDeps = useMemo(() => dependents(graph, nodeId), [graph, nodeId]);

  // Group fields by their `group`, preserving first-seen order.
  // Respects each field's `showIf` predicate so branchy schemas (like
  // VM's SSH-vs-Password auth) only render the fields that apply to
  // the currently selected branch.
  const groups: { name: string; fields: SchemaField[] }[] = [];
  for (const f of schema.fields) {
    if (f.showIf && !f.showIf(cfg)) continue;
    const g = f.group ?? "Parameters";
    let bucket = groups.find((x) => x.name === g);
    if (!bucket) { bucket = { name: g, fields: [] }; groups.push(bucket); }
    bucket.fields.push(f);
  }

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="px-3 py-3 border-b border-border shrink-0">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="text-sm font-semibold truncate">{svc.name}</div>
            <div className="text-[10px] text-muted-foreground truncate">{vnet.name} / {subnet.name}</div>
          </div>
          <div className="flex items-center gap-0.5 shrink-0">
            {/* Open per-node comments thread. Same event the canvas
                badge dispatches; works whether or not the node has
                comments yet (lets the user start the first one). */}
            <button
              onClick={() => window.dispatchEvent(new CustomEvent("matrix:open-arch-comments", { detail: { serviceName: svc.name } }))}
              className="p-1 rounded text-muted-foreground hover:text-status-purple hover:bg-status-purple/10"
              title="Open comments thread for this resource"
            >
              <MessageSquare className="h-3.5 w-3.5" />
            </button>
            <button onClick={() => { onChange(removeService(arch, ...args)); onClearSelection(); }}
              className="p-1 rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10" title="Delete resource">
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
        {/* Form / Code toggle */}
        <div className="mt-2 inline-flex items-center rounded-md border border-border overflow-hidden text-[11px]">
          <button onClick={() => setTab("form")} className={`flex items-center gap-1 px-2.5 py-1 ${tab === "form" ? "bg-secondary text-foreground font-medium" : "text-muted-foreground hover:text-foreground"}`}>
            <SlidersHorizontal className="h-3 w-3" /> Form
          </button>
          <button onClick={() => setTab("code")} className={`flex items-center gap-1 px-2.5 py-1 border-l border-border ${tab === "code" ? "bg-secondary text-foreground font-medium" : "text-muted-foreground hover:text-foreground"}`}>
            <FileCode2 className="h-3 w-3" /> Code
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto">
        {tab === "form" ? (
          <div className="p-3">
            {/* Metadata */}
            <Section title="Metadata">
              <FieldRow label="Resource name" required>
                <input className={inputCls} value={svc.name}
                  onChange={(e) => onChange(updateService(arch, ...args, { name: e.target.value }))} />
              </FieldRow>
              <div className="flex items-center gap-2 mb-2">
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-status-purple/10 text-status-purple truncate">{schema.tfType}</span>
                <span className="text-[10px] text-muted-foreground truncate">{schema.doc}</span>
              </div>
              <FieldRow label="File name">
                <input className={`${inputCls} text-muted-foreground`} value="services.tf" readOnly />
              </FieldRow>
            </Section>

            {/* Validation banner */}
            {missing.length > 0 && (
              <div className="flex items-start gap-1.5 rounded-md border border-status-warning/40 bg-status-warning/10 px-2.5 py-1.5 text-[11px] text-status-warning mb-3">
                <AlertCircle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                <span>Provide {missing.map((m) => <b key={m.id}>{m.label}</b>).reduce((a, b) => <>{a}, {b}</>)} to generate valid Terraform.</span>
              </div>
            )}

            {/* Parameter groups */}
            {groups.map((g) => (
              <Section key={g.name} title={g.name}>
                {g.fields.map((f) => (
                  <FieldRow key={f.id} label={f.label} required={f.required} bestPractice={f.bestPractice} help={f.help}>
                    <FieldInput field={f} value={cfg[f.id]} onChange={(v) => setField(f.id, v)} />
                  </FieldRow>
                ))}
              </Section>
            ))}

            {/* Dependencies (A3) — inferred from kind + locality. Selecting this
                service also dims everything outside its blast radius on the canvas. */}
            {(deps.length > 0 || reverseDeps.length > 0) && (
              <Section title="Dependencies">
                {deps.length > 0 && (
                  <DepList label="Depends on" icon={ArrowRight} items={deps} />
                )}
                {reverseDeps.length > 0 && (
                  <DepList label="Depended on by" icon={ArrowLeft} items={reverseDeps} />
                )}
                <p className="text-[10px] text-muted-foreground mt-1">Edges inferred from service kinds + same-VNet locality. Verify against runtime traces.</p>
              </Section>
            )}

            {/* Appearance — per-node visual override. Visual-only;
                doesn't affect IaC generation or the catalog. Teams use
                this for ad-hoc colour coding ("all prod nodes green",
                "DR-only flagged") that the per-kind defaults can't
                express. */}
            <Section title="Appearance">
              <FieldRow label="Tint" help="Override the default per-kind colour. Hex codes (#3b82f6) also work.">
                <TintPicker
                  value={svc.appearance?.tint}
                  onChange={(tint) =>
                    onChange(updateService(arch, ...args, {
                      appearance: { ...(svc.appearance ?? {}), tint: tint || undefined },
                    }))
                  }
                />
              </FieldRow>
              <FieldRow label="Custom badge" help="Short tag chip shown on the node (max 10 chars). e.g. PCI, HOT, DR.">
                <input
                  className={inputCls}
                  value={svc.appearance?.badge ?? ""}
                  maxLength={10}
                  placeholder="PCI"
                  onChange={(e) =>
                    onChange(updateService(arch, ...args, {
                      appearance: { ...(svc.appearance ?? {}), badge: e.target.value || undefined },
                    }))
                  }
                />
              </FieldRow>
            </Section>
          </div>
        ) : (
          <pre className="p-3 text-[11px] font-mono leading-relaxed whitespace-pre-wrap break-words text-foreground">{tfResourceBlock(svc, ctx)}</pre>
        )}
      </div>
    </div>
  );
}

const inputCls =
  "w-full px-2 py-1.5 text-xs bg-background border border-border rounded focus:outline-none focus:ring-1 focus:ring-primary";

function FieldInput({ field, value, onChange }: { field: SchemaField; value: ConfigValue | undefined; onChange: (v: ConfigValue) => void }) {
  if (field.type === "boolean") {
    return (
      <label className="flex items-center gap-2 text-xs cursor-pointer py-1">
        <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} />
        <span className="text-muted-foreground">{value ? "Enabled" : "Disabled"}</span>
      </label>
    );
  }
  if (field.type === "select") {
    return (
      <select className={inputCls} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)}>
        {field.options?.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  }
  if (field.type === "number") {
    return <input type="number" className={inputCls} value={value === undefined ? "" : Number(value)} placeholder="Type a value" onChange={(e) => onChange(e.target.value === "" ? "" : Number(e.target.value))} />;
  }
  if (field.type === "password") {
    return <input type="password" className={inputCls} value={String(value ?? "")} placeholder="Enter password" autoComplete="new-password" onChange={(e) => onChange(e.target.value)} />;
  }
  if (field.type === "multiselect") {
    // Chip-style multi-picker. Value is a comma-separated string so it
    // round-trips cleanly through ConfigValue (string|number|boolean).
    const picked = new Set(
      String(value ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    );
    const toggle = (opt: string) => {
      if (picked.has(opt)) picked.delete(opt);
      else picked.add(opt);
      onChange(Array.from(picked).join(","));
    };
    return (
      <div className="flex flex-wrap gap-1.5">
        {field.options?.map((o) => {
          const on = picked.has(o);
          return (
            <button
              key={o}
              type="button"
              onClick={() => toggle(o)}
              className={`text-[11px] px-2 py-1 rounded-full border transition-colors ${
                on
                  ? "border-status-purple/50 bg-status-purple/12 text-status-purple font-semibold"
                  : "border-border bg-background text-muted-foreground hover:text-foreground hover:border-status-purple/30"
              }`}
              title={on ? `${o} — click to remove` : `${o} — click to add`}
            >
              {on ? "✓ " : ""}{o}
            </button>
          );
        })}
        {picked.size === 0 && (
          <span className="text-[11px] text-muted-foreground italic px-1">none selected</span>
        )}
      </div>
    );
  }
  return <input className={inputCls} value={String(value ?? "")} placeholder="Type a value" onChange={(e) => onChange(e.target.value)} />;
}

/** Small horizontal swatch row that picks a named tint or accepts a
 *  hex string. Mirrors the resolveTint() palette in ServiceNode so
 *  the canvas preview matches the picker. */
function TintPicker({ value, onChange }: { value: string | undefined; onChange: (next: string) => void }) {
  const named: { id: string; label: string; bg: string; fg: string }[] = [
    { id: "",       label: "Default", bg: "rgba(241,245,249,0.85)", fg: "#475569" },
    { id: "purple", label: "Purple",  bg: "rgba(237,233,254,0.85)", fg: "#6d28d9" },
    { id: "blue",   label: "Blue",    bg: "rgba(219,234,254,0.85)", fg: "#1d4ed8" },
    { id: "green",  label: "Green",   bg: "rgba(220,252,231,0.85)", fg: "#15803d" },
    { id: "amber",  label: "Amber",   bg: "rgba(254,243,199,0.85)", fg: "#a16207" },
    { id: "red",    label: "Red",     bg: "rgba(254,226,226,0.85)", fg: "#b91c1c" },
    { id: "pink",   label: "Pink",    bg: "rgba(252,231,243,0.85)", fg: "#be185d" },
    { id: "slate",  label: "Slate",   bg: "rgba(241,245,249,0.85)", fg: "#475569" },
  ];
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1">
        {named.map((n) => {
          const active = (value ?? "") === n.id;
          return (
            <button
              key={n.id || "default"}
              type="button"
              onClick={() => onChange(n.id)}
              title={n.label}
              className={`h-6 w-6 rounded-full border-2 transition-colors ${active ? "border-foreground" : "border-border hover:border-foreground/40"}`}
              style={{ background: n.bg, color: n.fg }}
            >
              <span className="sr-only">{n.label}</span>
            </button>
          );
        })}
      </div>
      <input
        type="text"
        className={inputCls}
        placeholder="or enter a hex (e.g. #3b82f6)"
        value={value && !named.some((n) => n.id === value) ? value : ""}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mb-4">
      <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-2">{title}</div>
      {children}
    </div>
  );
}

function FieldRow({ label, required, bestPractice, help, children }: {
  label: string; required?: boolean; bestPractice?: boolean; help?: string; children: React.ReactNode;
}) {
  return (
    <div className="mb-3">
      <div className="flex items-center gap-1.5 mb-1">
        {required && <span className="h-1.5 w-1.5 rounded-full bg-status-purple shrink-0" title="Required" />}
        <label className="text-[11px] font-medium">{label}</label>
        {bestPractice && (
          <span className="inline-flex items-center gap-0.5 text-[9px] uppercase tracking-wider text-status-pass" title="Best-practice default">
            <ShieldCheck className="h-2.5 w-2.5" /> rec
          </span>
        )}
      </div>
      {children}
      {help && <p className="text-[10px] text-muted-foreground mt-1">{help}</p>}
    </div>
  );
}

function DepList({ label, icon: Icon, items }: {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  items: { id: string; serviceName: string; kind: string; vnetName: string; subnetName: string }[];
}) {
  return (
    <div className="mb-2">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1 flex items-center gap-1">
        <Icon className="h-3 w-3" /> {label}
      </div>
      <ul className="space-y-1">
        {items.map((it) => (
          <li key={it.id} className="flex items-center gap-1.5 text-[11px] rounded border border-border bg-background px-2 py-1">
            <Network className="h-3 w-3 text-muted-foreground shrink-0" />
            <span className="truncate flex-1">{it.serviceName}</span>
            <span className="text-[9px] uppercase tracking-wider text-muted-foreground">{it.kind}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
