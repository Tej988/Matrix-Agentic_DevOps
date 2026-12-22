// Throwaway sanity test — not wired into a runner. Importable from a
// REPL or via `bun ./__sanity_test.ts` to verify the architecture
// diagram generator produces a Mermaid block with at least one node.
// Delete once a real Vitest suite lands.
import { buildSampleArchitecture } from "../architecture-studio/sample-arch";
import { generateArchitectureDiagram } from "./generators";

const sample = buildSampleArchitecture(0);
const md = generateArchitectureDiagram(sample, "azure", "demo", "arch");

const hasMermaid = md.includes("```mermaid");
// A node id in the generated mermaid looks like `svc_<vnet>_<subnet>_<svc>` or
// `vnet_<name>`. Check for at least one of either pattern.
const hasNode = /\b(svc|vnet)_[A-Za-z0-9_]+\b/.test(md);

if (!hasMermaid) throw new Error("missing ```mermaid fence");
if (!hasNode) throw new Error("missing node id");

// eslint-disable-next-line no-console
console.log(`sanity-test: ok — ${md.split("\n").length} lines emitted, mermaid+node assertions pass.`);
