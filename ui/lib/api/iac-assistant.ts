// Typed client for the IaC Assistant. POSTs to /api/iac-assistant/chat with
// the active bundle + chat history; falls back to a polite offline canned
// response when the backend is unreachable, so the Composer's chat panel is
// always usable even without backend agents wired.
//
// Mirrors lib/api/modernization.ts.
import type { IacFile } from "../../features/architecture-studio/iac-gen";
import type { Cloud, IacFormat } from "../projects";

export interface IacChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface IacEdit {
  file: string;
  rationale: string;
  suggested_content?: string | null;
}

export interface IacChatRequest {
  messages: IacChatMessage[];
  iac_files: IacFile[];
  cloud: Cloud;
  iac_format: IacFormat;
}

export interface IacChatResponse {
  message: string;
  edits: IacEdit[];
  /** Where the response came from — useful for telemetry + UI badge. */
  source: "ai" | "offline";
}

const API_BASE = "/api/iac-assistant";

export async function iacChat(req: Omit<IacChatRequest, "source">): Promise<IacChatResponse> {
  try {
    const res = await fetch(`${API_BASE}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
    });
    if (!res.ok) throw new Error(`iac-assistant/chat → ${res.status}`);
    const payload = await res.json();
    return { message: payload.message ?? "", edits: payload.edits ?? [], source: "ai" };
  } catch {
    return offlineResponse(req);
  }
}

/** Polite, deterministic fallback when the backend is unreachable. Reads the
 *  bundle for low-hanging best-practice gaps and proposes one concrete edit. */
function offlineResponse(req: Omit<IacChatRequest, "source">): IacChatResponse {
  const last = req.messages[req.messages.length - 1]?.content?.trim() ?? "";
  const hints: { file: string; rationale: string; match: RegExp; suggest: string }[] = [
    { file: matchFile(req, /storage_account|s3_bucket|cloud_storage/i), match: /min_tls_version\s*=\s*"TLS1_2"|server_side_encryption|block_public_access/i,
      rationale: "Enable TLS 1.2-only + encryption + block-public-access on storage to meet baseline CAF/CIS controls.",
      suggest: "" },
    { file: matchFile(req, /key_vault/i), match: /purge_protection_enabled\s*=\s*true/i,
      rationale: "Turn on Key Vault purge protection + 90-day soft-delete retention so accidental deletes can't lose secrets.",
      suggest: "" },
    { file: matchFile(req, /kubernetes_cluster|eks_cluster|container_cluster/i), match: /private_cluster_enabled\s*=\s*true|endpoint_private_access\s*=\s*true/i,
      rationale: "Make the Kubernetes control plane private — eliminates public-API exposure and aligns with zero-trust posture.",
      suggest: "" },
  ];
  const edits: IacEdit[] = [];
  for (const h of hints) {
    if (!h.file) continue;
    const fileBlob = req.iac_files.find((f) => f.path === h.file)?.content ?? "";
    if (!h.match.test(fileBlob)) {
      edits.push({ file: h.file, rationale: h.rationale });
      if (edits.length >= 2) break;
    }
  }
  const summary = edits.length === 0
    ? "Your scripts look reasonably hardened. Ask me to refactor a specific resource, improve cost, or tighten security and I'll dig in."
    : `I spotted ${edits.length} best-practice gap${edits.length > 1 ? "s" : ""} worth reviewing.`;
  const message = last
    ? `${summary} (Backend AI assistant is offline — this is a deterministic fallback. Ask me again once \`MADO_LLM_PROVIDER\` is wired.)`
    : "Offline assistant ready. Ask me about your scripts — I'll cite specific files and propose concrete edits.";
  return { message, edits, source: "offline" };
}

function matchFile(req: Omit<IacChatRequest, "source">, re: RegExp): string {
  return req.iac_files.find((f) => re.test(f.content) || re.test(f.path))?.path ?? "";
}
