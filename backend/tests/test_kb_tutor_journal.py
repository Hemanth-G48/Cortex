"""F1 — a tutor session can be saved to the Learning Journal.

One journal entry per tutor session, found again by the tag ``tutor-session:<id>``.
A repeat save refreshes that entry; it never adds a second one.
"""
from __future__ import annotations

import pytest

from app.models import JournalEntry, TutorSession, User
from app.services.kb.tutor import save_message


@pytest.fixture(autouse=True)
def _disable_ai(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)


def _signup(client, db_session, uname, email):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Jo", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    db_session.commit()
    user = db_session.query(User).filter(User.username == uname).one()
    return resp.json()["token"], user.id


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _seed_session(db_session, user_id, turns):
    """Write a tutor session with the given (role, content, sources) turns."""
    session = TutorSession(user_id=user_id)
    db_session.add(session)
    db_session.flush()
    for role, content, sources in turns:
        save_message(db_session, user_id, session, role, content, sources)
    db_session.commit()
    return session.id


NOTE = [{"chunk_id": 1, "document_id": 1, "title": "Linear regression notes",
         "source_path": "/vault/linear.md", "snippet": "..."}]


def _tagged(db_session, user_id, session_id):
    db_session.expire_all()
    return (
        db_session.query(JournalEntry)
        .filter(JournalEntry.user_id == user_id, JournalEntry.tags == f"tutor-session:{session_id}")
        .all()
    )


def _all_tutor_tagged(db_session):
    db_session.expire_all()
    return db_session.query(JournalEntry).filter(JournalEntry.tags.like("tutor-session:%")).count()


def test_save_creates_one_entry_with_summary_and_lists_in_journal(client, db_session):
    token, uid = _signup(client, db_session, "tj-a", "tj-a@test.com")
    sid = _seed_session(db_session, uid, [
        ("user", "What is regression?", None),
        ("assistant", "Regression predicts a number from inputs. It fits a line.", NOTE),
    ])

    resp = client.post(f"/api/kb/tutor/sessions/{sid}/journal", headers=_auth(token))

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["created"] is True
    entries = _tagged(db_session, uid, sid)
    assert len(entries) == 1
    assert entries[0].id == body["id"]
    content = entries[0].content
    assert "What is regression?" in content
    assert "Regression predicts a number from inputs." in content
    assert "Linear regression notes" in content
    listed = client.get("/api/journal-entries").json()
    assert body["id"] in [e["id"] for e in listed]


def test_repeat_save_updates_the_same_entry(client, db_session):
    token, uid = _signup(client, db_session, "tj-b", "tj-b@test.com")
    sid = _seed_session(db_session, uid, [
        ("user", "What is regression?", None),
        ("assistant", "Regression predicts a number.", NOTE),
    ])
    first = client.post(f"/api/kb/tutor/sessions/{sid}/journal", headers=_auth(token)).json()

    save_message(db_session, uid, db_session.get(TutorSession, sid), "user", "Show an example.")
    db_session.commit()
    second = client.post(f"/api/kb/tutor/sessions/{sid}/journal", headers=_auth(token))

    assert second.status_code == 200, second.text
    assert second.json()["id"] == first["id"]
    assert second.json()["created"] is False
    entries = _tagged(db_session, uid, sid)
    assert len(entries) == 1
    assert "Show an example." in entries[0].content


def test_foreign_session_is_404_and_writes_nothing(client, db_session):
    token_a, uid_a = _signup(client, db_session, "tj-c", "tj-c@test.com")
    token_b, _uid_b = _signup(client, db_session, "tj-d", "tj-d@test.com")
    sid = _seed_session(db_session, uid_a, [("user", "Hi", None), ("assistant", "Hello.", None)])

    resp = client.post(f"/api/kb/tutor/sessions/{sid}/journal", headers=_auth(token_b))

    assert resp.status_code == 404
    assert _tagged(db_session, uid_a, sid) == []
    assert _all_tutor_tagged(db_session) == 0


def test_empty_session_is_rejected_without_writing(client, db_session):
    token, uid = _signup(client, db_session, "tj-e", "tj-e@test.com")
    sid = _seed_session(db_session, uid, [])

    resp = client.post(f"/api/kb/tutor/sessions/{sid}/journal", headers=_auth(token))

    assert resp.status_code == 400
    assert _all_tutor_tagged(db_session) == 0


def test_existing_entry_for_other_session_id_is_not_reused(client, db_session):
    """Tag match is exact: ``tutor-session:<id>0`` must not stand in for session <id>."""
    token, uid = _signup(client, db_session, "tj-f", "tj-f@test.com")
    sid = _seed_session(db_session, uid, [("user", "Q?", None), ("assistant", "A.", None)])
    db_session.add(JournalEntry(user_id=uid, date=db_session.get(TutorSession, sid).created_at.date(),
                                content="other", tags=f"tutor-session:{sid}0"))
    db_session.commit()

    resp = client.post(f"/api/kb/tutor/sessions/{sid}/journal", headers=_auth(token))

    assert resp.status_code == 200, resp.text
    assert resp.json()["created"] is True
    assert len(_tagged(db_session, uid, sid)) == 1
