"""CAF-compliant default names for the state backend.

Pure functions — no SDK calls. The region map mirrors the UI's
`features/architecture-studio/caf-naming.ts` so backend defaults and
frontend previews never drift. Storage account naming has tight Azure
constraints (3-24 chars, lowercase alphanumeric only, globally unique)
which is why `suggest_storage_account_name` takes a `seq` for collision
retries.
"""
from __future__ import annotations

import re

from .schemas import StateBackendConfig

# Azure region long-name → short slug. Same vocabulary as the UI's
# caf-naming.ts. Extend in lockstep with that file.
REGION_SHORT: dict[str, str] = {
    "East US":              "eastus",
    "East US 2":            "eastus2",
    "West US":              "westus",
    "West US 2":            "westus2",
    "West US 3":            "westus3",
    "Central US":           "centralus",
    "North Central US":     "ncus",
    "South Central US":     "scus",
    "West Central US":      "wcus",
    "Canada Central":       "canadac",
    "Canada East":          "canadae",
    "Brazil South":         "brazils",
    "North Europe":         "northeu",
    "West Europe":          "westeu",
    "UK South":             "uksouth",
    "UK West":              "ukwest",
    "France Central":       "francec",
    "Germany West Central": "germanywc",
    "Switzerland North":    "swissn",
    "Norway East":          "norwaye",
    "Sweden Central":       "swedenc",
    "East Asia":            "eastasia",
    "Southeast Asia":       "seasia",
    "Australia East":       "auseast",
    "Japan East":           "japane",
    "Japan West":           "japanw",
    "Korea Central":        "koreac",
    "Central India":        "centralindia",
    "South India":          "southindia",
    "West India":           "westindia",
    "UAE North":            "uaen",
    "South Africa North":   "sanorth",
}


def region_short(region: str | None) -> str:
    """Map an Azure long-name region to its CAF short slug. Falls back
    to a stripped/lowercased copy of the input when unknown — keeps
    custom / preview regions working without a hard error."""
    if not region:
        return "eastus"
    if region in REGION_SHORT:
        return REGION_SHORT[region]
    return re.sub(r"[^a-z0-9]+", "", region.lower())


def _compress_alnum(s: str) -> str:
    """Lowercase + strip everything that isn't a-z0-9. Storage account
    names allow nothing else."""
    return re.sub(r"[^a-z0-9]+", "", s.lower())


def _seq3(seq: int) -> str:
    """Zero-pad to 3 digits (001, 002, ... up to 999)."""
    return f"{max(1, int(seq)):03d}"


def suggest_storage_account_name(
    *, workload: str, env: str, seq: int = 1,
) -> str:
    """Build a globally-unique-candidate storage account name.

    Constraints enforced:
      • 3-24 chars
      • lowercase alphanumeric only
      • must start with a letter

    Layout: `st` + compressed-workload + compressed-env + seq3.
    The compressed-workload is trimmed so the total length is ≤24.
    """
    workload_c = _compress_alnum(workload)
    env_c = _compress_alnum(env)
    seq_c = _seq3(seq)
    # Reserve room for "st" (2) + env + seq3, then fit workload into the rest.
    fixed = 2 + len(env_c) + len(seq_c)
    max_workload = max(1, 24 - fixed)
    workload_trimmed = workload_c[:max_workload] or "matrix"
    name = f"st{workload_trimmed}{env_c}{seq_c}"
    # Must start with a letter — "st" already covers this, but guard anyway.
    if not name[:1].isalpha():
        name = "st" + name
    return name[:24]


def default_state_backend_for(
    *,
    workload: str,
    env: str,
    region: str,
    subscription_id: str,
    project_slug: str,
) -> StateBackendConfig:
    """Deterministic CAF defaults for a fresh state backend.

    Layout (shortened so the portal doesn't truncate):
      rg              = rg-mtxst-{env}                          (~14 chars)
      storage_account = mtxst{workload_compressed}{env}001     (≤24, lower-alnum)
      container       = tfstate
      key             = {project_slug}/{env}.terraform.tfstate

    The "mtxst" prefix (Matrix state) makes ownership obvious without
    eating 7 characters of the SA's 24-char budget. RG drops the
    region suffix because Azure stores the region in the RG's
    `location` attribute — no need to duplicate it in the name.
    """
    env_c = _compress_alnum(env)
    workload_c = _compress_alnum(workload)
    _ = region_short(region)  # validate the region maps, even though we don't bake it into names

    rg_name = f"rg-mtxst-{env_c}"

    # SA layout: "mtxst" + workload + env + 001, trimmed to 24.
    # Shorter prefix gives ~11 chars to the workload portion instead
    # of ~5, so customer-supplied names like "acme-payments" survive
    # without being chopped to "acmepay".
    seq_c = _seq3(1)
    prefix = "mtxst"
    fixed = len(prefix) + len(env_c) + len(seq_c)
    max_workload = max(1, 24 - fixed)
    workload_trimmed = workload_c[:max_workload] or "x"
    sa_name = f"{prefix}{workload_trimmed}{env_c}{seq_c}"[:24]

    key = f"{project_slug}/{env_c}.terraform.tfstate"

    return StateBackendConfig(
        subscription_id=subscription_id,
        resource_group_name=rg_name,
        storage_account_name=sa_name,
        container_name="tfstate",
        key=key,
    )
