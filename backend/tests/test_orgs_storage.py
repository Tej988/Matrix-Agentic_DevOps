"""Orgs / workspaces / memberships — storage-layer tests.

Same shape as ``test_l1_storage.py`` — fresh in-memory SQLite per
test, ``Base.metadata.create_all`` to bootstrap, then exercise the
typed helpers. No router involved — that's the next commit.

Covers:
  • Org creation: slug derivation + owner-membership auto-insert +
    slug-collision rejection
  • Org listing: scoped to the user via membership
  • Workspaces: create + list + parent-org validation
  • Memberships: add + upsert-on-conflict role change + remove
  • Last-owner protection: ``remove_member`` refuses to drop the
    only remaining owner
"""
from __future__ import annotations

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from matrix_mado.db.models import Base
from matrix_mado.modules.orgs import storage as orgs_store
from matrix_mado.modules.orgs.storage import OrgError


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


# ── Slug normalisation ────────────────────────────────────────────


@pytest.mark.parametrize(
    "raw,expected",
    [
        ("Acme Inc.", "acme-inc"),
        ("  Northwind  Technologies  ", "northwind-technologies"),
        ("HELLO_world__42", "hello-world-42"),
        ("---tricky---", "tricky"),
        ("", ""),
        ("---", ""),
    ],
)
def test_normalize_slug(raw: str, expected: str) -> None:
    assert orgs_store.normalize_slug(raw) == expected


# ── Org creation ──────────────────────────────────────────────────


def test_create_org_inserts_owner_membership(db) -> None:
    """create_org() must insert the owner membership in the same
    transaction. Application invariant: every org has ≥1 owner."""
    org = orgs_store.create_org(
        db, name="Northwind Technologies", owner_email="owner@northwindtech.com"
    )
    assert org.id
    assert org.slug == "northwind-technologies"
    assert org.plan == "enterprise"
    members = orgs_store.list_members(db, org.id)
    assert len(members) == 1
    assert members[0].user_email == "owner@northwindtech.com"
    assert members[0].role == "owner"


def test_create_org_with_explicit_slug(db) -> None:
    org = orgs_store.create_org(
        db, name="Northwind Tech", slug="northwind-2026", owner_email="a@b.com"
    )
    assert org.slug == "northwind-2026"


def test_create_org_rejects_blank_name(db) -> None:
    with pytest.raises(OrgError, match="name is required"):
        orgs_store.create_org(db, name="   ", owner_email="a@b.com")


def test_create_org_rejects_blank_owner(db) -> None:
    with pytest.raises(OrgError, match="Owner email is required"):
        orgs_store.create_org(db, name="Acme", owner_email="")


def test_create_org_rejects_slug_collision(db) -> None:
    orgs_store.create_org(db, name="Acme", owner_email="a@b.com")
    db.commit()
    with pytest.raises(OrgError, match="already taken"):
        orgs_store.create_org(db, name="Acme", owner_email="c@d.com")


def test_create_org_normalises_email_to_lowercase(db) -> None:
    """Emails are case-insensitive identifiers — owners with mixed case
    get folded so lookups match consistently."""
    org = orgs_store.create_org(
        db, name="Acme", owner_email="Owner@Northwindtech.com"
    )
    members = orgs_store.list_members(db, org.id)
    assert members[0].user_email == "owner@northwindtech.com"


# ── Lookups ───────────────────────────────────────────────────────


def test_get_org_by_id_and_slug(db) -> None:
    org = orgs_store.create_org(db, name="Acme", owner_email="a@b.com")
    db.commit()
    assert orgs_store.get_org(db, org.id) is not None
    assert orgs_store.get_org_by_slug(db, "acme") is not None
    assert orgs_store.get_org_by_slug(db, "never") is None


def test_list_orgs_for_user_returns_only_user_orgs(db) -> None:
    """Each user only sees the orgs they belong to."""
    orgs_store.create_org(db, name="Aurelia", owner_email="alice@x.com")
    helix = orgs_store.create_org(db, name="Helix", owner_email="bob@x.com")
    db.commit()
    # alice was added as owner of Aurelia + invited to Helix as a member
    orgs_store.add_member(db, org_id=helix.id, user_email="alice@x.com", role="member")
    db.commit()
    alice_orgs = orgs_store.list_orgs_for_user(db, "alice@x.com")
    assert [o.name for o in alice_orgs] == ["Aurelia", "Helix"]  # alpha order
    bob_orgs = orgs_store.list_orgs_for_user(db, "bob@x.com")
    assert [o.name for o in bob_orgs] == ["Helix"]
    # Unknown user has no orgs
    assert orgs_store.list_orgs_for_user(db, "nobody@x.com") == []


# ── Workspaces ────────────────────────────────────────────────────


def test_create_workspace_and_list(db) -> None:
    org = orgs_store.create_org(db, name="Acme", owner_email="a@b.com")
    orgs_store.create_workspace(db, org_id=org.id, name="Production")
    orgs_store.create_workspace(db, org_id=org.id, name="R&D", description="Internal")
    db.commit()
    workspaces = orgs_store.list_workspaces(db, org.id)
    assert [w.name for w in workspaces] == ["Production", "R&D"]  # created order
    assert workspaces[1].description == "Internal"


def test_create_workspace_rejects_unknown_org(db) -> None:
    with pytest.raises(OrgError, match="Unknown org"):
        orgs_store.create_workspace(db, org_id="o_doesnotexist", name="X")


def test_create_workspace_rejects_blank_name(db) -> None:
    org = orgs_store.create_org(db, name="Acme", owner_email="a@b.com")
    with pytest.raises(OrgError, match="Workspace name is required"):
        orgs_store.create_workspace(db, org_id=org.id, name="  ")


def test_update_workspace(db) -> None:
    org = orgs_store.create_org(db, name="Acme", owner_email="a@b.com")
    ws = orgs_store.create_workspace(db, org_id=org.id, name="Old")
    db.commit()
    updated = orgs_store.update_workspace(db, ws.id, name="New", description="Now described")
    assert updated is not None
    assert updated.name == "New"
    assert updated.description == "Now described"


# ── Memberships ───────────────────────────────────────────────────


def test_add_member_inserts_new_row(db) -> None:
    org = orgs_store.create_org(db, name="Acme", owner_email="alice@x.com")
    db.commit()
    m = orgs_store.add_member(db, org_id=org.id, user_email="bob@x.com")
    assert m.user_email == "bob@x.com"
    assert m.role == "member"
    assert len(orgs_store.list_members(db, org.id)) == 2


def test_add_member_upserts_on_role_change(db) -> None:
    """Calling add_member twice with different roles updates the
    existing row rather than inserting a duplicate."""
    org = orgs_store.create_org(db, name="Acme", owner_email="alice@x.com")
    orgs_store.add_member(db, org_id=org.id, user_email="bob@x.com", role="member")
    db.commit()
    orgs_store.add_member(db, org_id=org.id, user_email="bob@x.com", role="admin")
    db.commit()
    bobs = [m for m in orgs_store.list_members(db, org.id) if m.user_email == "bob@x.com"]
    assert len(bobs) == 1
    assert bobs[0].role == "admin"


def test_remove_member_drops_non_owner(db) -> None:
    org = orgs_store.create_org(db, name="Acme", owner_email="alice@x.com")
    orgs_store.add_member(db, org_id=org.id, user_email="bob@x.com", role="member")
    db.commit()
    assert orgs_store.remove_member(db, org_id=org.id, user_email="bob@x.com") is True
    assert orgs_store.remove_member(db, org_id=org.id, user_email="bob@x.com") is False
    assert len(orgs_store.list_members(db, org.id)) == 1


def test_remove_last_owner_is_refused(db) -> None:
    """Application invariant: an org must always have ≥1 owner."""
    org = orgs_store.create_org(db, name="Acme", owner_email="alice@x.com")
    db.commit()
    with pytest.raises(OrgError, match="last owner"):
        orgs_store.remove_member(db, org_id=org.id, user_email="alice@x.com")


def test_remove_owner_with_other_owners_succeeds(db) -> None:
    org = orgs_store.create_org(db, name="Acme", owner_email="alice@x.com")
    orgs_store.add_member(db, org_id=org.id, user_email="bob@x.com", role="owner")
    db.commit()
    assert orgs_store.remove_member(db, org_id=org.id, user_email="alice@x.com") is True
    remaining = orgs_store.list_members(db, org.id)
    assert len(remaining) == 1
    assert remaining[0].user_email == "bob@x.com"
    assert remaining[0].role == "owner"


def test_is_member_returns_bool(db) -> None:
    org = orgs_store.create_org(db, name="Acme", owner_email="alice@x.com")
    db.commit()
    assert orgs_store.is_member(db, org_id=org.id, user_email="alice@x.com") is True
    assert orgs_store.is_member(db, org_id=org.id, user_email="bob@x.com") is False


# ── Seed helper ───────────────────────────────────────────────────


def test_seed_orgs_helper(db) -> None:
    """Bulk-seed convenience used by tests + dev fixtures."""
    orgs = orgs_store.seed_orgs(
        db,
        [
            {"name": "Northwind", "owner_email": "owner@northwindtech.com",
             "workspaces": ["Production", "R&D"]},
            {"name": "Aurelia", "owner_email": "alice@aurelia.com",
             "workspaces": ["Default"]},
        ],
    )
    db.commit()
    assert len(orgs) == 2
    cel_workspaces = orgs_store.list_workspaces(db, orgs[0].id)
    assert {w.name for w in cel_workspaces} == {"Production", "R&D"}
    aurelia_workspaces = orgs_store.list_workspaces(db, orgs[1].id)
    assert [w.name for w in aurelia_workspaces] == ["Default"]
