"""W1-2: the folder sweep marks only folder files as deleted (SB-2).

Module under test: ``app.services.kb.scanner.scan_source`` (the sweep). Uploads
and web clips are stored under ``UPLOAD_DIR`` with a generated name and carry
the same ``source_id``, so a full scan must not treat them as vanished files.
``UPLOAD_DIR`` may sit outside the vault or inside it; both layouts are tested.
"""

from __future__ import annotations

import uuid

import pytest

from app.config import settings
from app.models import KbDocument, KbSource, User
from app.services.kb.pipeline import ingest_document
from app.services.kb.scanner import scan_and_ingest

NOTE = "# Folder note\n\nAlpha folder note body text.\n"
LAYOUTS = ["outside_vault", "inside_vault"]


@pytest.fixture
def sweep_env(db_session, tmp_path, monkeypatch):
    """A vault with one folder note, plus UPLOAD_DIR in the requested layout."""

    def make(layout: str):
        vault = tmp_path / "vault"
        uploads = tmp_path / "uploads" if layout == "outside_vault" else vault / "uploads"
        vault.mkdir(exist_ok=True)
        uploads.mkdir(parents=True, exist_ok=True)
        monkeypatch.setattr(settings, "UPLOAD_DIR", str(uploads))
        (vault / "folder.md").write_text(NOTE)

        user = User(name="sweep", username="sweep", email="sweep@test.com", role="student")
        db_session.add(user)
        db_session.commit()
        src = KbSource(user_id=user.id, name="notes", source_type="vault_folder",
                       root_path=str(vault), enabled=True)
        db_session.add(src)
        db_session.commit()
        scan_and_ingest(db_session, src.id)
        return {"vault": vault, "uploads": uploads, "src": src, "user_id": user.id}

    return make


def _store(db, env, title: str, text: str) -> int:
    """Store a file under UPLOAD_DIR the way uploads and web clips do, then ingest it."""
    stored = f"{uuid.uuid4().hex}.md"
    (env["uploads"] / stored).write_text(text)
    doc = KbDocument(
        user_id=env["user_id"], source_id=env["src"].id, path_rel=stored,
        file_path=str(env["uploads"] / stored), title=title, doc_type="md", status="new",
    )
    db.add(doc)
    db.commit()
    ingest_document(db, doc)
    return doc.id


def _status(db, doc_id: int) -> str:
    db.expire_all()
    return db.query(KbDocument.status).filter(KbDocument.id == doc_id).scalar()


def _folder_id(db, path_rel: str) -> int:
    return db.query(KbDocument.id).filter(KbDocument.path_rel == path_rel).scalar()


@pytest.mark.parametrize("layout", LAYOUTS)
def test_full_scan_keeps_uploaded_document(db_session, sweep_env, layout):
    env = sweep_env(layout)
    upload_id = _store(db_session, env, "Uploaded scan", "# Uploaded scan\n\nBeta uploaded body.\n")
    before = _status(db_session, upload_id)
    assert before != "deleted"

    scan_and_ingest(db_session, env["src"].id)  # full scan, no file changed

    assert _status(db_session, upload_id) == before


@pytest.mark.parametrize("layout", LAYOUTS)
def test_full_scan_keeps_web_clip(db_session, sweep_env, layout):
    # web_clip.py stores a clip exactly like an upload: os.path.join(UPLOAD_DIR, stored_name).
    env = sweep_env(layout)
    clip_id = _store(db_session, env, "Clip", "# Clip\n\nGamma clipped article text.\n")

    scan_and_ingest(db_session, env["src"].id)

    assert _status(db_session, clip_id) != "deleted"


@pytest.mark.parametrize("layout", LAYOUTS)
def test_full_scan_still_deletes_vanished_folder_file(db_session, sweep_env, layout):
    env = sweep_env(layout)
    upload_id = _store(db_session, env, "Uploaded scan", "# Uploaded scan\n\nBeta uploaded body.\n")
    folder_id = _folder_id(db_session, "folder.md")

    (env["vault"] / "folder.md").unlink()
    scan_and_ingest(db_session, env["src"].id)

    assert _status(db_session, folder_id) == "deleted"
    assert _status(db_session, upload_id) != "deleted"


def test_uploads_inside_vault_are_not_indexed_as_folder_files(db_session, sweep_env):
    # With UPLOAD_DIR under the vault, the folder walk reaches the stored file
    # too. It is app storage, not a folder note, so no ``uploads/...`` row may appear.
    env = sweep_env("inside_vault")
    _store(db_session, env, "Uploaded scan", "# Uploaded scan\n\nBeta uploaded body.\n")

    scan_and_ingest(db_session, env["src"].id)

    rows = db_session.query(KbDocument.path_rel).filter(
        KbDocument.source_id == env["src"].id, KbDocument.path_rel.like("uploads/%")
    ).all()
    assert rows == []
