"""Projects router HTTP tests.

End-to-end against ``/api/projects/*`` via FastAPI's TestClient.
Same fixture pattern as ``test_orgs_router.py`` — in-memory SQLite
with StaticPool + check_same_thread=False so the TestClient's
worker thread sees the table-bootstrapped DB.

Covers:
  • Auth: 401 without X-User-Email
  • Tenant isolation: a user not in the org can't see / create
    in their workspace (404 not 403, so existence doesn't leak)
  • Create: validation rejection, slug collision, owner inferred
  • List: workspace-scoped, archived hidden by default
  • Get / patch: member-only / admin-only
  • Archive + restore lifecycle
  • Delete refuses without ?confirm=true, succeeds with it
"""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from matrix_mado.api import app
from matrix_mado.db import get_db
from matrix_mado.db.models import Base


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("MADO_LLM_PROVIDER", "mock")
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine, autoflush=False, autocommit=False)

    def _get_test_db():
        s = Session()
        try:
            yield s
        finally:
            s.close()

    app.dependency_overrides[get_db] = _get_test_db
    c = TestClient(app)
    try:
        yield c
    finally:
        app.dependency_overrides.pop(get_db, None)
        engine.dispose()


def _h(email: str) -> dict[str, str]:
    return {"X-User-Email": email}


def _bootstrap_org_and_ws(client: TestClient, owner: str = "alice@x.com") -> tuple[str, str]:
    """Spin up an org + workspace via the orgs API. Returns
    (org_id, workspace_id). Used by every test as the project parent."""
    org = client.post(
        "/api/orgs",
        json={"name": "Acme", "first_workspace_name": "Production"},
        headers=_h(owner),
    ).json()
    return org["id"], org["workspaces"][0]["id"]


# ── Auth ──────────────────────────────────────────────────────────


def test_list_projects_requires_user_header(client: TestClient) -> None:
    r = client.get("/api/projects?workspace_id=foo")
    assert r.status_code == 401


def test_create_project_requires_user_header(client: TestClient) -> None:
    r = client.post("/api/projects", json={
        "workspace_id": "x", "name": "Y", "cloud": "aws",
    })
    assert r.status_code == 401


# ── Tenant isolation ─────────────────────────────────────────────


def test_list_in_other_orgs_workspace_returns_404(client: TestClient) -> None:
    _, ws_id = _bootstrap_org_and_ws(client, owner="alice@x.com")
    r = client.get(f"/api/projects?workspace_id={ws_id}", headers=_h("bob@x.com"))
    assert r.status_code == 404


def test_create_in_other_orgs_workspace_returns_404(client: TestClient) -> None:
    _, ws_id = _bootstrap_org_and_ws(client, owner="alice@x.com")
    r = client.post(
        "/api/projects",
        json={"workspace_id": ws_id, "name": "Sneaky", "cloud": "aws"},
        headers=_h("bob@x.com"),
    )
    assert r.status_code == 404


# ── Create ────────────────────────────────────────────────────────


def test_create_project_owner_can(client: TestClient) -> None:
    _, ws_id = _bootstrap_org_and_ws(client)
    r = client.post(
        "/api/projects",
        json={
            "workspace_id": ws_id,
            "name": "Payments API",
            "cloud": "aws",
            "owner": "alice@x.com",
            "compliance": ["GDPR"],
        },
        headers=_h("alice@x.com"),
    )
    assert r.status_code == 201
    body = r.json()
    assert body["name"] == "Payments API"
    assert body["slug"] == "payments-api"
    assert body["cloud"] == "aws"
    assert body["status"] == "draft"
    assert body["compliance"] == ["GDPR"]


def test_create_project_member_cannot(client: TestClient) -> None:
    org_id, ws_id = _bootstrap_org_and_ws(client)
    client.post(
        f"/api/orgs/{org_id}/members",
        json={"user_email": "bob@x.com", "role": "member"},
        headers=_h("alice@x.com"),
    ).raise_for_status()
    r = client.post(
        "/api/projects",
        json={"workspace_id": ws_id, "name": "X", "cloud": "aws"},
        headers=_h("bob@x.com"),
    )
    assert r.status_code == 403


def test_create_project_bad_cloud_returns_422(client: TestClient) -> None:
    _, ws_id = _bootstrap_org_and_ws(client)
    r = client.post(
        "/api/projects",
        json={"workspace_id": ws_id, "name": "X", "cloud": "oracle"},
        headers=_h("alice@x.com"),
    )
    # Pydantic-level literal validation fires first → 422.
    assert r.status_code == 422


def test_create_project_slug_collision_returns_409(client: TestClient) -> None:
    _, ws_id = _bootstrap_org_and_ws(client)
    client.post(
        "/api/projects",
        json={"workspace_id": ws_id, "name": "Payments", "cloud": "aws"},
        headers=_h("alice@x.com"),
    ).raise_for_status()
    r = client.post(
        "/api/projects",
        json={"workspace_id": ws_id, "name": "Payments", "cloud": "aws"},
        headers=_h("alice@x.com"),
    )
    assert r.status_code == 409
    assert "already exists" in r.json()["detail"]


# ── List ──────────────────────────────────────────────────────────


def test_list_projects_workspace_scoped(client: TestClient) -> None:
    _, ws_id = _bootstrap_org_and_ws(client)
    for n in ["payments", "lakehouse", "auth"]:
        client.post(
            "/api/projects",
            json={"workspace_id": ws_id, "name": n, "cloud": "aws"},
            headers=_h("alice@x.com"),
        ).raise_for_status()
    r = client.get(f"/api/projects?workspace_id={ws_id}", headers=_h("alice@x.com"))
    assert r.status_code == 200
    names = {p["name"] for p in r.json()}
    assert names == {"payments", "lakehouse", "auth"}


def test_list_excludes_archived_by_default(client: TestClient) -> None:
    _, ws_id = _bootstrap_org_and_ws(client)
    created = client.post(
        "/api/projects",
        json={"workspace_id": ws_id, "name": "X", "cloud": "aws"},
        headers=_h("alice@x.com"),
    ).json()
    client.post(f"/api/projects/{created['id']}/archive", headers=_h("alice@x.com")).raise_for_status()

    r = client.get(f"/api/projects?workspace_id={ws_id}", headers=_h("alice@x.com"))
    assert r.json() == []

    r = client.get(
        f"/api/projects?workspace_id={ws_id}&include_archived=true",
        headers=_h("alice@x.com"),
    )
    assert len(r.json()) == 1


# ── Get / patch ───────────────────────────────────────────────────


def test_get_project_member_can(client: TestClient) -> None:
    _, ws_id = _bootstrap_org_and_ws(client)
    created = client.post(
        "/api/projects",
        json={"workspace_id": ws_id, "name": "X", "cloud": "aws"},
        headers=_h("alice@x.com"),
    ).json()
    r = client.get(f"/api/projects/{created['id']}", headers=_h("alice@x.com"))
    assert r.status_code == 200
    assert r.json()["id"] == created["id"]


def test_get_project_non_member_returns_404(client: TestClient) -> None:
    _, ws_id = _bootstrap_org_and_ws(client)
    created = client.post(
        "/api/projects",
        json={"workspace_id": ws_id, "name": "X", "cloud": "aws"},
        headers=_h("alice@x.com"),
    ).json()
    r = client.get(f"/api/projects/{created['id']}", headers=_h("bob@x.com"))
    assert r.status_code == 404


def test_patch_project_admin_only(client: TestClient) -> None:
    org_id, ws_id = _bootstrap_org_and_ws(client)
    created = client.post(
        "/api/projects",
        json={"workspace_id": ws_id, "name": "X", "cloud": "aws"},
        headers=_h("alice@x.com"),
    ).json()
    client.post(
        f"/api/orgs/{org_id}/members",
        json={"user_email": "bob@x.com", "role": "member"},
        headers=_h("alice@x.com"),
    ).raise_for_status()

    # member can't patch
    r = client.patch(
        f"/api/projects/{created['id']}",
        json={"name": "Y"},
        headers=_h("bob@x.com"),
    )
    assert r.status_code == 403

    # owner can patch
    r = client.patch(
        f"/api/projects/{created['id']}",
        json={"name": "Renamed", "status": "ready"},
        headers=_h("alice@x.com"),
    )
    assert r.status_code == 200
    assert r.json()["name"] == "Renamed"
    assert r.json()["status"] == "ready"


# ── Archive lifecycle ─────────────────────────────────────────────


def test_archive_then_restore(client: TestClient) -> None:
    _, ws_id = _bootstrap_org_and_ws(client)
    created = client.post(
        "/api/projects",
        json={"workspace_id": ws_id, "name": "X", "cloud": "aws"},
        headers=_h("alice@x.com"),
    ).json()
    r = client.post(f"/api/projects/{created['id']}/archive", headers=_h("alice@x.com"))
    assert r.status_code == 200
    assert r.json()["archived_at"] is not None
    r = client.post(f"/api/projects/{created['id']}/restore", headers=_h("alice@x.com"))
    assert r.status_code == 200
    assert r.json()["archived_at"] is None


# ── Delete ────────────────────────────────────────────────────────


def test_delete_requires_confirm_true(client: TestClient) -> None:
    _, ws_id = _bootstrap_org_and_ws(client)
    created = client.post(
        "/api/projects",
        json={"workspace_id": ws_id, "name": "X", "cloud": "aws"},
        headers=_h("alice@x.com"),
    ).json()
    r = client.delete(f"/api/projects/{created['id']}", headers=_h("alice@x.com"))
    assert r.status_code == 400
    assert "confirm=true" in r.json()["detail"]


def test_delete_with_confirm_succeeds(client: TestClient) -> None:
    _, ws_id = _bootstrap_org_and_ws(client)
    created = client.post(
        "/api/projects",
        json={"workspace_id": ws_id, "name": "X", "cloud": "aws"},
        headers=_h("alice@x.com"),
    ).json()
    r = client.delete(
        f"/api/projects/{created['id']}?confirm=true",
        headers=_h("alice@x.com"),
    )
    assert r.status_code == 200
    assert r.json()["removed"] == "true"

    # Subsequent get returns 404
    r = client.get(f"/api/projects/{created['id']}", headers=_h("alice@x.com"))
    assert r.status_code == 404
