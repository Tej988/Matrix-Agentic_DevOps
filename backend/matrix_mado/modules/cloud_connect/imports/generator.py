"""Terraform import bundle generator.

Input: a list of `DiscoveredResource`s the user picked (everything by
default; the UI can narrow). Output: an `ImportBundle` (the same shape
the Composer's staged-bundle store consumes — `IacBundle`-compatible).

Bundle layout:

  main.tf            — top-level wiring + every `import { }` block
                        grouped by module. The recommended modern
                        Terraform path: HCL `import` blocks > the
                        legacy `terraform import` CLI flow.
  versions.tf        — provider pins (azurerm + aws as needed).
  variables.tf       — input variables referenced by the resource
                        stubs (resource_group_name, cluster_role_arn,
                        cluster_subnet_ids, …) so the user can plug
                        them in once instead of editing every file.
  modules/<module>/main.tf — per-module resource stubs (network /
                        compute / data / security). One block per
                        imported resource with a # TODO comment.
  README.md          — the playbook: terraform init → plan → review
                        the diff → terraform apply (or commit + open
                        a PR with the imports.tf).
"""
from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable

from ..schemas import DiscoveredResource, ImportBundle, ImportBundleFile
from . import tf_map


def generate(scan_id: str, resources: Iterable[DiscoveredResource]) -> ImportBundle:
    """Emit the full Terraform bundle for the given resources."""
    by_module: dict[str, list[tuple[DiscoveredResource, tf_map.TfEntry | None]]] = defaultdict(list)
    skipped: list[DiscoveredResource] = []
    clouds: set[str] = set()
    for r in resources:
        if r.kind == "ScanError":
            continue
        entry = tf_map.lookup(r)
        if entry is None:
            skipped.append(r)
            continue
        by_module[entry.module].append((r, entry))
        clouds.add(r.cloud)

    files: list[ImportBundleFile] = []
    files.append(_render_versions(clouds))
    files.append(_render_variables(by_module))
    files.append(_render_main(by_module))
    for mod, items in sorted(by_module.items()):
        files.append(_render_module(mod, items))
    files.append(_render_readme(scan_id, by_module, skipped))

    counted = sum(len(v) for v in by_module.values())
    notes = ""
    if skipped:
        skipped_kinds = sorted({r.kind for r in skipped})
        notes = (
            f"{len(skipped)} resource(s) skipped — not yet mapped to a Terraform type in tf_map.py: "
            f"{', '.join(skipped_kinds[:10])}"
            + (f" (+{len(skipped_kinds) - 10} more)" if len(skipped_kinds) > 10 else "")
            + ". Add the kind to imports/tf_map.py to include them on the next generate."
        )

    return ImportBundle(
        scan_id=scan_id,
        files=files,
        primary="main.tf",
        resource_count=counted,
        notes=notes,
    )


# ── File renderers ─────────────────────────────────────────────────────────
def _render_versions(clouds: set[str]) -> ImportBundleFile:
    required = ["terraform {", '  required_version = ">= 1.5.0"',
                "  required_providers {"]
    if "azure" in clouds:
        required.append('    azurerm = { source = "hashicorp/azurerm", version = "~> 4.0" }')
    if "aws" in clouds:
        required.append('    aws     = { source = "hashicorp/aws",     version = "~> 5.0" }')
    required.append("  }")
    required.append("}")
    required.append("")
    if "azure" in clouds:
        required.extend(['provider "azurerm" {', '  features {}', "}", ""])
    if "aws" in clouds:
        required.extend(['provider "aws" {', '  # configured via env / AWS_PROFILE', "}", ""])
    return ImportBundleFile(path="versions.tf", content="\n".join(required), language="hcl")


def _render_variables(by_module: dict[str, list[tuple[DiscoveredResource, tf_map.TfEntry | None]]]) -> ImportBundleFile:
    """Inputs the resource stubs reference. The generator stays
    conservative — emits only the vars that any included module
    actually needs."""
    needs_azure_rg = any(
        r[0].cloud == "azure"
        for vals in by_module.values() for r in vals
    )
    needs_eks_ctx = any(
        r[0].kind == "aws_eks_cluster"
        for vals in by_module.values() for r in vals
    )
    lines = ["# Inputs referenced by the per-module resource stubs.", ""]
    if needs_azure_rg:
        lines += [
            'variable "resource_group_name" {',
            '  description = "Existing Azure resource group hosting the imported resources."',
            "  type        = string",
            "}",
            "",
        ]
    if needs_eks_ctx:
        lines += [
            'variable "cluster_role_arn" {',
            '  description = "IAM role ARN for the EKS cluster (existing role)."',
            "  type        = string",
            "}",
            'variable "cluster_subnet_ids" {',
            '  description = "Existing subnets the cluster joins."',
            "  type        = list(string)",
            "}",
            "",
        ]
    if len(lines) <= 2:
        # No inputs needed.
        lines = ["# (No external variables needed for this bundle.)"]
    return ImportBundleFile(path="variables.tf", content="\n".join(lines), language="hcl")


def _render_main(by_module: dict[str, list[tuple[DiscoveredResource, tf_map.TfEntry | None]]]) -> ImportBundleFile:
    """Top-level main.tf: every modern `import { to = ..., id = ... }`
    block, grouped by module, plus a one-liner module instantiation
    per included module.

    We emit imports at the top level and resource stubs under
    modules/<module>/ so a `terraform plan` walks the import →
    resource binding in one pass."""
    lines: list[str] = [
        "# Generated by MATRIX — Cloud Connect & Assess",
        "# ",
        "# Modern `import { to = ..., id = ... }` blocks (Terraform 1.5+).",
        "# Each block tells Terraform 'this real-world resource matches the",
        "# resource block at the path on the right'. Run `terraform plan`",
        "# to see the diff between live state and the matching stubs.",
        "",
    ]
    for module, items in sorted(by_module.items()):
        lines.append(f"# ── {module} ──────────────────────────────────────────────────")
        for r, entry in items:
            if entry is None:
                continue
            name = tf_map.safe_name(r.name)
            tf_type = entry.tf_type
            imp_id = entry.import_id(r)
            lines += [
                "import {",
                f"  to = module.{module}.{tf_type}.{name}",
                f'  id = "{imp_id}"',
                "}",
                "",
            ]
    # Module instantiations so the imports above resolve to a real block.
    for module in sorted(by_module.keys()):
        lines += [
            f'module "{module}" {{',
            f'  source = "./modules/{module}"',
            "  resource_group_name = try(var.resource_group_name, null)" if any(
                r[0].cloud == "azure" for r in by_module[module]
            ) else "",
            "}",
            "",
        ]
    return ImportBundleFile(path="main.tf", content="\n".join([ln for ln in lines if ln is not None]), language="hcl")


def _render_module(
    module: str,
    items: list[tuple[DiscoveredResource, tf_map.TfEntry | None]],
) -> ImportBundleFile:
    """Per-module file. Each emitted `resource "..." "..." { ... }`
    block matches the `import {}` block in main.tf by `module.name`."""
    needs_rg = any(r[0].cloud == "azure" for r in items)
    lines: list[str] = [
        f"# modules/{module}/main.tf — generated by MATRIX",
        "# Resource stubs paired 1:1 with the imports in main.tf.",
        "",
    ]
    if needs_rg:
        lines += [
            'variable "resource_group_name" {',
            "  type    = string",
            "  default = null",
            "}",
            "",
        ]
    for r, entry in items:
        if entry is None:
            continue
        name = tf_map.safe_name(r.name)
        body = entry.render_body(r)
        lines += [
            f'resource "{entry.tf_type}" "{name}" {{',
            *body,
            "}",
            "",
        ]
    return ImportBundleFile(path=f"modules/{module}/main.tf", content="\n".join(lines), language="hcl")


def _render_readme(
    scan_id: str,
    by_module: dict[str, list[tuple[DiscoveredResource, tf_map.TfEntry | None]]],
    skipped: list[DiscoveredResource],
) -> ImportBundleFile:
    """The playbook the human reads before running `terraform plan`."""
    counted = sum(len(v) for v in by_module.values())
    lines = [
        "# MATRIX — Terraform import bundle",
        "",
        f"Generated from scan `{scan_id}`. Codifies **{counted} clickops-managed resources**",
        "across the following modules: " + ", ".join(sorted(by_module.keys())) + ".",
        "",
        "## How to use",
        "",
        "1. Drop this bundle next to the rest of your IaC (or in a fresh repo).",
        "2. `terraform init` — pulls the azurerm + aws providers pinned in versions.tf.",
        "3. `terraform plan` — Terraform reads every `import { }` block in main.tf,",
        "   binds it to the matching resource stub under modules/, and prints the",
        "   diff between live state and what the stub describes. **Required.** Most",
        "   stubs intentionally have `# TODO` lines for attributes the scanner",
        "   couldn't read (encryption keys, network references, etc.) — `plan`",
        "   will tell you exactly what's missing.",
        "4. Edit each module's `main.tf` until `terraform plan` shows only the",
        "   import (no drift). Commit the result.",
        "5. **Do not** run `terraform apply` until plan is clean. Apply on a dirty",
        "   plan can recreate / replace live resources.",
        "",
        "## Modern import blocks",
        "",
        "We emit Terraform 1.5+ `import { to = ..., id = ... }` blocks rather than",
        "the legacy `terraform import` CLI command. Benefits: import is code-",
        "reviewable, idempotent, runs through `terraform plan` first, and is",
        "reversible via `terraform plan -generate-config-out`.",
        "",
    ]
    if skipped:
        lines += [
            "## Resources skipped",
            "",
            f"{len(skipped)} discovered resources weren't included because their kinds aren't",
            "in MATRIX's Terraform mapping table yet:",
            "",
        ]
        kind_counts: dict[str, int] = defaultdict(int)
        for r in skipped:
            kind_counts[r.kind] += 1
        for kind, n in sorted(kind_counts.items()):
            lines.append(f"  - `{kind}` × {n}")
        lines += [
            "",
            "Add the kind to `backend/matrix_mado/modules/cloud_connect/imports/tf_map.py`",
            "to include them on the next generate.",
            "",
        ]
    return ImportBundleFile(path="README.md", content="\n".join(lines), language="markdown")
