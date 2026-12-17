"""W6b-2: an unapproved ``kind="auto"`` tag does not drive search filters or the graph.

An AI-proposed tag is ``provenance="ai"`` until the user applies it, and apply sets it to
``manual``. Rule and manual tags keep working. Default applied by the orchestrator (D13),
owner not yet decided.
"""

from __future__ import annotations

import pytest

from app.models import KbChunk, KbDocument, KbDocumentTag, KbTag
from app.services.kb.graph import build_graph
from app.services.kb.search import KbSearcher, SearchFilters
from app.services.kb.tagger import apply_tags
from app.services.security import decode_bearer_token

TEXT = "photosynthesis converts light into chemical energy"


def _signup(client, uname="approval-user", email="approval@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Approval", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return decode_bearer_token(resp.json()["token"])["user_id"]


@pytest.fixture
def uid(client, db_session):
    return _signup(client)


def _doc(db, uid, title):
    doc = KbDocument(
        user_id=uid, title=title, doc_type="md", extracted_text=TEXT,
        content_hash=f"h-{title}", status="ready", char_count=len(TEXT),
        path_rel=f"{title}.md",
    )
    db.add(doc)
    db.flush()
    db.add(KbChunk(
        user_id=uid, document_id=doc.id, seq=0, content=TEXT,
        char_start=0, char_end=len(TEXT), token_estimate=len(TEXT) // 4,
    ))
    db.commit()
    return doc


def _tag(db, uid, name, kind):
    tag = KbTag(user_id=uid, name=name, kind=kind)
    db.add(tag)
    db.commit()
    return tag


def _link(db, uid, doc, tag, provenance):
    db.add(KbDocumentTag(user_id=uid, document_id=doc.id, tag_id=tag.id, provenance=provenance))
    db.commit()


def _search_titles(db, uid, tag):
    result = KbSearcher(db, uid).search(
        "photosynthesis", mode="keyword", filters=SearchFilters(tag=tag)
    )
    return {i["title"] for i in result["items"]}


def _graph_labels(db, uid, tag):
    return {n["label"] for n in build_graph(db, uid, tag=tag)["nodes"]}


def test_unapproved_auto_tag_not_used_in_filters(db_session, uid):
    proposed = _doc(db_session, uid, "Proposed")
    applied = _doc(db_session, uid, "Applied")
    tag = _tag(db_session, uid, "alpha", kind="auto")
    _link(db_session, uid, proposed, tag, provenance="ai")
    _link(db_session, uid, applied, tag, provenance="manual")

    assert _search_titles(db_session, uid, "alpha") == {"Applied"}


def test_unapproved_auto_tag_not_used_in_graph(db_session, uid):
    proposed = _doc(db_session, uid, "Proposed")
    applied = _doc(db_session, uid, "Applied")
    tag = _tag(db_session, uid, "alpha", kind="auto")
    _link(db_session, uid, proposed, tag, provenance="ai")
    _link(db_session, uid, applied, tag, provenance="manual")

    assert _graph_labels(db_session, uid, "alpha") == {"Applied"}


def test_applying_an_auto_tag_makes_it_drive_filters(db_session, uid):
    doc = _doc(db_session, uid, "Proposed")
    tag = _tag(db_session, uid, "alpha", kind="auto")
    _link(db_session, uid, doc, tag, provenance="ai")
    assert _search_titles(db_session, uid, "alpha") == set()

    apply_tags(db_session, doc, [tag.id])
    db_session.commit()  # the apply route commits; search reads committed rows

    assert _search_titles(db_session, uid, "alpha") == {"Proposed"}


def test_rule_tag_still_drives_filters(db_session, uid):
    doc = _doc(db_session, uid, "Inline")
    tag = _tag(db_session, uid, "beta", kind="inline")
    _link(db_session, uid, doc, tag, provenance="rule")

    assert _search_titles(db_session, uid, "beta") == {"Inline"}
    assert _graph_labels(db_session, uid, "beta") == {"Inline"}
