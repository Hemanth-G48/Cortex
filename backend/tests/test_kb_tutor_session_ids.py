"""H8 — tutor session_id must name one of the caller's own sessions.

A foreign or nonexistent session_id is rejected with 404 and nothing is
written. Before the fix it was silently replaced with a new session.
"""
from __future__ import annotations

import pytest

NONEXISTENT_SESSION = 987654


@pytest.fixture(autouse=True)
def _disable_ai(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)


def _signup(client, db_session, uname, email):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Sid", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    db_session.commit()
    return resp.json()["token"]


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _scan_md(client, token, root, texts):
    for i, text in enumerate(texts):
        (root / f"doc{i}.md").write_text(text)
    resp = client.post(
        "/api/kb/sources",
        json={"name": "Vault", "source_type": "vault_folder", "root_path": str(root)},
        headers=_auth(token),
    )
    assert resp.status_code == 201, resp.text
    scan = client.post(f"/api/kb/sources/{resp.json()['id']}/scan", headers=_auth(token))
    assert scan.status_code == 200, scan.text


def _session_and_message_counts(db_session):
    from app.models import TutorMessage, TutorSession

    db_session.expire_all()
    return (
        db_session.query(TutorSession).count(),
        db_session.query(TutorMessage).count(),
    )


@pytest.fixture
def two_users_with_session(client, db_session, tmp_path):
    """User A owns a tutor session; user B is the foreign caller."""
    token_a = _signup(client, db_session, "sid-a", "sid-a@test.com")
    token_b = _signup(client, db_session, "sid-b", "sid-b@test.com")
    _scan_md(client, token_a, tmp_path, ["Linear regression predicts targets."])
    first = client.post(
        "/api/kb/tutor/chat",
        json={"message": "What is regression?"},
        headers=_auth(token_a),
    )
    assert first.status_code == 200, first.text
    return token_a, token_b, first.json()["session_id"]


def test_chat_with_foreign_session_id_is_404_and_writes_nothing(
    client, db_session, two_users_with_session
):
    _token_a, token_b, foreign_session = two_users_with_session
    before = _session_and_message_counts(db_session)

    r = client.post(
        "/api/kb/tutor/chat",
        json={"message": "Can I borrow that session?", "session_id": foreign_session},
        headers=_auth(token_b),
    )

    assert r.status_code == 404, r.text
    assert _session_and_message_counts(db_session) == before


def test_chat_with_nonexistent_session_id_is_404_and_writes_nothing(
    client, db_session, two_users_with_session
):
    _token_a, token_b, _foreign = two_users_with_session
    before = _session_and_message_counts(db_session)

    r = client.post(
        "/api/kb/tutor/chat",
        json={"message": "Hello?", "session_id": NONEXISTENT_SESSION},
        headers=_auth(token_b),
    )

    assert r.status_code == 404, r.text
    assert _session_and_message_counts(db_session) == before


def test_doubt_with_foreign_session_id_is_404_and_writes_nothing(
    client, db_session, two_users_with_session
):
    from app.models import LearningEvent

    _token_a, token_b, foreign_session = two_users_with_session
    before = _session_and_message_counts(db_session)
    doubts_before = db_session.query(LearningEvent).filter(LearningEvent.event_type == "doubt").count()

    r = client.post(
        "/api/kb/tutor/doubt",
        json={"question": "Why does this fail?", "session_id": foreign_session},
        headers=_auth(token_b),
    )

    assert r.status_code == 404, r.text
    assert _session_and_message_counts(db_session) == before
    db_session.expire_all()
    assert db_session.query(LearningEvent).filter(LearningEvent.event_type == "doubt").count() == doubts_before


def test_doubt_with_nonexistent_session_id_is_404_and_writes_nothing(
    client, db_session, two_users_with_session
):
    _token_a, token_b, _foreign = two_users_with_session
    before = _session_and_message_counts(db_session)

    r = client.post(
        "/api/kb/tutor/doubt",
        json={"question": "Why does this fail?", "session_id": NONEXISTENT_SESSION},
        headers=_auth(token_b),
    )

    assert r.status_code == 404, r.text
    assert _session_and_message_counts(db_session) == before


def test_chat_with_own_session_id_still_continues_it(client, db_session, two_users_with_session):
    token_a, _token_b, own_session = two_users_with_session
    before = _session_and_message_counts(db_session)

    r = client.post(
        "/api/kb/tutor/chat",
        json={"message": "And gradient descent?", "session_id": own_session},
        headers=_auth(token_a),
    )

    assert r.status_code == 200, r.text
    assert r.json()["session_id"] == own_session
    after = _session_and_message_counts(db_session)
    assert after[0] == before[0], "no new session may be created"
    assert after[1] > before[1]
