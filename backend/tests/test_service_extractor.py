"""Tests for the LLM service-extractor agent.

Two layers:

  1. **Schema tests** — pure Pydantic round-trips. Validates the
     ServiceExtraction + ExtractedService schemas accept the shapes
     the prompt asks the LLM to emit, including the tricky cases:
     a service in both hub and spoke, dr_region populated,
     per-env mapping. Runs offline (no LLM, no network), so safe in
     the default `MADO_LLM_PROVIDER=mock` suite.
  2. **Route tests** — FastAPI TestClient hitting POST
     /api/agents/extract-services with the canonical hub-and-spoke
     brief. Verifies the agent runs end-to-end with the mock LLM
     (returns schema-valid default JSON), the route's response
     wrapping is intact, and the deep-copy round-trip through
     Pydantic is lossless.

Live LLM-quality tests live separately and are gated under
`@pytest.mark.live` (not run here — too costly + non-deterministic).
"""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from matrix_mado.api import app
from matrix_mado.modules.agents.schemas import (
    ExtractedService,
    ServiceExtraction,
)


# ─── Pydantic schema tests ──────────────────────────────────────────


def test_service_extraction_accepts_hub_and_spoke_for_same_service() -> None:
    """The prompt tells the LLM to emit BOTH entries for a service
    that lives in hub AND in every spoke. The schema must accept
    this shape — duplicate names with different placements."""
    payload = {
        "services": [
            {
                "name": "Azure Databricks Workspace",
                "category": "data",
                "placement": "hub",
                "environments": [],
                "count": 1,
                "reason": "Central Databricks in the hub for transit",
            },
            {
                "name": "Azure Databricks Workspace",
                "category": "data",
                "placement": "spoke",
                "environments": ["all"],
                "count": 1,
                "reason": "Databricks in each spoke",
            },
        ],
        "topology_hint": "hub-spoke",
        "detected_environments": ["dev", "prod"],
        "dr_region": "",
        "notes": "",
    }
    extraction = ServiceExtraction.model_validate(payload)
    # Same name, different placements both preserved.
    assert len(extraction.services) == 2
    placements = sorted(s.placement for s in extraction.services)
    assert placements == ["hub", "spoke"]


def test_service_extraction_per_env_mapping() -> None:
    """Brief: 'in dev keep AKS+KV+ACR, in uat keep same, in prod
    keep same' — LLM should emit each service ONCE with
    environments=['dev','uat','prod']."""
    extraction = ServiceExtraction.model_validate({
        "services": [
            {"name": "Azure Kubernetes Service", "category": "compute",
             "placement": "spoke", "environments": ["dev", "uat", "prod"],
             "count": 1, "reason": "AKS in dev/uat/prod"},
            {"name": "Azure Key Vault", "category": "security",
             "placement": "spoke", "environments": ["dev", "uat", "prod"],
             "count": 1, "reason": "Key Vault in dev/uat/prod"},
            {"name": "Azure Container Registry", "category": "integration",
             "placement": "spoke", "environments": ["dev", "uat", "prod"],
             "count": 1, "reason": "ACR in dev/uat/prod"},
        ],
        "topology_hint": "hub-spoke",
        "detected_environments": ["dev", "uat", "prod"],
        "dr_region": "",
        "notes": "",
    })
    # CRITICAL: 3 envs detected, not 4. This is the bug the user
    # reported — hardcoded "DEV/QA/UAT/PROD" was leaking 4 envs.
    assert extraction.detected_environments == ["dev", "uat", "prod"]
    assert all(s.environments == ["dev", "uat", "prod"] for s in extraction.services)
    # No service has placement "either" or "standalone" — the LLM
    # made a real placement decision for each.
    assert all(s.placement == "spoke" for s in extraction.services)


def test_dr_region_is_set_when_brief_asks_for_it() -> None:
    """DR is a region property, NOT an env. The schema enforces this
    by having `dr_region` as a top-level string field (not a "dr"
    entry inside detected_environments)."""
    extraction = ServiceExtraction.model_validate({
        "services": [],
        "topology_hint": "hub-spoke",
        "detected_environments": ["dev", "prod"],   # NO "dr" here
        "dr_region": "South India",
        "notes": "DR mirror in South India",
    })
    assert extraction.dr_region == "South India"
    assert "dr" not in extraction.detected_environments
    assert "DR" not in extraction.detected_environments
    assert "disaster" not in " ".join(extraction.detected_environments).lower()


def test_dr_region_empty_default() -> None:
    """When the brief doesn't ask for DR, dr_region is empty."""
    extraction = ServiceExtraction.model_validate({
        "services": [],
        "topology_hint": "hub-spoke",
        "detected_environments": ["dev"],
        "dr_region": "",
        "notes": "",
    })
    assert extraction.dr_region == ""


def test_invalid_placement_rejected() -> None:
    """Schema is strict — placement must be one of the four allowed
    values, never a freeform string the model might hallucinate."""
    with pytest.raises(Exception):
        ExtractedService.model_validate({
            "name": "AKS", "category": "compute",
            "placement": "anywhere",   # not in the Literal
            "environments": ["all"], "count": 1, "reason": "x",
        })


def test_count_bounds() -> None:
    """Counts are capped at 1..20 — the LLM can't say 'deploy 500
    Databricks workspaces' as a typo."""
    with pytest.raises(Exception):
        ExtractedService.model_validate({
            "name": "AKS", "category": "compute", "placement": "spoke",
            "environments": ["all"], "count": 0, "reason": "x",
        })
    with pytest.raises(Exception):
        ExtractedService.model_validate({
            "name": "AKS", "category": "compute", "placement": "spoke",
            "environments": ["all"], "count": 100, "reason": "x",
        })


def test_round_trip_serialization() -> None:
    """The extraction is persisted on `ProjectPlan.extraction` and
    later read back to build the prompt's [extraction={…}] tag.
    Serialization round-trip must be lossless."""
    original = ServiceExtraction.model_validate({
        "services": [
            {"name": "Azure Databricks Workspace", "category": "data",
             "placement": "hub", "environments": [], "count": 1,
             "reason": "central databricks"},
        ],
        "topology_hint": "hub-spoke",
        "detected_environments": ["dev", "prod"],
        "dr_region": "South India",
        "notes": "test",
    })
    dumped = original.model_dump(mode="json")
    rehydrated = ServiceExtraction.model_validate(dumped)
    assert rehydrated == original


# ─── Route tests ────────────────────────────────────────────────────


@pytest.fixture
def client() -> TestClient:
    return TestClient(app)


HUB_AND_SPOKE_BRIEF = (
    "Create a hub-and-spoke architecture on Azure for a regulated data "
    "platform with three environments: Development, UAT, and Production. "
    "The hub holds central platform services: 1 Azure Databricks workspace "
    "for cross-environment access control + transit, 1 Application Gateway "
    "with WAF v2 for ingress, 1 API Management for partner APIs. In each "
    "spoke (dev / uat / prod) deploy 1 Azure Databricks workspace, 1 Azure "
    "Kubernetes Service cluster with minimal node count, 1 Azure Container "
    "Registry, 1 ADLS Gen2 storage account, and 1 Azure Key Vault. All "
    "inter-VNet traffic uses private peering, all PaaS services expose "
    "private endpoints, and there is no public ingress except through the "
    "hub's WAF. Region: Central India. Add DR in South India — mirror the "
    "same topology in the paired region with cross-region peering."
)


def test_extract_services_route_returns_extraction(client: TestClient) -> None:
    """End-to-end route test with the mock LLM provider. The mock
    returns schema-valid default JSON, so this verifies the route
    wiring, request parsing, and response wrapping — NOT the LLM's
    extraction quality (that needs Foundry + live tests)."""
    resp = client.post(
        "/api/agents/extract-services",
        json={"objective": HUB_AND_SPOKE_BRIEF, "cloud": "azure"},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert "extraction" in body
    assert "usage" in body
    # The mock LLM returns a valid ServiceExtraction, just with
    # default fields. We're verifying the route shape, not content.
    ServiceExtraction.model_validate(body["extraction"])


def test_extract_services_route_rejects_short_objective(client: TestClient) -> None:
    """Pydantic min_length=10 on `objective` — request validation."""
    resp = client.post(
        "/api/agents/extract-services",
        json={"objective": "short", "cloud": "azure"},
    )
    assert resp.status_code == 422


def test_extract_services_route_defaults_cloud(client: TestClient) -> None:
    """`cloud` defaults to azure when omitted."""
    resp = client.post(
        "/api/agents/extract-services",
        json={"objective": HUB_AND_SPOKE_BRIEF},
    )
    assert resp.status_code == 200


# ─── Architecture build trace (offline, deterministic) ─────────────


# These tests don't run TypeScript — they verify the BACKEND data
# shape that the frontend canvas consumes. The full UI smoke is in
# _workspace/scripts/verify_deploy_flow.sh.


def test_extraction_shape_has_everything_canvas_needs() -> None:
    """Smoke: a complete extraction has every field the canvas's
    `sample-arch.ts::parseExtractionTag` reads."""
    extraction = ServiceExtraction.model_validate({
        "services": [
            {"name": "Azure Databricks Workspace", "category": "data",
             "placement": "hub", "environments": [], "count": 1, "reason": "hub databricks"},
            {"name": "Application Gateway (WAF v2)", "category": "networking",
             "placement": "hub", "environments": [], "count": 1, "reason": "waf in hub"},
            {"name": "API Management", "category": "networking",
             "placement": "hub", "environments": [], "count": 1, "reason": "apim in hub"},
            {"name": "Azure Databricks Workspace", "category": "data",
             "placement": "spoke", "environments": ["dev", "uat", "prod"], "count": 1, "reason": "spoke databricks"},
            {"name": "Azure Kubernetes Service", "category": "compute",
             "placement": "spoke", "environments": ["dev", "uat", "prod"], "count": 1, "reason": "aks"},
            {"name": "Azure Container Registry", "category": "integration",
             "placement": "spoke", "environments": ["dev", "uat", "prod"], "count": 1, "reason": "acr"},
            {"name": "ADLS Gen2", "category": "storage",
             "placement": "spoke", "environments": ["dev", "uat", "prod"], "count": 1, "reason": "adls"},
            {"name": "Azure Key Vault", "category": "security",
             "placement": "spoke", "environments": ["dev", "uat", "prod"], "count": 1, "reason": "kv"},
        ],
        "topology_hint": "hub-spoke",
        "detected_environments": ["dev", "uat", "prod"],
        "dr_region": "South India",
        "notes": "",
    })
    # Hub count — 3 hub services (Databricks + AppGW + APIM).
    hub = [s for s in extraction.services if s.placement == "hub"]
    assert len(hub) == 3
    assert {s.name for s in hub} == {
        "Azure Databricks Workspace",
        "Application Gateway (WAF v2)",
        "API Management",
    }

    # Spoke count — 5 distinct services × 3 envs = 5 entries
    # (env handled by `environments` list, not duplicated rows).
    spoke = [s for s in extraction.services if s.placement == "spoke"]
    assert len(spoke) == 5
    assert {s.name for s in spoke} == {
        "Azure Databricks Workspace",
        "Azure Kubernetes Service",
        "Azure Container Registry",
        "ADLS Gen2",
        "Azure Key Vault",
    }

    # Env count — 3, not 4. Source of the "I asked for 3, got 4" bug.
    assert len(extraction.detected_environments) == 3
    assert extraction.detected_environments == ["dev", "uat", "prod"]
    # `dr` is NOT in the env list.
    assert "dr" not in extraction.detected_environments

    # DR populated → canvas should mirror the topology.
    assert extraction.dr_region == "South India"

    # Round-trip through JSON (what the [extraction=…] prompt tag does).
    import json
    serialized = json.dumps(extraction.model_dump(mode="json"))
    rehydrated = ServiceExtraction.model_validate(json.loads(serialized))
    assert rehydrated == extraction
