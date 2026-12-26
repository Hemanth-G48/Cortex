"""P6-04: stable topic <-> concept links (``topic_concept_links``).

Behaviour under test: ``services/kb/gaps.py`` (``_topic_concept_index``, ``link_topic_concept``,
``backfill_name_match_links``) and the new ``TopicConceptLink`` table. Name equality is a suggestion
only; it never assigns a topic to a concept (spec §3.2). No existing test covers the link table.
"""
from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text

import app.models  # noqa: F401  (registers every model on Base.metadata)
from app import database
from app.database import Base, migrate_schema
from app.models import CurriculumSubject, KbConcept, Topic, TopicConceptLink, User
from app.services.kb.gaps import backfill_name_match_links, concept_gaps, link_topic_concept
from app.services.kb.mastery import log_event

W4_FIXTURE = Path(__file__).parent / "fixtures" / "w4" / "legacy_schema_ec2be26.sql"


def _user(db, tag: str) -> int:
    user = User(name=tag, username=tag, email=f"{tag}@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    return user.id


def _topic(db, uid: int, name: str) -> int:
    subject = db.query(CurriculumSubject).first()
    topic = Topic(
        user_id=uid, subject_id=subject.id, name=name,
        normalized_name=name.lower(), status="confirmed",
    )
    db.add(topic)
    db.commit()
    return topic.id


def _concept(db, uid: int, name: str) -> int:
    concept = KbConcept(user_id=uid, canonical_name=name)
    db.add(concept)
    db.commit()
    return concept.id


def _gap_evidence(db, uid: int, concept_id: int) -> int | None:
    for item in concept_gaps(db, uid, limit=100):
        if item["concept_id"] == concept_id:
            return item["evidence"]["quiz_errors"]
    return None  # not listed: no gap signal at all


def test_p6_gap_uses_link_when_present(db_session):
    uid = _user(db_session, "link_user")
    tid = _topic(db_session, uid, "Parsing")
    cid = _concept(db_session, uid, "Lexing")  # different name: only the link connects them
    link_topic_concept(db_session, uid, tid, cid, provenance="manual")
    log_event(db_session, uid, event_type="quiz", topic_id=tid, value=0.2)
    log_event(db_session, uid, event_type="quiz", topic_id=tid, value=0.3)
    db_session.commit()
    assert _gap_evidence(db_session, uid, cid) == 2


def test_p6_name_match_is_suggestion_only(db_session):
    uid = _user(db_session, "suggest_user")
    tid = _topic(db_session, uid, "Linear regression")
    cid = _concept(db_session, uid, "Linear regression")
    assert backfill_name_match_links(db_session, uid) == 1
    row = db_session.query(TopicConceptLink).filter_by(user_id=uid, topic_id=tid, concept_id=cid).one()
    assert row.provenance == "name_match"
    # The suggestion is stored, but it does not feed the gap: no quiz error is attributed to the concept.
    log_event(db_session, uid, event_type="quiz", topic_id=tid, value=0.2)
    log_event(db_session, uid, event_type="quiz", topic_id=tid, value=0.3)
    db_session.commit()
    assert _gap_evidence(db_session, uid, cid) in (0, None)


def test_p6_unmatched_topic_not_auto_assigned(db_session):
    uid = _user(db_session, "unmatched_user")
    tid = _topic(db_session, uid, "Parsing")
    cid = _concept(db_session, uid, "Compilers")  # no name match
    assert backfill_name_match_links(db_session, uid) == 0
    assert db_session.query(TopicConceptLink).filter_by(user_id=uid).count() == 0
    log_event(db_session, uid, event_type="quiz", topic_id=tid, value=0.2)
    log_event(db_session, uid, event_type="quiz", topic_id=tid, value=0.3)
    db_session.commit()
    assert _gap_evidence(db_session, uid, cid) in (0, None)


def test_p6_link_is_idempotent_and_validates_provenance(db_session):
    uid = _user(db_session, "idem_user")
    tid = _topic(db_session, uid, "Parsing")
    cid = _concept(db_session, uid, "Lexing")
    first = link_topic_concept(db_session, uid, tid, cid, provenance="manual")
    again = link_topic_concept(db_session, uid, tid, cid, provenance="manual")
    db_session.commit()
    assert first.id == again.id
    assert db_session.query(TopicConceptLink).filter_by(user_id=uid).count() == 1
    with pytest.raises(ValueError):
        link_topic_concept(db_session, uid, tid, cid, provenance="guess")


@pytest.fixture
def old_copy(tmp_path, monkeypatch):
    path = tmp_path / "w4_copy.db"
    raw = sqlite3.connect(path)
    try:
        raw.executescript(W4_FIXTURE.read_text(encoding="utf-8"))
    finally:
        raw.close()
    eng = create_engine(f"sqlite:///{path}")
    monkeypatch.setattr(database, "engine", eng)
    return eng


def test_p6_topic_concept_links_migration_old_schema(old_copy):
    def boot():
        Base.metadata.create_all(bind=old_copy)
        migrate_schema()
        Base.metadata.create_all(bind=old_copy)

    with old_copy.connect() as conn:
        assert "topic_concept_links" not in {
            r[0] for r in conn.execute(text("SELECT name FROM sqlite_master WHERE type='table'"))
        }
    boot()
    boot()  # second start is a no-op
    with old_copy.connect() as conn:
        cols = {r[1] for r in conn.execute(text("PRAGMA table_info(topic_concept_links)"))}
        assert {"id", "user_id", "topic_id", "concept_id", "provenance", "confidence", "created_at"} <= cols
        names = [r[0] for r in conn.execute(text("SELECT name FROM topics ORDER BY id")).fetchall()]
        assert names == ["Paging", "Scheduling"]  # legacy rows survive
        assert conn.execute(text("PRAGMA integrity_check")).scalar() == "ok"
