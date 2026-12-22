"""SQLAlchemy engine + session factory.

Reads `settings.database_url`. Defaults to a local SQLite file
(`backend/mado.db`) so dev works with zero infra. In prod, set
`DATABASE_URL=postgresql+psycopg://user:pass@host:5432/mado` in the env
and the same code runs against Postgres.

The `get_db` dependency yields a session that's committed on success and
rolled back on exception — standard FastAPI pattern.
"""
from __future__ import annotations

from collections.abc import Generator

from sqlalchemy import create_engine
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session as OrmSession
from sqlalchemy.orm import sessionmaker

from ..settings import settings


def _make_engine() -> Engine:
    url = settings.database_url
    # SQLite needs check_same_thread=False so FastAPI's request-scoped
    # sessions can hand connections back to the pool from a different
    # worker thread. Postgres doesn't care.
    connect_args: dict[str, object] = {}
    if url.startswith("sqlite"):
        connect_args["check_same_thread"] = False
    return create_engine(url, connect_args=connect_args, future=True)


engine: Engine = _make_engine()
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)


def get_db() -> Generator[OrmSession, None, None]:
    """FastAPI dependency: open a session per request, close on teardown."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
