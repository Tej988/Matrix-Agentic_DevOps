// Real Terraform scanner — runs over the RENDERED HCL strings produced by
// `generateTerraformFiles()`. Complements `scan.ts` (which evaluates the
// architecture object). Where the architecture-pass catches design-time
// issues (no WAF, no monitoring), this pass catches HCL-level issues
// (bad names, public access flags, hardcoded secrets, missing encryption)
// that only exist in the rendered output and would otherwise only surface
// at `terraform apply` time.
//
// Design notes:
//   • One rule = one function over a single file's content + path. The
//     rule returns 0..N findings (each finding carries its line + snippet
//     so the UI can deep-link).
//   • Findings reuse `QualityFinding` so the rest of the module
//     (FindingList, Remediation, severity scoring) doesn't need to know
//     about a second finding type — `file`/`line`/`snippet` are extras.
//   • Patterns aim for ZERO false positives on the bundles WE generate.
//     A real prod scanner (tfsec/Checkov) is the long-term answer; this
//     ships meaningful findings on day one without a backend dep.
import type { TfFile } from "../architecture-studio/terraform-gen";
import type { QualitySeverity, QualityCategory, QualityFinding } from "./rules";

export interface TfFinding extends QualityFinding {
  file: string;
  line: number;     // 1-indexed
  snippet: string;  // the matched line, trimmed
  resource?: string; // resource block name like "azurerm_storage_account.lake"
}

interface TfRule {
  id: string;
  title: string;
  severity: QualitySeverity;
  framework: string;
  rationale: string;
  remediation: string;
  /** Scan a single file. Returns findings (empty = pass for this file). */
  check: (file: TfFile) => Array<{ line: number; snippet: string; resource?: string; extra?: string }>;
}

// ── Helpers ────────────────────────────────────────────────────────────

/** Walk a file line-by-line tracking the nearest enclosing `resource "type" "name"` block. */
function scanLines(file: TfFile, predicate: (line: string, lineNum: number, resource: string | null) => Array<{ snippet: string; extra?: string }> | null) {
  const lines = file.content.split(/\r?\n/);
  const out: Array<{ line: number; snippet: string; resource?: string; extra?: string }> = [];
  let currentResource: string | null = null;
  let depth = 0;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    // Track block open / close depth so currentResource scopes correctly.
    const resOpen = /^\s*resource\s+"([^"]+)"\s+"([^"]+)"\s*\{/.exec(ln);
    if (resOpen) { currentResource = `${resOpen[1]}.${resOpen[2]}`; depth = 1; }
    else if (currentResource) {
      // Crude brace balance — string-aware enough for generated TF.
      const opens = (ln.match(/\{/g) || []).length;
      const closes = (ln.match(/\}/g) || []).length;
      depth += opens - closes;
      if (depth <= 0) { currentResource = null; depth = 0; }
    }

    const hits = predicate(ln, i + 1, currentResource);
    if (hits) {
      for (const h of hits) {
        out.push({ line: i + 1, snippet: h.snippet, resource: currentResource ?? undefined, extra: h.extra });
      }
    }
  }
  return out;
}

/** Extract every `resource "TYPE" "NAME" { ... }` block as `{type, name, startLine, body}`. */
function extractBlocks(file: TfFile): Array<{ type: string; name: string; startLine: number; body: string }> {
  const lines = file.content.split(/\r?\n/);
  const out: Array<{ type: string; name: string; startLine: number; body: string }> = [];
  let inBlock: { type: string; name: string; startLine: number; bodyLines: string[]; depth: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (!inBlock) {
      const m = /^\s*resource\s+"([^"]+)"\s+"([^"]+)"\s*\{/.exec(ln);
      if (m) inBlock = { type: m[1], name: m[2], startLine: i + 1, bodyLines: [], depth: 1 };
    } else {
      const opens = (ln.match(/\{/g) || []).length;
      const closes = (ln.match(/\}/g) || []).length;
      inBlock.depth += opens - closes;
      if (inBlock.depth <= 0) {
        out.push({ type: inBlock.type, name: inBlock.name, startLine: inBlock.startLine, body: inBlock.bodyLines.join("\n") });
        inBlock = null;
      } else {
        inBlock.bodyLines.push(ln);
      }
    }
  }
  return out;
}

// ── Rules ──────────────────────────────────────────────────────────────

export const TF_RULES: TfRule[] = [
  // -- Critical: hardcoded secrets ---------------------------------------
  {
    id: "TF001",
    title: "Plaintext secret literal",
    severity: "critical",
    framework: "CIS · Secrets",
    rationale: "A literal secret in HCL ends up in state, plan output, and version control — game over for that credential.",
    remediation: "Read the value from a Key Vault data source or a sensitive variable bound at apply time.",
    check: (f) => scanLines(f, (ln) => {
      // password / secret / token = "non-empty quoted string" that isn't var./data./local.
      const m = /^\s*(admin_password|password|secret|client_secret|api_key|token|access_key|secret_key)\s*=\s*"([^"$][^"]{4,})"/.exec(ln);
      if (!m) return null;
      // Exclude obvious placeholder vars / interpolations.
      if (/\$\{|\bvar\.|\bdata\.|\blocal\./.test(m[2])) return null;
      return [{ snippet: ln.trim() }];
    }),
  },

  // -- Critical: public network access on data services ------------------
  {
    id: "TF002",
    title: "Public network access enabled on a data service",
    severity: "critical",
    framework: "CIS · Network",
    rationale: "Setting `public_network_access_enabled = true` (or `public_access` / `publicly_accessible`) defeats private endpoint isolation.",
    remediation: "Set the flag to `false` and reach the service through a private endpoint inside the VNet.",
    check: (f) => scanLines(f, (ln, _, res) => {
      // Only flag inside a known data-tier resource type.
      if (!res || !/^(azurerm_storage_account|azurerm_mssql_server|azurerm_cosmosdb_account|azurerm_key_vault|azurerm_postgresql|azurerm_mysql|aws_s3_bucket|aws_rds_cluster|aws_db_instance|google_storage_bucket|google_sql_database_instance)/.test(res)) return null;
      const m = /^\s*(public_network_access_enabled|publicly_accessible|public_access)\s*=\s*true\b/.exec(ln);
      if (!m) return null;
      return [{ snippet: ln.trim() }];
    }),
  },

  // -- High: weak TLS ----------------------------------------------------
  {
    id: "TF003",
    title: "Weak TLS minimum version",
    severity: "high",
    framework: "PCI-DSS · 4.1",
    rationale: "TLS 1.0/1.1 are deprecated and fail most compliance audits.",
    remediation: "Set `min_tls_version = \"TLS1_2\"` (Azure) or equivalent on every endpoint that ships TLS.",
    check: (f) => scanLines(f, (ln) => {
      const m = /min_tls_version\s*=\s*"(TLS1_0|TLS1_1|1\.0|1\.1)"/.exec(ln);
      if (!m) return null;
      return [{ snippet: ln.trim(), extra: m[1] }];
    }),
  },

  // -- High: HTTP allowed (https-only off) -------------------------------
  {
    id: "TF004",
    title: "HTTPS-only traffic not enforced",
    severity: "high",
    framework: "CIS · Data Protection",
    rationale: "Allowing HTTP lets clients downgrade and exposes data in transit.",
    remediation: "Set `enable_https_traffic_only = true` / `https_only = true` / equivalent on the resource.",
    check: (f) => scanLines(f, (ln) => {
      const m = /^\s*(enable_https_traffic_only|https_only|enforce_ssl)\s*=\s*false\b/.exec(ln);
      if (!m) return null;
      return [{ snippet: ln.trim() }];
    }),
  },

  // -- Critical: invalid Azure storage account name ----------------------
  // This catches the exact ADLS-Gen2 bug we hit. Storage accounts need
  // lowercase alphanumeric, 3..24 chars, no hyphens or underscores. The
  // rule looks ONLY at storage_account / data_lake_gen2_filesystem
  // resources because that's where the constraint applies.
  {
    id: "TF005",
    title: "Storage account name violates Azure rules",
    severity: "critical",
    framework: "Azure · Naming",
    rationale: "Storage account names must be 3–24 lowercase alphanumeric characters globally unique; uppercase, hyphens, underscores, or wrong length all cause `terraform apply` to fail.",
    remediation: "Use `substr(replace(lower(\"<base>\"), \"/[^a-z0-9]/\", \"\"), 0, 16)` + a `random_string` suffix.",
    check: (f) => scanLines(f, (ln, _, res) => {
      if (!res || !/^azurerm_storage_account\./.test(res)) return null;
      // Match name = "literal" — skip interpolations (${...}) which are
      // the safe pattern (substr + random suffix).
      const m = /^\s*name\s*=\s*"([^"$]+)"/.exec(ln);
      if (!m) return null;
      const literal = m[1];
      const invalid = literal.length < 3 || literal.length > 24 || !/^[a-z0-9]+$/.test(literal);
      if (!invalid) return null;
      return [{ snippet: ln.trim(), extra: literal }];
    }),
  },

  // -- High: missing encryption block on storage / db --------------------
  {
    id: "TF006",
    title: "Resource missing encryption settings",
    severity: "high",
    framework: "PCI-DSS · 3.4",
    rationale: "Encryption at rest needs to be explicitly enabled (and often CMK-backed) on storage and databases.",
    remediation: "Add an `encryption { ... }` block referencing a Key Vault key, or set `infrastructure_encryption_enabled = true`.",
    check: (f) => {
      const findings: Array<{ line: number; snippet: string; resource?: string; extra?: string }> = [];
      for (const b of extractBlocks(f)) {
        if (!/^(azurerm_storage_account|azurerm_mssql_server|azurerm_postgresql_server|azurerm_cosmosdb_account)$/.test(b.type)) continue;
        const hasEncryptionBlock = /\bencryption\s*\{/.test(b.body) || /\binfrastructure_encryption_enabled\s*=\s*true/.test(b.body) || /\bcustomer_managed_key\s*\{/.test(b.body);
        if (hasEncryptionBlock) continue;
        findings.push({ line: b.startLine, snippet: `resource "${b.type}" "${b.name}"`, resource: `${b.type}.${b.name}` });
      }
      return findings.map((f) => ({ line: f.line, snippet: f.snippet, resource: f.resource }));
    },
  },

  // -- High: SSH/RDP open to the world -----------------------------------
  {
    id: "TF007",
    title: "SSH or RDP open to the public internet",
    severity: "high",
    framework: "CIS · Network",
    rationale: "An NSG/SG rule that permits 22/3389 from 0.0.0.0/0 is a top driver of compromised compute.",
    remediation: "Restrict the source to a bastion subnet CIDR or a corporate IP allow-list; consider Azure Bastion or AWS SSM Session Manager.",
    check: (f) => {
      const findings: Array<{ line: number; snippet: string; resource?: string }> = [];
      for (const b of extractBlocks(f)) {
        if (!/security_rule|security_group_rule|firewall_rule/.test(b.type) && !/network_security_rule/.test(b.type)) continue;
        const dangerousPort = /destination_port_range\s*=\s*"(22|3389|\*|0-65535)"/.test(b.body) || /from_port\s*=\s*(22|3389)/.test(b.body);
        const openSource = /source_address_prefix\s*=\s*"(\*|0\.0\.0\.0\/0|Internet)"/.test(b.body) || /cidr_blocks\s*=\s*\[\s*"0\.0\.0\.0\/0"/.test(b.body);
        if (dangerousPort && openSource) {
          findings.push({ line: b.startLine, snippet: `resource "${b.type}" "${b.name}" — open SSH/RDP`, resource: `${b.type}.${b.name}` });
        }
      }
      return findings;
    },
  },

  // -- Medium: resources without tags ------------------------------------
  {
    id: "TF008",
    title: "Resource missing tags",
    severity: "medium",
    framework: "FinOps · Allocation",
    rationale: "Untagged resources break cost allocation, ownership, and lifecycle automation.",
    remediation: "Add a `tags = { environment = ..., owner = ..., cost_center = ... }` map, or use a provider-level default_tags.",
    check: (f) => {
      const findings: Array<{ line: number; snippet: string; resource?: string }> = [];
      for (const b of extractBlocks(f)) {
        // Skip resource types that don't accept tags.
        if (/_subnet$|_route|_route_table$|_dns_zone$|_private_dns_zone$|_random_|^random_|^tls_|^null_/.test(b.type)) continue;
        if (/^(azurerm_resource_group|azurerm_storage_account|azurerm_mssql_server|azurerm_key_vault|azurerm_virtual_network|aws_s3_bucket|aws_instance|google_storage_bucket|google_compute_instance)$/.test(b.type)) {
          if (!/\btags\s*=/.test(b.body)) {
            findings.push({ line: b.startLine, snippet: `resource "${b.type}" "${b.name}" — no tags block`, resource: `${b.type}.${b.name}` });
          }
        }
      }
      return findings;
    },
  },

  // -- High: wildcard IAM ------------------------------------------------
  {
    id: "TF009",
    title: "Wildcard in IAM policy",
    severity: "high",
    framework: "CIS · Least Privilege",
    rationale: "Wildcards in `actions` or `resources` grant blanket access and break least-privilege.",
    remediation: "Enumerate the specific actions and resource ARNs/IDs the principal actually needs.",
    check: (f) => scanLines(f, (ln) => {
      // actions = ["*"]   resources = ["*"]   role_definition_id = ".../Owner"
      if (/^\s*(actions|resources)\s*=\s*\[\s*"\*"\s*\]/.test(ln)) return [{ snippet: ln.trim() }];
      if (/role_definition_name\s*=\s*"Owner"/.test(ln)) return [{ snippet: ln.trim() }];
      return null;
    }),
  },

  // -- Low: hardcoded subscription / account IDs -------------------------
  {
    id: "TF010",
    title: "Hardcoded cloud account ID",
    severity: "low",
    framework: "Terraform · Portability",
    rationale: "Hardcoding subscription/account IDs makes the module unusable across environments.",
    remediation: "Read the value from `var.subscription_id` / `data.aws_caller_identity.current.account_id`.",
    check: (f) => scanLines(f, (ln) => {
      // Azure sub ID UUID, AWS account ID 12 digits.
      const azure = /["'/]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})["'/]/i.exec(ln);
      if (azure && azure[1] !== "00000000-0000-0000-0000-000000000000") return [{ snippet: ln.trim(), extra: azure[1] }];
      const aws = /\b(account_id|aws_account)\s*=\s*"(\d{12})"/.exec(ln);
      if (aws) return [{ snippet: ln.trim(), extra: aws[2] }];
      return null;
    }),
  },

  // -- Info: provider version not pinned ---------------------------------
  {
    id: "TF011",
    title: "Provider version pinned loosely",
    severity: "info",
    framework: "Terraform · Supply Chain",
    rationale: "`~> 3.0` lets minor versions float; `>= 3.0` lets anything in. Major upgrades can break the plan.",
    remediation: "Pin to a tested minor (e.g. `version = \"3.85.0\"`) and commit `.terraform.lock.hcl`.",
    check: (f) => {
      if (!/required_providers/.test(f.content)) return [];
      return scanLines(f, (ln) => {
        const m = /^\s*version\s*=\s*"(>=\s*\d|~>\s*\d+\.\d*)\s*"/.exec(ln);
        if (!m) return null;
        return [{ snippet: ln.trim(), extra: m[1] }];
      });
    },
  },
];

// ── Driver ─────────────────────────────────────────────────────────────

/** Run every TF rule against every file. Returns flat findings + a pass list. */
export function scanTfFiles(files: TfFile[]): { findings: TfFinding[]; passes: QualityFinding[] } {
  const findings: TfFinding[] = [];
  const seenAsFinding = new Set<string>();
  for (const rule of TF_RULES) {
    let matched = false;
    for (const file of files) {
      // Skip vendored / lock files.
      if (file.path.endsWith(".lock.hcl") || file.path.endsWith(".md")) continue;
      const hits = rule.check(file);
      for (const h of hits) {
        matched = true;
        findings.push({
          ruleId: rule.id,
          title: rule.title,
          category: "iac" as QualityCategory,
          severity: rule.severity,
          framework: rule.framework,
          rationale: rule.rationale,
          remediation: rule.remediation,
          status: "fail",
          file: file.path,
          line: h.line,
          snippet: h.snippet,
          resource: h.resource,
        });
      }
    }
    if (matched) seenAsFinding.add(rule.id);
  }

  // Build a `passes` list — one entry per rule that produced zero findings.
  const passes: QualityFinding[] = TF_RULES.filter((r) => !seenAsFinding.has(r.id)).map((r) => ({
    ruleId: r.id,
    title: r.title,
    category: "iac" as QualityCategory,
    severity: r.severity,
    framework: r.framework,
    rationale: r.rationale,
    remediation: r.remediation,
    status: "pass" as const,
  }));

  return { findings, passes };
}
