"""P8-GD-A: a recommendation never shows an id or hash as its title.

A note stored with a uuid-hex title (an upload with no filename keeps its stored name) or with no
title at all must come out as a readable label, not the hash and not ``doc <id>``.
"""
from __future__ import annotations

import re
import uuid

from app.models import KbDocument
from app.services.kb import recommendations as rec_service
from app.services.security import decode_bearer_token

HEX_ID = re.compile(r"^[0-9a-f-]{16,}$", re.I)


def _signup(client, uname="gda-user", email="gda@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "GdA", "username": uname, "email": email, "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _user(client):
    token = _signup(client)
    return token, decode_bearer_token(token)["user_id"]


def _note(db, uid, title):
    doc = KbDocument(user_id=uid, title=title, status="changed", extracted_text="some words", doc_type="md")
    db.add(doc)
    db.flush()
    return doc


def _read_for(db, uid, doc):
    cands = [c for c in rec_service._read_candidates(db, uid) if c["target"] == doc.id]
    assert cands, "the un-summarized note is still recommended"
    return cands[0]


def test_human_title_keeps_a_real_title_and_replaces_ids_and_blanks():
    assert rec_service._human_title("Linked lists", "Untitled note") == "Linked lists"
    assert rec_service._human_title(uuid.uuid4().hex, "Untitled note") == "Untitled note"
    assert rec_service._human_title(str(uuid.uuid4()), "Untitled note") == "Untitled note"
    assert rec_service._human_title("   ", "Untitled note") == "Untitled note"
    assert rec_service._human_title(None, "Untitled note") == "Untitled note"


def test_read_candidate_with_a_hash_title_gets_a_readable_label(client, db_session):
    _, uid = _user(client)
    doc = _note(db_session, uid, "3f1c8a0e5b9d4e2f8a6c7d1e0b9a4c53")
    c = _read_for(db_session, uid, doc)
    assert c["title"] == "Untitled note"
    assert not HEX_ID.match(c["title"])
    assert c["evidence_sources"][0][2] == "Note: Untitled note"


def test_read_candidate_with_no_title_is_not_shown_as_an_id(client, db_session):
    _, uid = _user(client)
    doc = _note(db_session, uid, None)
    assert _read_for(db_session, uid, doc)["title"] == "Untitled note"


def test_read_candidate_keeps_a_real_title(client, db_session):
    _, uid = _user(client)
    doc = _note(db_session, uid, "Binary trees")
    assert _read_for(db_session, uid, doc)["title"] == "Binary trees"


def test_api_never_returns_a_hash_title(client, db_session):
    token, uid = _user(client)
    _note(db_session, uid, uuid.uuid4().hex)
    db_session.commit()
    r = client.get("/api/kb/recommendations?limit=5", headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 200, r.text
    for item in r.json()["items"]:
        assert not HEX_ID.match(item["title"]), item
