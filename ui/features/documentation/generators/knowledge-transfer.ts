// Knowledge Transfer document — the one-pager a new engineer (or a
// vendor handover) reads to come up to speed. Composes signal from
// the other generators rather than re-deriving it, so the KT and the
// authoritative docs stay aligned.
//
// What it includes:
//   • Project + architecture context (1 paragraph)
//   • Architecture diagram (Mermaid, reused verbatim from a)
//   • Security highlights (top 3 from security-design analysis)
//   • Cost overview placeholder (pointer to FinOps)
//   • Key contacts placeholder
//   • Glossary of Matrix-specific terms

import type { Cloud, NetworkArchitecture } from "../../../components/arch-editor/types";
import { analyzeArchitecture } from "../../architecture-studio/analyze";
import { CLOUD_TERMS, listRegions } from "./cloud-terms";
import { generateArchitectureDiagram } from "./architecture-diagram";

export function generateKnowledgeTransfer(
  arch: NetworkArchitecture,
  cloud: Cloud,
  projectName: string,
  archName: string,
): string {
  const terms = CLOUD_TERMS[cloud];
  const analysis = analyzeArchitecture(arch);
  const regions = listRegions(arch.vnets);
  const out: string[] = [];

  out.push(`# Knowledge Transfer — ${projectName} / ${archName}`);
  out.push("");

  // 1. Context paragraph.
  out.push("## Context");
  out.push("");
  const totalServices = arch.vnets.reduce(
    (sum, v) => sum + v.subnets.reduce((s, sn) => s + sn.services.length, 0),
    0,
  );
  out.push(
    `${projectName} runs on ${terms.displayName} using a ${arch.topology_pattern} topology across ${regions.length} region${regions.length === 1 ? "" : "s"}` +
    `${regions.length ? ` (${regions.join(", ")})` : ""}. ` +
    `The architecture comprises ${arch.vnets.length} ${terms.network.toLowerCase()}${arch.vnets.length === 1 ? "" : "s"} hosting ${totalServices} service${totalServices === 1 ? "" : "s"}, ` +
    `governed end-to-end by Matrix: Code Quality scans the IaC, Approval Inbox gates every cloud-mutating action, and Operations owns day-2 incident response. ` +
    `The current security posture scores ${analysis.securityScore}/100 with DR readiness assessed as ${analysis.drReadiness}.`,
  );
  out.push("");

  // 2. Architecture diagram — reuse the same generator so the KT and
  // the standalone diagram doc never drift.
  out.push("## Architecture diagram");
  out.push("");
  out.push(generateArchitectureDiagram(arch, cloud, projectName, archName));

  // 3. Security highlights — top 3 findings sorted by severity
  // (analysis already sorts them this way).
  const top3 = analysis.findings.slice(0, 3);
  out.push("## Security highlights");
  out.push("");
  if (top3.length === 0) {
    out.push("- No deterministic findings. See the Security Design document for the full posture review.");
  } else {
    for (const f of top3) {
      out.push(`- **${f.severity.toUpperCase()}** — ${f.message} _(${f.framework})_`);
    }
  }
  out.push("");
  out.push(`See \`security-design.md\` in this pack for the complete posture report.`);
  out.push("");

  // 4. Cost overview placeholder.
  out.push("## Cost overview");
  out.push("");
  out.push(`Estimated monthly cost: **$${analysis.monthlyUsd.toLocaleString()}**.`);
  out.push("");
  out.push(`This is a deterministic estimate from the per-service SKU pricing table. The Cost & FinOps module owns the live spend view, budget alerts, and right-sizing recommendations.`);
  out.push("");

  // 5. Key contacts placeholder.
  out.push("## Key contacts");
  out.push("");
  out.push(`| Role | Person | Channel |`);
  out.push(`|---|---|---|`);
  out.push(`| Architecture owner | _(placeholder)_ | _(placeholder)_ |`);
  out.push(`| Platform / SRE | _(placeholder)_ | _(placeholder)_ |`);
  out.push(`| Security reviewer | _(placeholder)_ | _(placeholder)_ |`);
  out.push(`| Finance / FinOps | _(placeholder)_ | _(placeholder)_ |`);
  out.push("");

  // 6. Glossary — Matrix-specific terms (not generic cloud jargon).
  out.push("## Glossary — Matrix terms");
  out.push("");
  out.push(`- **Approval Inbox.** The HITL queue every cloud-mutating agent action lands in. Approve / Deny / Timeout per ADR-002.`);
  out.push(`- **Architecture Studio.** The drag-drop multi-cloud canvas where this architecture was authored. Drives the Terraform generation.`);
  out.push(`- **Code Quality.** The unified IaC + Terraform-string + CI/CD scanner. Score is the gate for the Deploy hand-off.`);
  out.push(`- **Deploy Report.** The auto-generated per-deploy document. One per attempt, pinned to the architecture and the approval that fired it.`);
  out.push(`- **Infra Agent.** The agent that executes \`terraform apply\` after an Approval Inbox decision. Runs in a sandboxed worker; emits structured logs back to Deployments.`);
  out.push(`- **Policy Studio.** Stage 4 — where compliance initiatives (SOC 2, PCI-DSS, …) are assigned. The Security Design document references the initiative by name.`);
  out.push(`- **Matrix AI.** Global bottom-right launcher — RAG over the project's own docs + the Matrix knowledge base. Not a sidebar entry; not a chatbot.`);
  out.push("");

  return out.join("\n");
}
