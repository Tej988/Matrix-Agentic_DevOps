"""Orgs router HTTP tests.

End-to-end against ``/api/orgs/*`` via FastAPI's TestClient, with an
in-memory SQLite engine swapped in via dependency-override so each
test starts on a clean DB and the global ``mado.db`` file is never
touched.

Identity is the ``X-User-Email`` header — the stand-in for the JWT
subject claim the real-OAuth commit will produce.

Covers:
  • Auth: 401 without the identity header
  • Tenant isolation: a user can't read another org they don't belong to
  • Org CRUD: list / create / get / patch
  • Workspace CRUD: list / create / patch
  • Member management: list / add (upsert) / delete
  • Last-owner protection surfaces as 422
  • Role gating: members can't write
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

# ── Test client + DB override ─────────────────────────────────────


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch):
    """One isolated SQLite per test; overrides the ``get_db`` dependency
    so all router calls see this engine.

    Two SQLite-specific quirks the fixture handles for FastAPI's
    TestClient (which runs requests on a worker thread):

      • ``check_same_thread=False`` — lets the engine hand the
        connection to a different thread without ``OperationalError``.
      • ``StaticPool`` — for ``:memory:`` DBs, the default pool opens
        a fresh in-memory database per connection, so the tables
        created at fixture-setup time don't exist on the request
        thread. StaticPool reuses the single underlying connection
        across all threads, so both threads see the same DB.

    The production engine already sets ``check_same_thread=False`` for
    SQLite; this fixture adds StaticPool because we use ``:memory:``
    here (the prod engine uses a file path and doesn't need it).
    """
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
    """Shorthand for the identity header."""
    return {"X-User-Email": email}


# ── Auth ──────────────────────────────────────────────────────────


def test_list_orgs_requires_user_header(client: TestClient) -> None:
    r = client.get("/api/orgs")
    assert r.status_code == 401
    assert "X-User-Email" in r.json()["detail"]


def test_create_org_requires_user_header(client: TestClient) -> None:
    r = client.post("/api/orgs", json={"name": "Acme"})
    assert r.status_code == 401


# ── Create + list ─────────────────────────────────────────────────


def test_create_org_returns_201_with_owner_role(client: TestClient) -> None:
    r = client.post(
        "/api/orgs",
        json={"name": "Acme Inc.", "first_workspace_name": "Production"},
        headers=_h("alice@x.com"),
    )
    assert r.status_code == 201
    body = r.json()
    assert body["name"] == "Acme Inc."
    assert body["slug"] == "acme-inc"
    assert body["role"] == "owner"
    assert body["plan"] == "enterprise"
    assert len(body["workspaces"]) == 1
    assert body["workspaces"][0]["name"] == "Production"


def test_create_org_validation_rejection_returns_422(client: TestClient) -> None:
    """Pydantic-level validation (min_length=1) trips before our storage
    layer; the gateway returns 422 by default."""
    r = client.post("/api/orgs", json={"name": ""}, headers=_h("alice@x.com"))
    assert r.status_code == 422


def test_create_org_slug_collision_returns_409(client: TestClient) -> None:
    client.post("/api/orgs", json={"name": "Acme"}, headers=_h("alice@x.com")).raise_for_status()
    r = client.post("/api/orgs", json={"name": "Acme"}, headers=_h("bob@x.com"))
    assert r.status_code == 409


def test_list_orgs_returns_only_users_orgs(client: TestClient) -> None:
    client.post("/api/orgs", json={"name": "Aurelia"}, headers=_h("alice@x.com")).raise_for_status()
    client.post("/api/orgs", json={"name": "Helix"}, headers=_h("bob@x.com")).raise_for_status()
    alice = client.get("/api/orgs", headers=_h("alice@x.com"))
    assert alice.status_code == 200
    assert [o["name"] for o in alice.json()] == ["Aurelia"]


# ── Get one ──────────────────────────────────────────────────────


def test_get_org_member_only(client: TestClient) -> None:
    created = client.post(
        "/api/orgs", json={"name": "Acme"}, headers=_h("alice@x.com")
    ).json()
    org_id = created["id"]

    # Owner can fetch
    r = client.get(f"/api/orgs/{org_id}", headers=_h("alice@x.com"))
    assert r.status_code == 200
    # Non-member gets 404 (we DON'T leak existence)
    r = client.get(f"/api/orgs/{org_id}", headers=_h("bob@x.com"))
    assert r.status_code == 404


# ── Patch org ────────────────────────────────────────────────────


def test_patch_org_admin_only(client: TestClient) -> None:
    created = client.post(
        "/api/orgs", json={"name": "Acme"}, headers=_h("alice@x.com")
    ).json()
    org_id = created["id"]

    # Add bob as a *member* (not admin)
    client.post(
        f"/api/orgs/{org_id}/members",
        json={"user_email": "bob@x.com", "role": "member"},
        headers=_h("alice@x.com"),
    ).raise_for_status()

    # Member can't patch — 403
    r = client.patch(
        f"/api/orgs/{org_id}",
        json={"name": "Acme Renamed"},
        headers=_h("bob@x.com"),
    )
    assert r.status_code == 403

    # Owner can patch — 200
    r = client.patch(
        f"/api/orgs/{org_id}",
        json={"name": "Acme Renamed"},
        headers=_h("alice@x.com"),
    )
    assert r.status_code == 200
    assert r.json()["name"] == "Acme Renamed"


# ── Workspaces ────────────────────────────────────────────────────


def test_list_workspaces_member_only(client: TestClient) -> None:
    created = client.post(
        "/api/orgs", json={"name": "Acme", "first_workspace_name": "Production"},
        headers=_h("alice@x.com"),
    ).json()
    org_id = created["id"]

    # Owner sees workspaces
    r = client.get(f"/api/orgs/{org_id}/workspaces", headers=_h("alice@x.com"))
    assert r.status_code == 200
    assert [w["name"] for w in r.json()] == ["Production"]

    # Non-member can't list (404, not 403 — we don't leak existence)
    r = client.get(f"/api/orgs/{org_id}/workspaces", headers=_h("bob@x.com"))
    assert r.status_code == 404


def test_create_workspace_admin_only(client: TestClient) -> None:
    created = client.post(
        "/api/orgs", json={"name": "Acme"}, headers=_h("alice@x.com")
    ).json()
    org_id = created["id"]

    # Add bob as member
    client.post(
        f"/api/orgs/{org_id}/members",
        json={"user_email": "bob@x.com", "role": "member"},
        headers=_h("alice@x.com"),
    ).raise_for_status()

    # Member can't create workspace
    r = client.post(
        f"/api/orgs/{org_id}/workspaces",
        json={"name": "Staging"},
        headers=_h("bob@x.com"),
    )
    assert r.status_code == 403

    # Owner can
    r = client.post(
        f"/api/orgs/{org_id}/workspaces",
        json={"name": "Staging", "description": "Pre-prod"},
        headers=_h("alice@x.com"),
    )
    assert r.status_code == 201
    assert r.json()["name"] == "Staging"
    assert r.json()["description"] == "Pre-prod"


def test_patch_workspace(client: TestClient) -> None:
    created = client.post(
        "/api/orgs", json={"name": "Acme", "first_workspace_name": "Prod"},
        headers=_h("alice@x.com"),
    ).json()
    org_id = created["id"]
    ws_id = created["workspaces"][0]["id"]
    r = client.patch(
        f"/api/orgs/{org_id}/workspaces/{ws_id}",
        json={"name": "Production"},
        headers=_h("alice@x.com"),
    )
    assert r.status_code == 200
    assert r.json()["name"] == "Production"


# ── Members ───────────────────────────────────────────────────────


def test_add_member_upserts_role(client: TestClient) -> None:
    created = client.post(
        "/api/orgs", json={"name": "Acme"}, headers=_h("alice@x.com")
    ).json()
    org_id = created["id"]

    # Initial invite as member
    r = client.post(
        f"/api/orgs/{org_id}/members",
        json={"user_email": "bob@x.com", "role": "member"},
        headers=_h("alice@x.com"),
    )
    assert r.status_code == 201
    assert r.json()["role"] == "member"

    # Promotion to admin via the same endpoint
    r = client.post(
        f"/api/orgs/{org_id}/members",
        json={"user_email": "bob@x.com", "role": "admin"},
        headers=_h("alice@x.com"),
    )
    assert r.status_code == 201
    assert r.json()["role"] == "admin"

    # The list still shows ONE bob row (upsert, not insert)
    r = client.get(f"/api/orgs/{org_id}/members", headers=_h("alice@x.com"))
    bobs = [m for m in r.json() if m["user_email"] == "bob@x.com"]
    assert len(bobs) == 1


def test_remove_last_owner_returns_422(client: TestClient) -> None:
    created = client.post(
        "/api/orgs", json={"name": "Acme"}, headers=_h("alice@x.com")
    ).json()
    org_id = created["id"]
    r = client.delete(
        f"/api/orgs/{org_id}/members/alice@x.com",
        headers=_h("alice@x.com"),
    )
    assert r.status_code == 422
    assert "last owner" in r.json()["detail"]


def test_remove_member_succeeds(client: TestClient) -> None:
    created = client.post(
        "/api/orgs", json={"name": "Acme"}, headers=_h("alice@x.com")
    ).json()
    org_id = created["id"]

    client.post(
        f"/api/orgs/{org_id}/members",
        json={"user_email": "bob@x.com", "role": "member"},
        headers=_h("alice@x.com"),
    ).raise_for_status()
    r = client.delete(
        f"/api/orgs/{org_id}/members/bob@x.com",
        headers=_h("alice@x.com"),
    )
    assert r.status_code == 200
    # Idempotent second call returns 404
    r = client.delete(
        f"/api/orgs/{org_id}/members/bob@x.com",
        headers=_h("alice@x.com"),
    )
    assert r.status_code == 404
