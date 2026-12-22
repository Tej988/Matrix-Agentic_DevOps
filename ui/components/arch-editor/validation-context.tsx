// Findings Context — lets node renderers reach into the live
// validation stream without prop-drilling through ``arch-to-flow``'s
// node data shape (which would force every existing call site to
// thread findings through).
//
// ``ArchEditor`` wraps its <ReactFlow> with the provider; node
// components read via the ``useNodeFindings(vnet, subnet?, idx?)``
// hook. When there's no provider above (the legacy pre-sales editor
// for instance, before AS C1 lands), the hook returns an empty array
// so nothing renders — the integration is purely additive.
import { createContext, useContext, useMemo, type ReactNode } from "react";

import {
  findingsForConnection,
  findingsForService,
  findingsForSubnet,
  findingsForVnet,
} from "./useValidationStream";
import type { ValidationFinding } from "./types";


interface FindingsContextValue {
  findings: ValidationFinding[];
}


/** Exported so the BottomPanel's ValidationList can ``useContext``
 *  it directly (A2 close-out). Other consumers should prefer the
 *  per-element hooks below. */
export const FindingsContext = createContext<FindingsContextValue>({ findings: [] });


export function ValidationFindingsProvider({
  findings, children,
}: { findings: ValidationFinding[]; children: ReactNode }) {
  const value = useMemo(() => ({ findings }), [findings]);
  return (
    <FindingsContext.Provider value={value}>
      {children}
    </FindingsContext.Provider>
  );
}


/** Service-node hook — returns the findings (possibly empty) that
 *  target this specific service. The (vnet, subnet, idx) coordinate
 *  matches the backend's ``target.service_index`` field exactly. */
export function useServiceFindings(
  vnetName: string,
  subnetName: string,
  serviceIndex: number,
): ValidationFinding[] {
  const { findings } = useContext(FindingsContext);
  return useMemo(
    () => findingsForService(findings, vnetName, subnetName, serviceIndex),
    [findings, vnetName, subnetName, serviceIndex],
  );
}


export function useVnetFindings(vnetName: string): ValidationFinding[] {
  const { findings } = useContext(FindingsContext);
  return useMemo(() => findingsForVnet(findings, vnetName), [findings, vnetName]);
}


export function useSubnetFindings(
  vnetName: string, subnetName: string,
): ValidationFinding[] {
  const { findings } = useContext(FindingsContext);
  return useMemo(
    () => findingsForSubnet(findings, vnetName, subnetName),
    [findings, vnetName, subnetName],
  );
}


export function useConnectionFindings(index: number): ValidationFinding[] {
  const { findings } = useContext(FindingsContext);
  return useMemo(
    () => findingsForConnection(findings, index),
    [findings, index],
  );
}
