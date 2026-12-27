"""Regression: keyword retrieval must survive a rolled-back first FTS setup on the same engine.

The two tests are order-dependent by design (pytest runs them in file order). The first one makes
its first keyword search after an INSERT, so the FTS DDL runs inside the open transaction; the
db_session teardown then rolls that DDL back. The process-level "already set up" flag for the
engine stays set, so before the fix the second test's search hit "no such table: kb_fts" and
returned [].
"""

from app.models import KbChunk, KbDocument, User
from app.services.kb.search import KbSearcher

NOTE = "Photosynthesis converts light into chemical energy inside the chloroplast."


def _owner(db) -> int:
    return db.query(User.id).order_by(User.id).first()[0]


def test_first_keyword_search_runs_the_fts_ddl_inside_the_session(db_session):
    uid = _owner(db_session)
    # An INSERT opens the driver transaction, so the FTS DDL below joins it and is rolled back later.
    db_session.add(KbDocument(user_id=uid, title="Seed", content_hash="seed-hash", status="indexed"))
    db_session.flush()
    assert KbSearcher(db_session, uid).keyword("nothing indexed here") == []


def test_keyword_search_finds_notes_after_a_rolled_back_fts_setup(db_session):
    uid = _owner(db_session)
    doc = KbDocument(user_id=uid, title="Biology", content_hash="bio-hash", status="indexed")
    db_session.add(doc)
    db_session.flush()
    db_session.add(KbChunk(user_id=uid, document_id=doc.id, seq=0, content=NOTE, token_estimate=20))
    db_session.commit()

    hits = KbSearcher(db_session, uid).keyword("photosynthesis")

    assert hits, "the FTS index was not rebuilt after the earlier setup was rolled back"
    assert hits[0]["chunk_id"]
