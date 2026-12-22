"""Multi-cloud stencil catalog — single source of truth for service icons.

Loaded once from `azure_stencils.yaml`, `aws_stencils.yaml`, `gcp_stencils.yaml`
at import time. Each entry carries a `cloud` field so the validator can
distinguish (e.g.) Azure `vpc` (which doesn't exist) from AWS `vpc`.

Used in three places:
1. Validator (`agents/network.py::validate_network`) — reject unknown names.
2. Drawio emitter (`agents/network.py::to_drawio_xml`) — pick the shape.
3. Network agent prompt (`prompts/network.md`) — splice `catalog_for_prompt()`.
"""
from __future__ import annotations

import re
from functools import cache
from pathlib import Path
from typing import Literal

import yaml
from pydantic import BaseModel

ServiceKind = Literal[
    "compute", "data", "storage", "security", "network", "ai", "integration", "monitoring"
]
SubnetPurpose = Literal[
    "app", "data", "private-endpoint", "firewall", "gateway", "ai-foundry", "shared", "management"
]
Cloud = Literal["azure", "aws", "gcp"]

_HERE = Path(__file__).parent
_CATALOG_FILES: dict[Cloud, Path] = {
    "azure": _HERE / "azure_stencils.yaml",
    "aws":   _HERE / "aws_stencils.yaml",
    "gcp":   _HERE / "gcp_stencils.yaml",
}


class StencilDef(BaseModel):
    """One service entry from the catalog."""

    key: str
    cloud: Cloud
    display: str
    aliases: tuple[str, ...]
    shape: str
    kind: ServiceKind
    default_subnet_purpose: SubnetPurpose


def _normalize(name: str) -> str:
    """Lowercase, collapse whitespace, drop non-alphanumeric. Used for matching."""
    return re.sub(r"[^a-z0-9]+", "", name.lower())


@cache
def load_catalog() -> dict[str, StencilDef]:
    """Parse all per-cloud YAMLs once; return key → StencilDef.

    Keys are unique across clouds in our catalogs (azure uses `app_service`,
    aws uses `ec2`, etc.). If a future addition collides, the later cloud
    silently overwrites the earlier — review collisions during PR.
    """
    out: dict[str, StencilDef] = {}
    for cloud, path in _CATALOG_FILES.items():
        if not path.exists():
            continue
        raw = yaml.safe_load(path.read_text(encoding="utf-8"))
        for key, entry in raw["services"].items():
            out[key] = StencilDef(
                key=key,
                cloud=cloud,
                display=entry["display"],
                aliases=tuple(entry.get("aliases", [])),
                shape=entry["shape"],
                kind=entry["kind"],
                default_subnet_purpose=entry["default_subnet_purpose"],
            )
    return out


@cache
def _alias_index() -> dict[str, str]:
    """Build a normalized-name → catalog-key map covering display + aliases."""
    idx: dict[str, str] = {}
    for key, sten in load_catalog().items():
        idx[_normalize(key)] = key
        idx[_normalize(sten.display)] = key
        for alias in sten.aliases:
            # First-write wins so cross-cloud alias collisions stay deterministic.
            n = _normalize(alias)
            if n not in idx:
                idx[n] = key
    return idx


def lookup(name: str) -> StencilDef | None:
    """Resolve a service name (case/whitespace/punct insensitive) to a stencil.

    Returns None if no match — callers (validator) should surface that as an
    `UNKNOWN_SERVICE` error.
    """
    if not name:
        return None
    key = _alias_index().get(_normalize(name))
    return load_catalog().get(key) if key else None


def catalog_for_prompt() -> str:
    """Render the catalog as markdown for splicing into the system prompt.

    Top level grouping is by cloud (azure / aws / gcp), then by `kind`,
    so the LLM picks the right cloud-specific service names.
    """
    by_cloud: dict[Cloud, list[StencilDef]] = {"azure": [], "aws": [], "gcp": []}
    for sten in load_catalog().values():
        by_cloud[sten.cloud].append(sten)

    lines: list[str] = []
    cloud_titles: dict[Cloud, str] = {"azure": "Azure", "aws": "AWS", "gcp": "GCP"}
    for cloud in ("azure", "aws", "gcp"):
        items = by_cloud[cloud]  # type: ignore[index]
        if not items:
            continue
        lines.append(f"## {cloud_titles[cloud]}")  # type: ignore[index]
        lines.append("")
        by_kind: dict[str, list[StencilDef]] = {}
        for s in items:
            by_kind.setdefault(s.kind, []).append(s)
        for kind in sorted(by_kind.keys()):
            lines.append(f"### {kind}")
            lines.append("")
            lines.append("| Name | Default subnet | Common aliases |")
            lines.append("|---|---|---|")
            for sten in sorted(by_kind[kind], key=lambda s: s.display):
                aliases = ", ".join(sten.aliases[:3]) if sten.aliases else "—"
                lines.append(f"| {sten.display} | `{sten.default_subnet_purpose}` | {aliases} |")
            lines.append("")
    return "\n".join(lines)
