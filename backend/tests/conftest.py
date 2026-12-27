"""
Pytest configuration for the Student Life OS backend.
Creates an isolated in-memory SQLite database per test session.

Hermetic by construction (audit M2): before anything imports the app, the
environment is redirected away from the developer's real database and uploads
directory — the FastAPI lifespan inside ``TestClient`` runs
``create_all``/``migrate_schema``/``seed_database`` against the *app's* engine,
so without this redirect every ``client`` test would read and mutate
``backend/student_os.db``. The app engine is pointed at a throwaway temp file
that is deleted at session exit.
"""

import os
from pathlib import Path

# The hermetic environment (DB, calendar, uploads, hash embedder) is set in
# backend/conftest.py, which loads before any ``app`` import.
import pytest
from fastapi import Depends
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base, get_db
from app.models import User
from app.seed import seed_database
from app.services.security import decode_bearer_token
from app.services.users import current_user as _tokenless_current_user
from main import app

engine = create_engine(
    "sqlite://",
    connect_args={"check_same_thread": False},
    poolclass=StaticPool,
)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

# The calendar store's file, pinned once at import (W-L). A test module may rewrite
# CALENDAR_DB_PATH in os.environ at collection time (tests/phase8_eval/runner.py does), so the
# per-test reset must not re-read the env: that unlinked the wrong file and events leaked.
_PINNED_CALENDAR_DB = Path(os.environ.get("CALENDAR_DB_PATH", ""))


def override_get_db():
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()


@pytest.fixture(scope="function")
def db_session():
    """Create a clean database for each test."""
    Base.metadata.create_all(bind=engine)
    # The calendar store is a file, not a table: reset it alongside the
    # SQLAlchemy schema so each test seeds into an empty store. Unlink the file
    # pinned at import (_PINNED_CALENDAR_DB), the one the app's settings resolved.
    if str(_PINNED_CALENDAR_DB) and _PINNED_CALENDAR_DB.is_file():
        _PINNED_CALENDAR_DB.unlink()
    # Health results are cached in the service keyed by (engine, user); the
    # test engine is shared across the whole session and the seeded user id is
    # reused, so clear the cache per test or one test's score leaks into the
    # next.
    from app.services.kb import health as _kb_health

    _kb_health.clear_health_cache()
    # The vector index is likewise cached per (engine, user): reset it so a
    # matrix built from one test's embeddings is never served to the next.
    from app.services.kb import vector_index as _kb_vector_index

    _kb_vector_index.invalidate()
    session = TestingSessionLocal()
    seed_database(session)
    yield session
    session.close()
    Base.metadata.drop_all(bind=engine)


_test_bearer = HTTPBearer(auto_error=False)


def _test_current_user(
    credentials: HTTPAuthorizationCredentials = Depends(_test_bearer),
    db=Depends(get_db),
) -> User:
    """Test-only dependency override for ``current_user``.

    Production ignores any Authorization header and always resolves the
    single owner. In tests, a valid bearer token (minted by the legacy
    ``/api/auth/signup`` shim) still resolves to that token's user so the
    existing per-user isolation tests keep exercising the ``user_id``
    scoping; requests without a token resolve to the single owner.
    """
    if credentials and credentials.credentials:
        payload = decode_bearer_token(credentials.credentials)
        if payload:
            user = db.query(User).filter(User.id == payload["user_id"]).first()
            if user is not None:
                return user
    return _tokenless_current_user(db)


@pytest.fixture(scope="function")
def kb_eval_fixture_dir() -> Path:
    """Shared KB eval golden-set directory (audit T1).

    Centralizes the fixture path so KB eval tests don't each reconstruct
    ``Path(__file__).parent / "fixtures" / "kb_eval"``. Test files can
    parametrize over the JSON files inside instead of duplicating setup.
    """
    return Path(__file__).parent / "fixtures" / "kb_eval"


@pytest.fixture(scope="function")
def client(db_session):
    """FastAPI TestClient with seeded in-memory database."""
    app.dependency_overrides[get_db] = lambda: db_session
    app.dependency_overrides[_tokenless_current_user] = _test_current_user
    with TestClient(app) as c:
        yield c
    # Clean up overrides so no state leaks between tests (audit M2).
    app.dependency_overrides.pop(get_db, None)
    app.dependency_overrides.pop(_tokenless_current_user, None)
