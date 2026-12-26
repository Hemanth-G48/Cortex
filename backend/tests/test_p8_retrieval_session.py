"""Phase 8 W-J(1): Second Brain retrieval must not drop a write pending on the request session.

KbSearcher's keyword leg used to open its own pooled connection (``db.bind``). Returning that
connection to the pool rolls back the shared DBAPI transaction, so a row the request had already
flushed (but not committed) was silently discarded. These tests pin the fix: the search runs on
the request session's own connection, and the pending write survives the commit.
"""
from __future__ import annotations

import pytest
from sqlalchemy.orm import Session

from app.models import AiLog, KbChunk, KbDocument
from app.services.kb import ai_log as ai_log_service
from app.services.kb import context as context_service
from app.services.kb import recommendations as rec_service
from app.services.kb import tutor as tutor_service
from app.services.kb.search import KbSearcher
from app.services.security import decode_bearer_token

NOTE_TEXT = "Photosynthesis converts light into chemical energy inside the chloroplast."


@pytest.fixture(autouse=True)
def _disable_ai(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)


def _signup(client, uname="wj-user", email="wj@test.com") -> int:
    resp = client.post(
        "/api/auth/signup",
        json={"name": "WJ", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return decode_bearer_token(resp.json()["token"])["user_id"]


def _seed_note(db: Session, uid: int) -> None:
    doc = KbDocument(user_id=uid, title="Biology notes", content_hash=f"hash-{uid}", status="indexed")
    db.add(doc)
    db.flush()
    db.add(KbChunk(user_id=uid, document_id=doc.id, seq=0, content=NOTE_TEXT,
                   token_estimate=len(NOTE_TEXT) // 4))
    db.commit()


def _committed_ai_log_count(db: Session, uid: int, request: str) -> int:
    """Count rows from a fresh session, so only what was really committed is seen."""
    other = Session(bind=db.get_bind())
    try:
        return other.query(AiLog).filter(AiLog.user_id == uid, AiLog.request == request).count()
    finally:
        other.close()


class TestPendingWriteSurvivesRetrieval:
    @pytest.mark.parametrize("query", ["photosynthesis", "zzqxnotaword"])
    def test_pending_write_persists_after_retrieve_notes(self, client, db_session, query):
        uid = _signup(client)
        _seed_note(db_session, uid)
        ai_log_service.log_event(db_session, uid, feature="recommend", request=f"pending-{query}", response="x")

        context_service.retrieve_notes(db_session, uid, query, limit=5)
        db_session.commit()

        assert _committed_ai_log_count(db_session, uid, f"pending-{query}") == 1

    def test_pending_write_persists_after_keyword_search(self, client, db_session):
        uid = _signup(client, "wj-kw", "wj-kw@test.com")
        _seed_note(db_session, uid)
        ai_log_service.log_event(db_session, uid, feature="recommend", request="pending-kw", response="x")

        KbSearcher(db_session, uid).search("photosynthesis", mode="keyword", limit=5)
        db_session.commit()

        assert _committed_ai_log_count(db_session, uid, "pending-kw") == 1

    def test_pending_write_persists_after_recommendation_feedback(self, client, db_session):
        # W-C's workaround must still hold: the feedback row and the note retrieval both persist.
        uid = _signup(client, "wj-fb", "wj-fb@test.com")
        _seed_note(db_session, uid)
        rec_service.record_feedback(db_session, uid, "study:topic:999", "skip")
        db_session.commit()

        assert _committed_ai_log_count(db_session, uid, "study:topic:999") == 1


class TestCallerAudit:
    """The tutor's retrieval path (hybrid, so it runs the keyword leg) keeps a pending write too."""

    def test_tutor_retrieve_chunks_keeps_pending_write(self, client, db_session):
        uid = _signup(client, "wj-tut", "wj-tut@test.com")
        _seed_note(db_session, uid)
        ai_log_service.log_event(db_session, uid, feature="recommend", request="pending-tutor", response="x")

        tutor_service.retrieve_chunks(db_session, uid, "photosynthesis", limit=3)
        db_session.commit()

        assert _committed_ai_log_count(db_session, uid, "pending-tutor") == 1
