"""W6b-1: every LLM call path records one generation against the daily meter.

Model calls are mocked. A call that returns no parsed output records nothing, and a
call refused by KB_LOCAL_ONLY never reaches a provider.
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from app.config import settings
from app.models import KbDocument, KbGenerationLog
from app.services.security import decode_bearer_token


def _signup(client, uname="meter-user", email="meter@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Meter", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return decode_bearer_token(resp.json()["token"])["user_id"]


def _kinds(db, uid) -> list[str]:
    rows = db.query(KbGenerationLog).filter(KbGenerationLog.user_id == uid).all()
    return sorted(r.kind for r in rows)


def _doc(db, uid, text="Photosynthesis converts light into chemical energy in plants."):
    doc = KbDocument(
        user_id=uid, title="Plants", doc_type="md", extracted_text=text,
        content_hash=f"h-{abs(hash(text))}", status="ready", char_count=len(text),
    )
    db.add(doc)
    db.commit()
    return doc


@pytest.fixture
def uid(client, db_session):
    return _signup(client)


@pytest.fixture(autouse=True)
def _ai_on(monkeypatch):
    monkeypatch.setattr(settings, "AI_ENABLED", True)


def test_concept_extraction_records_generation(db_session, uid, monkeypatch):
    from app.services.kb import concepts

    monkeypatch.setattr(concepts, "ai_available", lambda: True)
    monkeypatch.setattr(
        concepts, "generate_json",
        lambda *a, **k: [{"concept": "Photosynthesis", "definition": "x", "aliases": []}],
    )
    concepts.extract_concepts(db_session, _doc(db_session, uid))
    assert _kinds(db_session, uid) == ["index_concepts"]


def test_rerank_records_generation(db_session, uid, monkeypatch):
    from app.services.kb import rag

    monkeypatch.setattr("app.services.ai_client.ai_available", lambda: True)
    monkeypatch.setattr("app.services.ai_client.generate_json", lambda *a, **k: [2, 1])
    items = [
        {"chunk_id": 1, "title": "A", "content": "alpha"},
        {"chunk_id": 2, "title": "B", "content": "beta"},
    ]
    ranked = rag.rerank(db_session, uid, items, "beta")
    assert [i["chunk_id"] for i in ranked] == [2, 1]
    assert _kinds(db_session, uid) == ["rerank"]


def test_query_rewrite_records_generation(db_session, uid, monkeypatch):
    from app.services.kb import query

    monkeypatch.setattr("app.services.ai_client.generate", lambda *a, **k: "machine learning")
    assert query._llm_rewrite(db_session, uid, "ML") == "machine learning"
    assert _kinds(db_session, uid) == ["rewrite"]


def test_query_rewrite_makes_no_model_call_when_budget_spent(db_session, uid, monkeypatch):
    from app.services.kb import query

    monkeypatch.setattr(settings, "KB_DAILY_GEN_LIMIT", 0)
    calls: list[tuple] = []
    monkeypatch.setattr(
        "app.services.ai_client.generate", lambda *a, **k: calls.append(a) or "machine learning"
    )
    assert query._llm_rewrite(db_session, uid, "ML") is None
    assert calls == [], "a spent daily cap must stop the rewrite before any model call"
    assert _kinds(db_session, uid) == []


def test_tag_proposal_records_generation(db_session, uid, monkeypatch):
    from app.services.kb import tagger

    monkeypatch.setattr(tagger, "ai_available", lambda: True)
    monkeypatch.setattr(tagger, "generate_json", lambda *a, **k: ["plants", "energy"])
    tagger.propose_tags(db_session, _doc(db_session, uid))
    assert _kinds(db_session, uid) == ["tags"]


def test_metadata_proposal_records_generation(db_session, uid, monkeypatch):
    from app.services.kb.metadata import core

    monkeypatch.setattr(
        core, "generate_json",
        lambda *a, **k: {"author": "Ann", "language": "en", "source_url": None},
    )
    core.propose_metadata(db_session, _doc(db_session, uid), use_llm=True, background=True)
    assert _kinds(db_session, uid) == ["index_metadata"]


def test_empty_model_result_records_nothing(db_session, uid, monkeypatch):
    from app.services.kb import concepts

    monkeypatch.setattr(concepts, "ai_available", lambda: True)
    monkeypatch.setattr(concepts, "generate_json", lambda *a, **k: None)
    concepts.extract_concepts(db_session, _doc(db_session, uid))
    assert _kinds(db_session, uid) == []


def test_local_only_refused_call_sends_nothing_and_records_nothing(db_session, uid, monkeypatch):
    from app.services import ai_client, ai_providers
    from app.services.kb import concepts

    sent: list[str] = []

    class _FakeRegistry:
        def active(self):
            return SimpleNamespace(name="remote", base_url="https://api.example.com", model="m", models=[])

        def generate(self, prompt, **kwargs):
            sent.append(prompt)
            return "[]"

    monkeypatch.setattr(settings, "KB_LOCAL_ONLY", True)
    monkeypatch.setattr(ai_providers, "get_registry", lambda: _FakeRegistry())
    monkeypatch.setattr(ai_client, "ai_available", lambda: True)
    concepts.extract_concepts(db_session, _doc(db_session, uid))
    assert sent == []
    assert _kinds(db_session, uid) == []


# ---------------------------------------------------------------------------
# F6: record_generation flush errors inside a caller-owned unit
# ---------------------------------------------------------------------------


def test_f6_record_generation_standalone_stays_best_effort(db_session, uid, monkeypatch):
    """Standalone KB callers keep the best-effort meter (swallow + rollback)."""
    from sqlalchemy.exc import OperationalError

    from app.services.kb import budget

    def boom():
        raise OperationalError("INSERT INTO kb_generation_log", {}, Exception("boom"))

    monkeypatch.setattr(db_session, "flush", boom)
    budget.record_generation(db_session, uid, "workflow")  # must never break the flow
    assert db_session.query(KbGenerationLog).filter_by(user_id=uid).count() == 0


def test_f6_record_generation_in_caller_owned_unit_propagates_without_rollback(
    db_session, uid, monkeypatch
):
    """F6: inside a caller-owned transaction the meter joins the unit: a flush
    error propagates and the caller's pending work is not rolled back."""
    from sqlalchemy import text
    from sqlalchemy.exc import OperationalError

    from app.models import Task
    from app.services.kb import budget
    from app.services.kb.day_window import local_today

    db = db_session
    db.execute(text("BEGIN IMMEDIATE"))
    task = Task(user_id=uid, title="F6 caller work", due_date=local_today(), status="Not started")
    db.add(task)
    db.flush()
    assert db.connection().connection.dbapi_connection.in_transaction is True

    def boom(*args, **kwargs):
        raise OperationalError("INSERT INTO kb_generation_log", {}, Exception("boom"))

    monkeypatch.setattr(db, "flush", boom)
    with pytest.raises(OperationalError):
        budget.record_generation(db, uid, "workflow")  # must propagate, not roll back

    assert db.connection().connection.dbapi_connection.in_transaction is True
    assert db.query(Task).filter_by(id=task.id).one().title == "F6 caller work"
    assert db.query(KbGenerationLog).filter_by(user_id=uid).count() == 0
    db.rollback()
