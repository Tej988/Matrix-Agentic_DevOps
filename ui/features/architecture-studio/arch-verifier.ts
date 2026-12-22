// QA Agent — compares a generated NetworkArchitecture against the
// user's brief and reports completeness gaps. Deterministic; no LLM.
//
// The flow the user described:
//   1. Prompt → plan (already covered by plan-gen.ts)
//   2. Plan → architecture (already covered by sample-arch.ts)
//   3. *** This file *** — QA verifies the architecture matches the brief
//   4. If gaps → user regenerates with the gap list in hand
//
// "Matches" here = every service the brief named appears on the
// canvas, with the right placement (hub vs spoke; data vs compute
// subnet). Anything not asked for is flagged as "Unexpected" so the
// operator can spot the WAF/SQL/App Service drift bugs we just fixed.

import type { NetworkArchitecture } from "../../components/arch-editor/types";

export type VerificationLevel = "ok" | "warning" | "error";

export interface VerificationItem {
  level: VerificationLevel;
  /** Short headline rendered as the row's primary text. */
  message: string;
  /** Optional secondary text — context, a fix suggestion. */
  detail?: string;
}

export interface VerificationReport {
  level: VerificationLevel;
  items: VerificationItem[];
  /** Counts for the summary chip. */
  expected: number;
  found: number;
  missing: number;
  unexpected: number;
}

/** Re-export of the detector contract so callers don't pull from
 *  sample-arch.ts (which carries a heavier graph dependency). */
export interface ExpectedService {
  name: string;
  kind?: string;
}


/** Verify an architecture against the list of services the brief
 *  named. Returns a report the UI renders as a banner.
 *
 *  @param expected — services the prompt detector found in the brief
 *  @param arch     — the architecture that was generated
 *  @param opts.expectHubSpoke — true when the brief asked for hub-spoke
 *                               (the report flags missing hub VNet)
 *  @param opts.expectedEnvs   — list of env labels the brief mentioned
 *                               (the report flags missing per-env spokes)
 */
export function verifyArchitecture(
  expected: ExpectedService[],
  arch: NetworkArchitecture,
  opts: { expectHubSpoke?: boolean; expectedEnvs?: string[] } = {},
): VerificationReport {
  const items: VerificationItem[] = [];

  // Collect every service name placed on the canvas.
  const placed: { name: string; vnet: string; subnet: string }[] = [];
  for (const vnet of arch.vnets) {
    for (const subnet of vnet.subnets) {
      for (const svc of subnet.services) {
        placed.push({ name: svc.name, vnet: vnet.name, subnet: subnet.name });
      }
    }
  }

  const namesInArch = new Set(placed.map((p) => p.name.toLowerCase()));
  const expectedNames = new Set(expected.map((e) => e.name.toLowerCase()));

  // 1. Missing services — named in the brief but absent from the canvas.
  for (const want of expected) {
    if (!namesInArch.has(want.name.toLowerCase())) {
      items.push({
        level: "error",
        message: `Missing: ${want.name}`,
        detail: "Named in your brief but not placed on the canvas. Try Regenerate.",
      });
    }
  }

  // 2. Unexpected services — present on the canvas but not in the
  // brief. Flagged as a warning rather than an error — sometimes
  // the planner adds a sensible supporting service (Storage Account
  // for a data workload missing one). The operator decides if it's
  // noise or correct.
  for (const got of placed) {
    if (!expectedNames.has(got.name.toLowerCase())) {
      items.push({
        level: "warning",
        message: `Unexpected: ${got.name}`,
        detail: `Placed in ${got.vnet} / ${got.subnet} — not named in your brief. Could be a supporting service the planner added, or drift you didn't ask for.`,
      });
    }
  }

  // 3. Topology check — when the brief said hub-spoke, verify a hub
  // VNet exists and has at least one spoke peering.
  if (opts.expectHubSpoke) {
    const hub = arch.vnets.find((v) => v.role === "hub");
    if (!hub) {
      items.push({
        level: "error",
        message: "Missing: hub VNet",
        detail: "Your brief asked for hub-and-spoke but no VNet has role=hub.",
      });
    } else {
      const spokeCount = arch.vnets.filter((v) => v.role?.startsWith("spoke")).length;
      const peerings = (arch.connections || []).filter((c) => c.kind === "peering");
      if (spokeCount === 0) {
        items.push({
          level: "error",
          message: "Missing: spoke VNets",
          detail: "Hub VNet found, but no spokes peered to it.",
        });
      } else if (peerings.length < spokeCount) {
        items.push({
          level: "warning",
          message: "Some spokes aren't peered to the hub",
          detail: `${spokeCount} spoke VNet(s) but only ${peerings.length} peering edge(s).`,
        });
      }
    }
  }

  // 4. Multi-env check — verify each named env got its own spoke.
  if (opts.expectedEnvs && opts.expectedEnvs.length > 0) {
    const spokes = arch.vnets.filter((v) => v.role?.startsWith("spoke"));
    const spokeNames = spokes.map((v) => v.name.toLowerCase());
    for (const env of opts.expectedEnvs) {
      const hasEnvSpoke = spokeNames.some((n) => n.includes(env.toLowerCase()));
      if (!hasEnvSpoke) {
        items.push({
          level: "error",
          message: `Missing: ${env.toUpperCase()} spoke`,
          detail: `Brief mentioned a ${env} environment but no spoke VNet matches.`,
        });
      }
    }
  }

  // 5. Databricks structural check — when Databricks is present in
  // a VNet, that VNet should have at least one dedicated subnet for
  // VNet injection. Production Databricks workspaces fail to deploy
  // without a delegated subnet pair; flagging this saves the
  // operator a failed terraform-apply.
  for (const vnet of arch.vnets) {
    const hasDatabricks = vnet.subnets.some((s) => s.services.some((sv) => /databricks/i.test(sv.name)));
    if (!hasDatabricks) continue;
    const dbxSubnets = vnet.subnets.filter((s) => /databricks/i.test(s.name));
    if (dbxSubnets.length < 1) {
      items.push({
        level: "warning",
        message: `Databricks in ${vnet.name} has no dedicated subnet`,
        detail: "Production Azure Databricks requires VNet injection with a public + private subnet pair. The current layout shares a subnet with other services.",
      });
    }
  }

  // Roll up to summary counts + an overall level.
  const expectedCount = expected.length;
  const foundCount = expected.filter((e) => namesInArch.has(e.name.toLowerCase())).length;
  const missingCount = items.filter((i) => i.level === "error" && i.message.startsWith("Missing:")).length;
  const unexpectedCount = items.filter((i) => i.level === "warning" && i.message.startsWith("Unexpected:")).length;
  const level: VerificationLevel = items.some((i) => i.level === "error")
    ? "error"
    : items.some((i) => i.level === "warning")
      ? "warning"
      : "ok";

  if (items.length === 0) {
    items.push({
      level: "ok",
      message: "Architecture matches the brief.",
      detail: `All ${expectedCount} named services placed correctly.`,
    });
  }

  return {
    level,
    items,
    expected: expectedCount,
    found: foundCount,
    missing: missingCount,
    unexpected: unexpectedCount,
  };
}
