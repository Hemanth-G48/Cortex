"""H7 — note → KB mirror: embedding, refresh, stable root, cleanup."""
from __future__ import annotations

import os

import pytest

from app.config import settings
from app.models import KbChunk, KbDocument, KbSource, Note
from app.routers import notes as notes_router

MIRROR_SOURCE = notes_router.APP_NOTES_SOURCE_NAME


def _mirror_path(note_id: int) -> str:
    return f"{notes_router.APP_NOTES_REL}/{note_id}.md"


def _create_note(client, title="Mirror me", content="Original body"):
    resp = client.post(
        "/api/notes",
        json={
            "title": title,
            "course_id": 1,
            "content": content,
            "created_date": "2026-07-29",
        },
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


def _update_note(client, note_id: int, title="Mirror me", content="Original body"):
    resp = client.put(
        f"/api/notes/{note_id}",
        json={
            "title": title,
            "course_id": 1,
            "content": content,
            "created_date": "2026-07-29",
        },
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


@pytest.fixture
def mirror_calls(monkeypatch):
    """Capture embed/refresh calls without invoking the embedding model or job."""
    embedded: list[tuple[int, list[int]]] = []
    refreshed: list[tuple[int, list[int]]] = []

    def fake_embed(db, user_id, doc_ids):
        # The embed stage must see the freshly re-chunked content, i.e. it is
        # called after ingest_document/re_chunk (which clears stale vectors).
        for doc_id in doc_ids:
            chunks = db.query(KbChunk).filter(KbChunk.document_id == doc_id).all()
            assert chunks, "embed_after_ingest must run after chunks are written"
        embedded.append((user_id, list(doc_ids)))
        return {}

    def fake_refresh(db, user_id, doc_ids=None, **kwargs):
        refreshed.append((user_id, list(doc_ids or [])))
        return None

    monkeypatch.setattr(notes_router, "embed_after_ingest", fake_embed)
    monkeypatch.setattr(notes_router.lifecycle, "schedule_refresh", fake_refresh)
    return embedded, refreshed


def test_create_note_mirrors_embeds_and_schedules_refresh(client, db_session, mirror_calls):
    embedded, refreshed = mirror_calls
    note = _create_note(client)

    doc = (
        db_session.query(KbDocument)
        .filter(KbDocument.path_rel == _mirror_path(note["id"]))
        .one()
    )
    assert doc.status == "unchanged"
    assert "Original body" in (doc.extracted_text or "")
    assert db_session.query(KbChunk).filter(KbChunk.document_id == doc.id).count() >= 1

    assert embedded == [(doc.user_id, [doc.id])]
    assert refreshed == [(doc.user_id, [doc.id])]

    src = db_session.query(KbSource).filter(KbSource.name == MIRROR_SOURCE).one()
    expected_root = os.path.join(settings.UPLOAD_DIR, "second_brain", "app-notes")
    assert src.root_path == expected_root
    assert os.path.isdir(expected_root)
    assert os.path.commonpath(
        [os.path.abspath(src.root_path), os.path.abspath(settings.UPLOAD_DIR)]
    ) == os.path.abspath(settings.UPLOAD_DIR)


def test_existing_legacy_source_root_is_moved_under_settings(client, db_session, mirror_calls):
    db_session.add(
        KbSource(
            user_id=1,
            name=MIRROR_SOURCE,
            source_type="vault_folder",
            root_path=os.path.join("second_brain", "app-notes"),
            enabled=True,
        )
    )
    db_session.commit()

    note = _create_note(client, title="Legacy root")
    assert note["id"]

    db_session.expire_all()
    src = db_session.query(KbSource).filter(KbSource.name == MIRROR_SOURCE).one()
    assert src.root_path == os.path.join(settings.UPLOAD_DIR, "second_brain", "app-notes")


def test_update_changed_note_re_mirrors_same_document_and_re_embeds(
    client, db_session, mirror_calls
):
    embedded, refreshed = mirror_calls
    note = _create_note(client)
    doc = (
        db_session.query(KbDocument)
        .filter(KbDocument.path_rel == _mirror_path(note["id"]))
        .one()
    )
    original_doc_id = doc.id
    embedded.clear()
    refreshed.clear()

    _update_note(client, note["id"], content="Updated body")

    db_session.expire_all()
    docs = (
        db_session.query(KbDocument)
        .filter(KbDocument.path_rel == _mirror_path(note["id"]))
        .all()
    )
    assert len(docs) == 1
    updated = docs[0]
    assert updated.id == original_doc_id
    assert "Updated body" in (updated.extracted_text or "")
    assert "Original body" not in (updated.extracted_text or "")
    chunks = db_session.query(KbChunk).filter(KbChunk.document_id == updated.id).all()
    assert chunks
    assert "Updated body" in " ".join(c.content for c in chunks)
    assert embedded == [(updated.user_id, [updated.id])]
    assert refreshed == [(updated.user_id, [updated.id])]


def test_unchanged_note_content_is_not_re_mirrored(client, db_session, mirror_calls):
    embedded, refreshed = mirror_calls
    note = _create_note(client)
    doc = (
        db_session.query(KbDocument)
        .filter(KbDocument.path_rel == _mirror_path(note["id"]))
        .one()
    )
    indexed_at = doc.indexed_at
    embedded.clear()
    refreshed.clear()

    _update_note(client, note["id"])

    assert embedded == []
    assert refreshed == []
    db_session.expire_all()
    unchanged = (
        db_session.query(KbDocument)
        .filter(KbDocument.path_rel == _mirror_path(note["id"]))
        .one()
    )
    assert unchanged.id == doc.id
    assert unchanged.indexed_at == indexed_at


def test_delete_note_removes_mirror_and_chunks(client, db_session, mirror_calls):
    note = _create_note(client)
    doc = (
        db_session.query(KbDocument)
        .filter(KbDocument.path_rel == _mirror_path(note["id"]))
        .one()
    )
    doc_id = doc.id
    assert db_session.query(KbChunk).filter(KbChunk.document_id == doc_id).count() >= 1

    resp = client.delete(f"/api/notes/{note['id']}")
    assert resp.status_code == 200, resp.text

    db_session.expire_all()
    assert db_session.query(KbDocument).filter(KbDocument.id == doc_id).first() is None
    assert db_session.query(KbChunk).filter(KbChunk.document_id == doc_id).count() == 0


def test_embedding_failure_is_non_fatal_for_note_crud(client, db_session, monkeypatch):
    monkeypatch.setattr(notes_router.lifecycle, "schedule_refresh", lambda *a, **k: None)

    def boom(*args, **kwargs):
        raise RuntimeError("embedding offline")

    monkeypatch.setattr(notes_router, "embed_after_ingest", boom)

    note = _create_note(client, title="Still saved", content="Body survives")
    assert db_session.query(Note).filter(Note.id == note["id"]).first() is not None


def test_refresh_scheduling_failure_is_non_fatal(client, db_session, monkeypatch):
    embedded = []
    monkeypatch.setattr(
        notes_router,
        "embed_after_ingest",
        lambda db, uid, ids: embedded.append((uid, list(ids))) or {},
    )

    def boom(*args, **kwargs):
        raise RuntimeError("job queue down")

    monkeypatch.setattr(notes_router.lifecycle, "schedule_refresh", boom)

    note = _create_note(client, title="Queue down", content="Body")
    doc = (
        db_session.query(KbDocument)
        .filter(KbDocument.path_rel == _mirror_path(note["id"]))
        .one()
    )
    assert embedded == [(doc.user_id, [doc.id])]


def test_delete_removes_only_the_owners_mirror_document(client, db_session, mirror_calls):
    """H7: deleting a note must not remove another user's document at the same path."""
    from sqlalchemy import func

    from app.models import User

    other = User(name="Other", username="other-mirror", email="other-mirror@test.com", role="student")
    db_session.add(other)
    db_session.commit()
    other_src = KbSource(
        user_id=other.id,
        name="Other vault",
        source_type="vault_folder",
        root_path="/tmp/other-vault",
        enabled=True,
    )
    db_session.add(other_src)
    db_session.commit()

    # Another user's document at the path the next note will get. Its id is lower
    # than the owner's mirror, so an unscoped lookup returns it first.
    next_note_id = (db_session.query(func.max(Note.id)).scalar() or 0) + 1
    foreign = KbDocument(
        user_id=other.id,
        source_id=other_src.id,
        path_rel=_mirror_path(next_note_id),
        title="Foreign",
        doc_type="md",
        status="new",
    )
    db_session.add(foreign)
    db_session.commit()
    foreign_id = foreign.id

    note = _create_note(client)
    assert note["id"] == next_note_id
    owner_doc = (
        db_session.query(KbDocument)
        .filter(KbDocument.user_id != other.id, KbDocument.path_rel == _mirror_path(note["id"]))
        .one()
    )
    owner_doc_id = owner_doc.id
    assert owner_doc_id > foreign_id

    resp = client.delete(f"/api/notes/{note['id']}")
    assert resp.status_code == 200, resp.text

    db_session.expire_all()
    assert db_session.query(KbDocument).filter(KbDocument.id == owner_doc_id).first() is None
    assert db_session.query(KbDocument).filter(KbDocument.id == foreign_id).first() is not None


def _digest(note_id: int, title: str, content: str) -> str:
    """The mirror digest: the note's document path plus its markdown body."""
    from app.services.kb import KbService

    body = f"{notes_router.APP_NOTES_REL}/{note_id}.md\n# {title}\n\n{content}\n"
    return KbService.content_hash(body.encode("utf-8"))


def test_two_notes_with_identical_title_and_body_both_mirror(client, db_session, mirror_calls):
    """Two notes with the same title and body must both save and both mirror."""
    first = _create_note(client, title="Untitled", content="Same body")
    second = _create_note(client, title="Untitled", content="Same body")

    assert first["id"] != second["id"]
    db_session.expire_all()
    for note in (first, second):
        assert db_session.get(Note, note["id"]) is not None
        doc = (
            db_session.query(KbDocument)
            .filter(KbDocument.path_rel == _mirror_path(note["id"]))
            .one()
        )
        assert "Same body" in (doc.extracted_text or "")
        assert doc.content_hash == _digest(note["id"], "Untitled", "Same body")


def test_failed_ingest_is_retried_by_next_save_of_unchanged_note(
    client, db_session, mirror_calls, monkeypatch
):
    """H7: a failed mirror ingest must not be remembered as up to date."""
    embedded, _ = mirror_calls
    real_ingest = notes_router.ingest_document
    ingest_calls: list[int] = []

    def flaky_ingest(db, doc):
        ingest_calls.append(doc.id)
        if len(ingest_calls) == 1:
            return {"status": "failed", "chunks": 0}
        return real_ingest(db, doc)

    monkeypatch.setattr(notes_router, "ingest_document", flaky_ingest)

    note = _create_note(client, title="Retry me", content="Keep this body")
    _update_note(client, note["id"], title="Retry me", content="Keep this body")

    assert len(ingest_calls) == 2, "unchanged save must retry the failed mirror"
    db_session.expire_all()
    doc = db_session.query(KbDocument).filter(KbDocument.path_rel == _mirror_path(note["id"])).one()
    assert doc.content_hash == _digest(note["id"], "Retry me", "Keep this body")
    assert embedded == [(doc.user_id, [doc.id])]
    saved = db_session.query(Note).filter(Note.id == note["id"]).one()
    assert saved.title == "Retry me" and saved.content == "Keep this body"


@pytest.mark.parametrize("failure", ["returns_error", "raises"])
def test_failed_embed_is_retried_by_next_save_of_unchanged_note(
    client, db_session, monkeypatch, failure
):
    """H7: a failed embed leaves the mirror unrecorded so the next save retries it."""
    monkeypatch.setattr(notes_router.lifecycle, "schedule_refresh", lambda *a, **k: None)
    embed_calls: list[list[int]] = []

    def flaky_embed(db, user_id, doc_ids):
        embed_calls.append(list(doc_ids))
        if len(embed_calls) == 1:
            if failure == "raises":
                raise RuntimeError("embedding offline")
            return {"error": "embedding offline"}
        return {}

    monkeypatch.setattr(notes_router, "embed_after_ingest", flaky_embed)

    note = _create_note(client, title="Embed retry", content="Body text")
    _update_note(client, note["id"], title="Embed retry", content="Body text")

    assert len(embed_calls) == 2, "unchanged save must re-embed after a failed embed"
    db_session.expire_all()
    doc = db_session.query(KbDocument).filter(KbDocument.path_rel == _mirror_path(note["id"])).one()
    assert doc.content_hash == _digest(note["id"], "Embed retry", "Body text")
    saved = db_session.query(Note).filter(Note.id == note["id"]).one()
    assert saved.content == "Body text"
