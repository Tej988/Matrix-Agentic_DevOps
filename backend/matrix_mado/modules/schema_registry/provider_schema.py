"""Load + slice the vendored Terraform provider schema.

How the schema is generated (one-time per provider version):

    cd <any TF project that uses azurerm>
    terraform init
    terraform providers schema -json > \\
      backend/matrix_mado/data/provider_schemas/azurerm-v4.78.0.json

The resulting JSON is huge (~5 MB for azurerm v4). We don't want to
ship the whole blob to the LLM curator per call — instead we extract
ONLY the section for the requested resource type. azurerm's resource
schemas are ~5-20 KB each; that's the right slice size to prompt with.

The file lookup is deterministic by (provider, provider_version)
because every customer using the same TF + provider version should
share the same curated cache rows.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import structlog

log = structlog.get_logger(__name__)


# Where the vendored JSON files live. Created lazily; the user runs
# the `terraform providers schema -json` command above and drops the
# result in this dir.
_PROVIDER_DATA_DIR = (
    Path(__file__).resolve().parents[3] / "data" / "provider_schemas"
)


def schema_file_for(provider: str, provider_version: str) -> Path:
    """Path where the vendored JSON for this (provider, version) should
    live. Doesn't check existence — that's the caller's job."""
    return _PROVIDER_DATA_DIR / f"{provider}-v{provider_version}.json"


def is_vendored(provider: str, provider_version: str) -> bool:
    return schema_file_for(provider, provider_version).is_file()


def load_provider_schema(provider: str, provider_version: str) -> dict[str, Any]:
    """Load the full vendored JSON.

    Raises FileNotFoundError with a helpful message pointing at the
    command the user needs to run if the file is missing."""
    path = schema_file_for(provider, provider_version)
    if not path.is_file():
        raise FileNotFoundError(
            f"No vendored schema at {path}. Generate one via:\n"
            f"  cd <a-terraform-project-using-{provider}>\n"
            f"  terraform init\n"
            f"  terraform providers schema -json > {path}\n"
            f"Then retry."
        )
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def _walk_resource_schemas(blob: dict[str, Any], provider: str) -> dict[str, Any]:
    """`terraform providers schema -json` nests data in a deterministic
    shape. Pluck out the resource_schemas map for the provider we care
    about.

    Layout:
        {
          "format_version": "1.0",
          "provider_schemas": {
            "registry.terraform.io/hashicorp/azurerm": {
              "provider": {...},
              "resource_schemas": {
                "azurerm_linux_virtual_machine": { "block": { ... } },
                ...
              },
              "data_source_schemas": { ... }
            }
          }
        }
    """
    providers = blob.get("provider_schemas") or {}
    # Match by suffix (.../<provider>) so we accept both
    # "registry.terraform.io/hashicorp/azurerm" and bare keys.
    for key, body in providers.items():
        if key.endswith(f"/{provider}") or key == provider:
            return body.get("resource_schemas") or {}
    raise KeyError(
        f"Provider {provider!r} not found in vendored schema. "
        f"Available providers: {list(providers.keys())}"
    )


def extract_resource_schema(
    blob: dict[str, Any], provider: str, resource_type: str
) -> dict[str, Any]:
    """Slice out just the requested resource's schema section.

    Result is the raw provider schema for that resource (attributes,
    block types, validators, etc.) — what we feed to the LLM curator
    so it produces a UI schema with the right required fields, default
    values, and companion resources."""
    resources = _walk_resource_schemas(blob, provider)
    if resource_type not in resources:
        raise KeyError(
            f"Resource type {resource_type!r} not found in {provider}. "
            f"Hint: did you mean one of "
            f"{[r for r in resources if resource_type.split('_')[0] in r][:5]}?"
        )
    return resources[resource_type]


def required_attributes(resource_schema: dict[str, Any]) -> list[str]:
    """Pull the names of REQUIRED attributes from a sliced resource
    schema. Used by the validator to assert every required attr is
    emitted by the curated schema before we trust it."""
    block = resource_schema.get("block", {})
    out: list[str] = []
    for attr_name, attr_body in (block.get("attributes") or {}).items():
        if attr_body.get("required"):
            out.append(attr_name)
    return out


def required_block_types(resource_schema: dict[str, Any]) -> list[str]:
    """Pull the names of REQUIRED nested block types. Many Azure VMs
    require `os_disk` + `source_image_reference`; these need to surface
    in the curated `block_template`."""
    block = resource_schema.get("block", {})
    out: list[str] = []
    for block_name, block_body in (block.get("block_types") or {}).items():
        if block_body.get("min_items", 0) >= 1:
            out.append(block_name)
    return out
