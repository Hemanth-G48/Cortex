"""W1-2: the folder sweep marks only folder files as deleted (SB-2).

Module under test: ``app.services.kb.scanner.scan_source`` (the sweep). Uploads
and web clips are stored under ``UPLOAD_DIR`` with a generated name and carry
the same ``source_id``, so a full scan must not treat them as vanished files.
"""

from __future__ import annotations

import uuid

from app.config import settings
from app.models import KbDocument, KbSource, User
from app.services.kb.pipeline import ingest_document
from app.services.kb.scanner import scan_and_ingest

NOTE = "# Folder note\n\nAlpha folder note body text.\n"
UPLOAD = "# Uploaded scan\n\nBeta uploaded scan body text.\n"


def _setup(db, tmp_path, monkeypatch):
    vault = tmp_path / "vault"
    uploads = tmp_path / "uploads"
    vault.mkdir()
    uploads.mkdir()
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(uploads))
    (vault / "folder.md").write_text(NOTE)

    user = User(name="sweep", username="sweep", email="sweep@test.com", role="student")
    db.add(user)
    db.commit()
    src = KbSource(user_id=user.id, name="notes", source_type="vault_folder", root_path=str(vault), enabled=True)
    db.add(src)
    db.commit()
    scan_and_ingest(db, src.id)

    # The same steps as routers/kb_documents.py: store the file under UPLOAD_DIR,
    # create the row with the source attached, then ingest it.
    stored = f"{uuid.uuid4().hex}.md"
    (uploads / stored).write_text(UPLOAD)
    doc = KbDocument(
        user_id=user.id, source_id=src.id, path_rel=stored, file_path=str(uploads / stored),
        title="Uploaded scan", doc_type="md", status="new",
    )
    db.add(doc)
    db.commit()
    ingest_document(db, doc)
    db.expire_all()
    return src, db.query(KbDocument).filter(KbDocument.path_rel == stored).one().id


def _status(db, doc_id: int) -> str:
    db.expire_all()
    return db.query(KbDocument.status).filter(KbDocument.id == doc_id).scalar()


def test_full_scan_keeps_uploaded_document(db_session, tmp_path, monkeypatch):
    src, upload_id = _setup(db_session, tmp_path, monkeypatch)
    before = _status(db_session, upload_id)
    assert before != "deleted"

    scan_and_ingest(db_session, src.id)  # full scan, no file changed

    assert _status(db_session, upload_id) == before


def test_full_scan_still_deletes_vanished_folder_file(db_session, tmp_path, monkeypatch):
    src, upload_id = _setup(db_session, tmp_path, monkeypatch)
    folder_id = db_session.query(KbDocument.id).filter(KbDocument.path_rel == "folder.md").scalar()

    (tmp_path / "vault" / "folder.md").unlink()
    scan_and_ingest(db_session, src.id)

    assert _status(db_session, folder_id) == "deleted"
    assert _status(db_session, upload_id) != "deleted"
