"""Projects storage-layer tests.

Fresh in-memory SQLite per test (``Base.metadata.create_all``), then
exercise the typed helpers. No router involved — that's the next
commit.

Covers:
  • Slug normalisation
  • Create: unknown-workspace rejection, blank-name + bad-cloud
    rejection, slug-collision per-workspace
  • Cross-workspace slug allowed (Acme/payments-api + Helix/
    payments-api both exist)
  • List: default filter excludes archived, status filter, ordering
    by updated_at desc
  • Update: each field round-trips; blank name rejected; environments
    tree replaces wholesale
  • Archive / restore lifecycle
  • Hard delete
"""
from __future__ import annotations

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from matrix_mado.db.models import Base
from matrix_mado.modules.orgs import storage as orgs_store
from matrix_mado.modules.projects import storage as proj_store
from matrix_mado.modules.projects.storage import ProjectError


@pytest.fixture
def db():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine)
    session = Session()
    try:
        yield session
        session.commit()
    finally:
        session.close()
        engine.dispose()


@pytest.fixture
def ws(db):
    """Standing org + workspace fixtures so each project test can
    skip the boilerplate."""
    org = orgs_store.create_org(db, name="Acme", owner_email="alice@x.com")
    workspace = orgs_store.create_workspace(db, org_id=org.id, name="Production")
    db.commit()
    return workspace


# ── Slug normalisation ────────────────────────────────────────────


@pytest.mark.parametrize(
    "raw,expected",
    [
        ("Payments API", "payments-api"),
        ("  Customer  Portal  ", "customer-portal"),
        ("HELLO_world__42", "hello-world-42"),
        ("", ""),
    ],
)
def test_normalize_slug(raw: str, expected: str) -> None:
    assert proj_store.normalize_slug(raw) == expected


# ── Create ────────────────────────────────────────────────────────


def test_create_project_minimum_fields(db, ws) -> None:
    p = proj_store.create_project(
        db, workspace_id=ws.id, name="Payments API", cloud="aws"
    )
    assert p.id
    assert p.workspace_id == ws.id
    assert p.name == "Payments API"
    assert p.slug == "payments-api"
    assert p.cloud == "aws"
    assert p.status == "draft"


def test_create_project_full_fields(db, ws) -> None:
    p = proj_store.create_project(
        db, workspace_id=ws.id, name="Lakehouse", cloud="azure",
        owner="alice@x.com", data_class="confidential",
        compliance=["GDPR", "ISO 27001"], region="UK South",
        iac_format="terraform",
        plan={"phases": [{"name": "Discovery"}]},
        environments=[{"id": "e1", "name": "dev", "architectures": []}],
    )
    assert p.owner == "alice@x.com"
    assert p.data_class == "confidential"
    assert p.compliance_json == ["GDPR", "ISO 27001"]
    assert p.region == "UK South"
    assert p.iac_format == "terraform"
    assert p.plan_json["phases"][0]["name"] == "Discovery"
    assert p.environments_json[0]["name"] == "dev"


def test_create_project_rejects_unknown_workspace(db) -> None:
    with pytest.raises(ProjectError, match="Unknown workspace"):
        proj_store.create_project(
            db, workspace_id="ws_doesnotexist", name="X", cloud="aws"
        )


def test_create_project_rejects_blank_name(db, ws) -> None:
    with pytest.raises(ProjectError, match="name is required"):
        proj_store.create_project(db, workspace_id=ws.id, name="  ", cloud="aws")


def test_create_project_rejects_invalid_cloud(db, ws) -> None:
    with pytest.raises(ProjectError, match="Unknown cloud"):
        proj_store.create_project(
            db, workspace_id=ws.id, name="X", cloud="oracle",  # type: ignore[arg-type]
        )


def test_create_project_slug_collision_within_workspace(db, ws) -> None:
    proj_store.create_project(db, workspace_id=ws.id, name="Payments", cloud="aws")
    db.commit()
    with pytest.raises(ProjectError, match="already exists in this workspace"):
        proj_store.create_project(db, workspace_id=ws.id, name="Payments", cloud="aws")


def test_create_project_cross_workspace_same_slug_is_fine(db, ws) -> None:
    """A duplicate-named project in a DIFFERENT workspace is allowed —
    workspaces are independent namespaces."""
    proj_store.create_project(db, workspace_id=ws.id, name="Payments", cloud="aws")
    other = orgs_store.create_workspace(db, org_id=ws.org_id, name="R&D")
    db.commit()
    p2 = proj_store.create_project(
        db, workspace_id=other.id, name="Payments", cloud="aws"
    )
    assert p2.slug == "payments"


# ── Read ──────────────────────────────────────────────────────────


def test_list_projects_orders_by_updated_at_desc(db, ws) -> None:
    p1 = proj_store.create_project(db, workspace_id=ws.id, name="One", cloud="aws")
    p2 = proj_store.create_project(db, workspace_id=ws.id, name="Two", cloud="aws")
    db.commit()
    # Touch p1 → it should now be first
    proj_store.update_project(db, p1.id, name="One Renamed")
    db.commit()
    projects = proj_store.list_projects(db, workspace_id=ws.id)
    assert [p.id for p in projects][:2] == [p1.id, p2.id]


def test_list_projects_excludes_archived_by_default(db, ws) -> None:
    p = proj_store.create_project(db, workspace_id=ws.id, name="X", cloud="aws")
    db.commit()
    assert len(proj_store.list_projects(db, workspace_id=ws.id)) == 1
    proj_store.archive_project(db, p.id)
    db.commit()
    assert proj_store.list_projects(db, workspace_id=ws.id) == []
    assert len(proj_store.list_projects(db, workspace_id=ws.id, include_archived=True)) == 1


def test_list_projects_filters_by_status(db, ws) -> None:
    p = proj_store.create_project(db, workspace_id=ws.id, name="X", cloud="aws")
    proj_store.update_project(db, p.id, status="ready")
    db.commit()
    assert len(proj_store.list_projects(db, workspace_id=ws.id, status="ready")) == 1
    assert proj_store.list_projects(db, workspace_id=ws.id, status="draft") == []


def test_list_projects_invalid_status_filter_raises(db, ws) -> None:
    with pytest.raises(ProjectError, match="Unknown status"):
        proj_store.list_projects(db, workspace_id=ws.id, status="bogus")  # type: ignore[arg-type]


def test_get_project_by_slug(db, ws) -> None:
    proj_store.create_project(db, workspace_id=ws.id, name="Payments", cloud="aws")
    db.commit()
    assert proj_store.get_project_by_slug(db, ws.id, "payments") is not None
    assert proj_store.get_project_by_slug(db, ws.id, "missing") is None


# ── Update ────────────────────────────────────────────────────────


def test_update_project_round_trips_each_field(db, ws) -> None:
    p = proj_store.create_project(db, workspace_id=ws.id, name="X", cloud="aws")
    db.commit()
    updated = proj_store.update_project(
        db, p.id,
        name="Y", status="generating", owner="bob@x.com",
        data_class="restricted", compliance=["PCI"], region="us-east-1",
        iac_format="opentofu",
        plan={"locked": True},
        environments=[{"id": "e", "name": "prod", "architectures": []}],
    )
    assert updated is not None
    assert updated.name == "Y"
    assert updated.status == "generating"
    assert updated.owner == "bob@x.com"
    assert updated.data_class == "restricted"
    assert updated.compliance_json == ["PCI"]
    assert updated.region == "us-east-1"
    assert updated.iac_format == "opentofu"
    assert updated.plan_json == {"locked": True}
    assert updated.environments_json[0]["name"] == "prod"


def test_update_project_blank_name_rejected(db, ws) -> None:
    p = proj_store.create_project(db, workspace_id=ws.id, name="X", cloud="aws")
    db.commit()
    with pytest.raises(ProjectError, match="cannot be blank"):
        proj_store.update_project(db, p.id, name="   ")


def test_update_project_returns_none_for_unknown(db) -> None:
    assert proj_store.update_project(db, "p_doesnotexist", name="anything") is None


def test_update_project_environments_replaces_wholesale(db, ws) -> None:
    p = proj_store.create_project(
        db, workspace_id=ws.id, name="X", cloud="aws",
        environments=[{"id": "e1", "name": "dev"}, {"id": "e2", "name": "prod"}],
    )
    db.commit()
    proj_store.update_project(db, p.id, environments=[{"id": "e3", "name": "qa"}])
    db.commit()
    db.refresh(p)
    assert p.environments_json == [{"id": "e3", "name": "qa"}]


# ── Archive lifecycle ────────────────────────────────────────────


def test_archive_then_restore(db, ws) -> None:
    p = proj_store.create_project(db, workspace_id=ws.id, name="X", cloud="aws")
    db.commit()
    archived = proj_store.archive_project(db, p.id)
    assert archived is not None
    assert archived.archived_at is not None
    restored = proj_store.restore_project(db, p.id)
    assert restored is not None
    assert restored.archived_at is None


def test_archive_unknown_returns_none(db) -> None:
    assert proj_store.archive_project(db, "p_missing") is None


# ── Hard delete ──────────────────────────────────────────────────


def test_delete_project_succeeds(db, ws) -> None:
    p = proj_store.create_project(db, workspace_id=ws.id, name="X", cloud="aws")
    db.commit()
    project_id = p.id
    assert proj_store.delete_project(db, project_id) is True
    # Commit + drop the identity-map cache so the lookup actually hits
    # the DB (SQLAlchemy would otherwise hand back the pending-delete
    # row from session state).
    db.commit()
    db.expire_all()
    assert proj_store.get_project(db, project_id) is None


def test_delete_unknown_returns_false(db) -> None:
    assert proj_store.delete_project(db, "p_missing") is False
