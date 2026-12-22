// Right-side panel showing properties of the currently-selected element.
// Edits dispatch a mutator and immediately update the architecture state,
// which triggers the auto-save hook.

import { Trash2 } from "lucide-react";

import {
  CLOUDS, CONNECTION_KINDS, SERVICE_KINDS, SUBNET_PURPOSES, VNET_ROLES,
  removeConnection, removeService, removeSubnet, removeVNet,
  updateConnection, updateService, updateSubnet, updateVNet,
} from "./mutators";
import { CLOUD_LABEL } from "./stencil-catalog";
import type { Cloud, NetworkArchitecture, Selection } from "./types";

type Props = {
  arch: NetworkArchitecture;
  selection: Selection;
  onChange: (next: NetworkArchitecture) => void;
  onClearSelection: () => void;
  /** Required when a name change happens — Selection references VNets/subnets
   *  by name, so a single keystroke into the name field would otherwise leave
   *  Selection pointing at a stale name and the panel would unmount mid-edit.
   *  The parent updates Selection to the new name in the same tick. */
  onSelectionUpdate?: (next: Selection) => void;
};

export function EditPanel({ arch, selection, onChange, onClearSelection, onSelectionUpdate }: Props) {
  if (!selection) {
    return (
      <Empty>
        <p className="text-sm font-medium text-muted-foreground">Nothing selected</p>
        <p className="text-xs text-muted-foreground/80 mt-1">
          Click any VNet, subnet, service, or connection to edit it.
        </p>
      </Empty>
    );
  }

  if (selection.kind === "vnet") {
    const vnet = arch.vnets.find((v) => v.name === selection.vnetName);
    if (!vnet) return <Empty>VNet not found.</Empty>;
    return (
      <Panel
        title={`VNet · ${vnet.name}`}
        onDelete={() => {
          if (confirm(`Delete VNet "${vnet.name}" and its subnets?`)) {
            onChange(removeVNet(arch, vnet.name));
            onClearSelection();
          }
        }}
      >
        <Field label="Cloud">
          <select className={inputCls} value={vnet.cloud ?? "azure"}
            onChange={(e) => onChange(updateVNet(arch, vnet.name, { cloud: e.target.value as Cloud }))}>
            {CLOUDS.map((c) => <option key={c} value={c}>{CLOUD_LABEL[c]}</option>)}
          </select>
        </Field>
        <Field label="Name">
          <input className={inputCls} value={vnet.name}
            onChange={(e) => {
              const newName = e.target.value;
              onChange(updateVNet(arch, vnet.name, { name: newName }));
              // Selection is name-keyed for VNets — without this the next
              // render can't find the VNet and the panel snaps to "not found".
              onSelectionUpdate?.({ kind: "vnet", vnetName: newName });
            }} />
        </Field>
        <Field label="CIDR (e.g. 10.0.0.0/16)">
          <input className={inputCls} value={vnet.cidr}
            onChange={(e) => onChange(updateVNet(arch, vnet.name, { cidr: e.target.value }))} />
        </Field>
        <Field label="Region">
          <input className={inputCls} value={vnet.region}
            onChange={(e) => onChange(updateVNet(arch, vnet.name, { region: e.target.value }))} />
        </Field>
        <Field label="Role">
          <select className={inputCls} value={vnet.role}
            onChange={(e) => onChange(updateVNet(arch, vnet.name, { role: e.target.value as typeof vnet.role }))}>
            {VNET_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </Field>
      </Panel>
    );
  }

  if (selection.kind === "subnet") {
    const vnet = arch.vnets.find((v) => v.name === selection.vnetName);
    const subnet = vnet?.subnets.find((s) => s.name === selection.subnetName);
    if (!vnet || !subnet) return <Empty>Subnet not found.</Empty>;
    return (
      <Panel
        title={`Subnet · ${subnet.name}`}
        subtitle={`in ${vnet.name}`}
        onDelete={() => {
          if (confirm(`Delete subnet "${subnet.name}"?`)) {
            onChange(removeSubnet(arch, vnet.name, subnet.name));
            onClearSelection();
          }
        }}
      >
        <Field label="Name">
          <input className={inputCls} value={subnet.name}
            onChange={(e) => {
              const newName = e.target.value;
              onChange(updateSubnet(arch, vnet.name, subnet.name, { name: newName }));
              // Same name-keyed selection trap as VNet above — keep them aligned.
              onSelectionUpdate?.({ kind: "subnet", vnetName: vnet.name, subnetName: newName });
            }} />
        </Field>
        <Field label="CIDR (e.g. 10.0.1.0/24)">
          <input className={inputCls} value={subnet.cidr}
            onChange={(e) => onChange(updateSubnet(arch, vnet.name, subnet.name, { cidr: e.target.value }))} />
        </Field>
        <Field label="Purpose">
          <select className={inputCls} value={subnet.purpose}
            onChange={(e) => onChange(updateSubnet(arch, vnet.name, subnet.name, { purpose: e.target.value as typeof subnet.purpose }))}>
            {SUBNET_PURPOSES.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </Field>
      </Panel>
    );
  }

  if (selection.kind === "service") {
    const vnet = arch.vnets.find((v) => v.name === selection.vnetName);
    const subnet = vnet?.subnets.find((s) => s.name === selection.subnetName);
    const svc = subnet?.services[selection.serviceIndex];
    if (!vnet || !subnet || !svc) return <Empty>Service not found.</Empty>;
    const args = [vnet.name, subnet.name, selection.serviceIndex] as const;
    return (
      <Panel
        title={`Service · ${svc.name}`}
        subtitle={`in ${vnet.name}/${subnet.name}`}
        onDelete={() => {
          onChange(removeService(arch, vnet.name, subnet.name, selection.serviceIndex));
          onClearSelection();
        }}
      >
        <Field label="Display name">
          <input className={inputCls} value={svc.name}
            onChange={(e) => onChange(updateService(arch, ...args, { name: e.target.value }))} />
          <p className="text-[10px] text-muted-foreground mt-1">
            Use a name from the Azure stencil catalog (e.g. "Azure Data Factory", "AKS").
            Unknown names are flagged by the validator.
          </p>
        </Field>
        <Field label="Kind">
          <select className={inputCls} value={svc.kind}
            onChange={(e) => onChange(updateService(arch, ...args, { kind: e.target.value as typeof svc.kind }))}>
            {SERVICE_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
        </Field>
        <label className="flex items-center gap-2 mt-3 text-xs cursor-pointer">
          <input type="checkbox" checked={svc.private_endpoint}
            onChange={(e) => onChange(updateService(arch, ...args, { private_endpoint: e.target.checked }))} />
          <span>Private Endpoint enabled</span>
        </label>
      </Panel>
    );
  }

  // connection
  const conn = arch.connections[selection.index];
  if (!conn) return <Empty>Connection not found.</Empty>;
  return (
    <Panel
      title={`Connection · ${conn.kind}`}
      subtitle={`${conn.from_vnet} → ${conn.to_vnet}`}
      onDelete={() => {
        onChange(removeConnection(arch, selection.index));
        onClearSelection();
      }}
    >
      <Field label="Kind">
        <select className={inputCls} value={conn.kind}
          onChange={(e) => onChange(updateConnection(arch, selection.index, { kind: e.target.value as typeof conn.kind }))}>
          {CONNECTION_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
        </select>
      </Field>
      <Field label="Description">
        <input className={inputCls} value={conn.description}
          onChange={(e) => onChange(updateConnection(arch, selection.index, { description: e.target.value }))} />
      </Field>
      <Field label="Direction">
        <label className="inline-flex items-center gap-2 text-xs cursor-pointer select-none">
          <input
            type="checkbox"
            checked={!!conn.bidirectional}
            onChange={(e) => onChange(updateConnection(arch, selection.index, { bidirectional: e.target.checked }))}
            className="h-3.5 w-3.5 accent-status-purple"
          />
          Bidirectional (arrows on both ends)
        </label>
      </Field>
    </Panel>
  );
}

const inputCls =
  "w-full px-2 py-1.5 text-xs bg-background border border-border rounded " +
  "focus:outline-none focus:ring-1 focus:ring-primary";

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div className="p-4 text-center text-muted-foreground">{children}</div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="mb-3">
      <label className="block text-[10px] font-semibold text-muted-foreground uppercase tracking-wide mb-1">
        {label}
      </label>
      {children}
    </div>
  );
}

function Panel({
  title, subtitle, onDelete, children,
}: {
  title: string;
  subtitle?: string;
  onDelete?: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="p-3">
      <div className="flex items-start justify-between mb-3 pb-2 border-b border-border">
        <div className="min-w-0">
          <div className="text-sm font-semibold truncate">{title}</div>
          {subtitle && (
            <div className="text-[10px] text-muted-foreground truncate">{subtitle}</div>
          )}
        </div>
        {onDelete && (
          <button
            type="button"
            onClick={onDelete}
            className="shrink-0 p-1 rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10"
            title="Delete"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {children}
    </div>
  );
}
