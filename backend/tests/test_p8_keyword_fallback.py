"""P8 W-M (G1): the keyword leg's min-match fallback in KbSearcher.keyword (services/kb/search.py).

The strict AND query runs first. Only when it returns fewer hits than the pool does a second query add chunks
that hold at least ceil(n/2) of the n query terms, after the AND hits. A full OR fallback is not used: it turns
off-topic refusals into results (PHASE8_REPORT.md section 6, W-M).
"""
from __future__ import annotations

import pytest
from sqlalchemy.orm import Session

from app.models import KbChunk, KbDocument
from app.services.kb.search import KbSearcher, _min_match_expression


@pytest.fixture(autouse=True)
def _disable_ai(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)


@pytest.fixture(autouse=True)
def _fts_index_for_this_engine(db_session):
    """Make sure this test's engine has its kb_fts table.

    ``fts._initialized_engines`` is keyed by ``id(engine)`` and never cleared. An earlier test in the same run can
    leave an id marked as indexed after its table is gone, and then keyword() returns [] (its error is swallowed).
    Re-registering the index here keeps these tests about the keyword leg.
    """
    from app.services.kb import fts

    bind = db_session.get_bind()
    fts._initialized_engines.discard(id(bind))
    fts.ensure_fts_schema_for(bind)


def _signup(client, uname="wm-user", email="wm@test.com") -> int:
    from app.services.security import decode_bearer_token

    resp = client.post(
        "/api/auth/signup",
        json={"name": "WM", "username": uname, "email": email, "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return decode_bearer_token(resp.json()["token"])["user_id"]


def _seed(db: Session, uid: int, title: str, text: str) -> int:
    doc = KbDocument(user_id=uid, title=title, content_hash=f"wm-{title}", status="indexed")
    db.add(doc)
    db.flush()
    chunk = KbChunk(user_id=uid, document_id=doc.id, seq=0, content=text, token_estimate=len(text) // 4)
    db.add(chunk)
    db.commit()
    return chunk.id


class TestMinMatchExpression:
    def test_single_word_has_no_fallback(self):
        assert _min_match_expression("tcp") == ""

    def test_quoted_grouped_or_operator_queries_keep_the_strict_query(self):
        assert _min_match_expression('"tcp handshake" syn') == ""
        assert _min_match_expression("(tcp OR udp) handshake") == ""
        assert _min_match_expression("tcp AND handshake") == ""

    def test_more_than_eight_terms_has_no_fallback(self):
        assert _min_match_expression("alpha bravo charlie delta echo foxtrot golf hotel india") == ""

    def test_three_terms_need_two_matches(self):
        expr = _min_match_expression("tcp handshake syn")
        # C(3, 2) = 3 clauses, each an AND of two prefixed terms, joined by OR
        assert expr.count(" OR ") == 2
        assert expr.count(" AND ") == 3


class TestKeywordFallback:
    def test_and_hits_rank_first_then_min_match_hits_and_one_term_notes_are_left_out(self, client, db_session):
        uid = _signup(client)
        all_four = _seed(db_session, uid, "a", "The tcp handshake uses syn and ack packets.")
        two_terms = _seed(db_session, uid, "b", "A tcp handshake starts with a request.")
        one_term = _seed(db_session, uid, "c", "A tcp window controls how much data flows.")

        hits = KbSearcher(db_session, uid).keyword("tcp handshake syn ack", limit=20)

        ids = [h["chunk_id"] for h in hits]
        assert ids == [all_four, two_terms]
        assert one_term not in ids

    def test_single_word_query_returns_every_note_with_the_word(self, client, db_session):
        uid = _signup(client, "wm-single", "wm-single@test.com")
        a = _seed(db_session, uid, "a", "tcp handshake")
        b = _seed(db_session, uid, "b", "tcp window")
        hits = KbSearcher(db_session, uid).keyword("tcp", limit=20)
        assert {h["chunk_id"] for h in hits} == {a, b}

    def test_strict_and_hits_already_fill_the_pool_so_no_fallback_runs(self, client, db_session):
        uid = _signup(client, "wm-full", "wm-full@test.com")
        ids = [_seed(db_session, uid, f"f{i}", "tcp handshake syn ack") for i in range(3)]
        partial = _seed(db_session, uid, "p", "tcp handshake only")
        hits = KbSearcher(db_session, uid).keyword("tcp handshake syn ack", limit=3)
        assert [h["chunk_id"] for h in hits] == ids
        assert partial not in [h["chunk_id"] for h in hits]
