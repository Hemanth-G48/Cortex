"""Phase 8 W-L(1): the scan dispatch must not drop a write pending on the request session.

``scan_and_ingest`` used to call ``fts.ensure_fts_schema_for(db.bind)``. On a pooled engine the
FTS self-heal checks out a connection and returns it, which rolls back the shared DBAPI
transaction, so a row the caller had flushed but not committed was silently discarded. The fix
(same pattern as W-J's KbSearcher.keyword) passes ``db.connection()``, so the FTS work runs on
the session's own connection and the caller owns the commit.
"""
from __future__ import annotations

from sqlalchemy.engine import Connection
from sqlalchemy.orm import Session

from app.models import KbSource
from app.services.kb import fts
from app.services.kb import scanner
from app.services.security import decode_bearer_token


def _signup(client, uname="wl-user", email="wl@test.com") -> int:
    resp = client.post(
        "/api/auth/signup",
        json={"name": "WL", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return decode_bearer_token(resp.json()["token"])["user_id"]


def _committed_source_count(db: Session, name: str) -> int:
    """Count from a fresh session, so only what was really committed is seen."""
    other = Session(bind=db.get_bind())
    try:
        return other.query(KbSource).filter(KbSource.name == name).count()
    finally:
        other.close()


def _record_fts_binds(monkeypatch) -> list[type]:
    seen: list[type] = []
    real = fts.ensure_fts_schema_for

    def spy(bind):
        seen.append(type(bind))
        return real(bind)

    monkeypatch.setattr(fts, "ensure_fts_schema_for", spy)
    return seen


class TestScanDispatchWritePath:
    def test_pending_source_write_survives_scan_dispatch(self, client, db_session, monkeypatch):
        uid = _signup(client)
        # Warm the FTS index for this engine, so the dispatch only runs the drift check
        # (the path that checks out a pooled connection). First-time DDL commits on the engine.
        fts.ensure_fts_schema_for(db_session.connection())
        db_session.commit()
        monkeypatch.setattr(scanner, "scan_source", lambda db, source, subpath=None: {})

        source = KbSource(user_id=uid, name="wl-pending-source", source_type="upload")
        db_session.add(source)
        db_session.flush()

        scanner.scan_and_ingest(db_session, source.id, retry_failed=False)
        db_session.commit()

        assert _committed_source_count(db_session, "wl-pending-source") == 1

    def test_scan_dispatch_runs_fts_on_the_session_connection(self, client, db_session, monkeypatch):
        uid = _signup(client, "wl-conn", "wl-conn@test.com")
        monkeypatch.setattr(scanner, "scan_source", lambda db, source, subpath=None: {})
        source = KbSource(user_id=uid, name="wl-conn-source", source_type="upload")
        db_session.add(source)
        db_session.commit()
        seen = _record_fts_binds(monkeypatch)

        scanner.scan_and_ingest(db_session, source.id, retry_failed=False)

        assert seen, "scan dispatch did not reach the FTS self-heal"
        assert all(issubclass(t, Connection) for t in seen), seen
