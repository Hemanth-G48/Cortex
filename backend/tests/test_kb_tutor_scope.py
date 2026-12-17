"""Phase 5 W5-3: a Tutor turn can be scoped to one note (document_id). Retrieval uses the existing SearchFilters."""
from __future__ import annotations

import pytest


@pytest.fixture(autouse=True)
def _disable_ai(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)


def _signup(client, db_session, uname, email):
    resp = client.post(
        "/api/auth/signup",
        json={"name": uname, "username": uname, "email": email, "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    db_session.commit()
    return resp.json()["token"]


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _scan(client, token, root):
    resp = client.post(
        "/api/kb/sources",
        json={"name": "Vault", "source_type": "vault_folder", "root_path": str(root)},
        headers=_auth(token),
    )
    assert resp.status_code == 201, resp.text
    scan = client.post(f"/api/kb/sources/{resp.json()['id']}/scan", headers=_auth(token))
    assert scan.status_code == 200, scan.text


def _doc_id(db_session, user_id, name):
    from app.models import KbDocument

    docs = db_session.query(KbDocument).filter(KbDocument.user_id == user_id).all()
    return next(d.id for d in docs if d.path_rel.endswith(name))


def test_tutor_scoped_to_document_returns_only_that_document(client, db_session, tmp_path):
    from app.services.security import decode_bearer_token

    token = _signup(client, db_session, "scope-a", "scope-a@test.com")
    user_id = decode_bearer_token(token)["user_id"]
    (tmp_path / "a.md").write_text("Gradient descent steps down the loss.")
    (tmp_path / "b.md").write_text("Gradient descent also appears in these other notes about the loss.")
    _scan(client, token, tmp_path)
    doc_a = _doc_id(db_session, user_id, "a.md")
    doc_b = _doc_id(db_session, user_id, "b.md")
    assert doc_a != doc_b

    r = client.post(
        "/api/kb/tutor/chat",
        json={"message": "gradient descent loss", "document_id": doc_a},
        headers=_auth(token),
    )
    assert r.status_code == 200, r.text
    retrieved_docs = {item["document_id"] for item in r.json()["retrieved"]}
    assert retrieved_docs == {doc_a}, "a scoped turn must not retrieve other notes"


def test_tutor_rejects_document_of_another_user(client, db_session, tmp_path):
    from app.services.security import decode_bearer_token

    owner_dir = tmp_path / "owner"
    owner_dir.mkdir()
    (owner_dir / "a.md").write_text("Gradient descent steps down the loss.")
    token_owner = _signup(client, db_session, "scope-owner", "scope-owner@test.com")
    _scan(client, token_owner, owner_dir)
    owner_id = decode_bearer_token(token_owner)["user_id"]
    doc = _doc_id(db_session, owner_id, "a.md")

    token_other = _signup(client, db_session, "scope-other", "scope-other@test.com")
    r = client.post(
        "/api/kb/tutor/chat",
        json={"message": "gradient descent loss", "document_id": doc},
        headers=_auth(token_other),
    )
    assert r.status_code == 404, r.text
