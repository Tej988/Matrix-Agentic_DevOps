// Rename context — G3 #13 plumbing.
//
// Nodes call ``useRename()`` to get a handler that dispatches the
// new name through the right mutator. Avoids prop-drilling
// ``onChange`` + the mutator chain into every node component.
//
// Three rename targets so the consumer doesn't have to switch on
// kind itself:
//   • renameVNet(oldName, newName)
//   • renameSubnet(vnet, oldName, newName)
//   • renameService(vnet, subnet, idx, newName)
//
// The default provider is a no-op so nodes rendered outside the
// editor (e.g. the public SharedArchitectureView) silently ignore
// double-clicks instead of crashing.
import { createContext, useContext, useMemo, type ReactNode } from "react";


export interface RenameContextValue {
  renameVNet: (oldName: string, newName: string) => void;
  renameSubnet: (vnetName: string, oldName: string, newName: string) => void;
  renameService: (vnetName: string, subnetName: string, idx: number, newName: string) => void;
  /** When false, nodes render the label as static text — no edit
   *  affordance. Used by the read-only ``/share`` view. */
  enabled: boolean;
}


const NOOP: RenameContextValue = {
  renameVNet: () => {},
  renameSubnet: () => {},
  renameService: () => {},
  enabled: false,
};


const RenameContext = createContext<RenameContextValue>(NOOP);


export function RenameProvider({
  value, children,
}: { value: RenameContextValue; children: ReactNode }) {
  const memo = useMemo(() => value, [value.renameVNet, value.renameSubnet, value.renameService, value.enabled]); // eslint-disable-line react-hooks/exhaustive-deps
  return <RenameContext.Provider value={memo}>{children}</RenameContext.Provider>;
}


export function useRename(): RenameContextValue {
  return useContext(RenameContext);
}
