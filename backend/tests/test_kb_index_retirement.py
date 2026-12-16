"""W1-1: archived and deleted documents must not take retrieval slots (SB-1).

Module under test: ``app.services.kb.retirement`` (the live-status rule), the
vector index build and signature (``vector_index``), the FTS backend (``fts``)
and the chunk resolver (``search``). Runs against the per-test database and
``tmp_path``.
"""

from __future__ import annotations

from sqlalchemy.orm import Session

from app.models import KbChunk, KbDocument, KbSource, User
from app.services.kb import embedding_space, vector_index
from app.services.kb.fts import get_fts_backend
from app.services.kb.neardup import archive_document
from app.services.kb.scanner import scan_and_ingest

LIVE = "# Photosynthesis\n\nChlorophyll absorbs sunlight to make glucose in plants.\n"
OLD_COPY = "# Photosynthesis (old export)\n\nChlorophyll absorbs sunlight to make glucose in plants.\n"
QUERY = "chlorophyll sunlight glucose"


def _vault(db: Session, tmp_path, files: dict[str, str]) -> int:
    for rel, text in files.items():
        target = tmp_path / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)
    user = User(name="retirement", username="retirement", email="retirement@test.com", role="student")
    db.add(user)
    db.commit()
    src = KbSource(user_id=user.id, name="notes", source_type="vault_folder", root_path=str(tmp_path), enabled=True)
    db.add(src)
    db.commit()
    scan_and_ingest(db, src.id)
    return user.id, src


def _doc_id(db: Session, path_rel: str) -> int:
    db.expire_all()
    return db.query(KbDocument.id).filter(KbDocument.path_rel == path_rel).scalar()


def _vector_doc_ids(db: Session, uid: int) -> set[int]:
    space, qvec = embedding_space.embed_query(db, uid, QUERY)
    hits = vector_index.search(db, uid, qvec, limit=50, space=space)
    chunk_ids = [cid for cid, _score in hits]
    if not chunk_ids:
        return set()
    return {d for (d,) in db.query(KbChunk.document_id).filter(KbChunk.id.in_(chunk_ids)).all()}


def test_archived_document_not_in_vector_results(db_session, tmp_path):
    uid, _src = _vault(db_session, tmp_path, {"bio/live.md": LIVE, "bio/old-copy.md": OLD_COPY})
    live, old = _doc_id(db_session, "bio/live.md"), _doc_id(db_session, "bio/old-copy.md")
    archive_document(db_session, uid, old)

    found = _vector_doc_ids(db_session, uid)
    assert live in found
    assert old not in found


def test_archive_takes_effect_on_an_already_built_index(db_session, tmp_path):
    uid, _src = _vault(db_session, tmp_path, {"bio/live.md": LIVE, "bio/old-copy.md": OLD_COPY})
    live, old = _doc_id(db_session, "bio/live.md"), _doc_id(db_session, "bio/old-copy.md")
    assert old in _vector_doc_ids(db_session, uid)  # builds and caches the index

    archive_document(db_session, uid, old)  # writes no vectors, so only the signature can notice

    found = _vector_doc_ids(db_session, uid)
    assert live in found
    assert old not in found


def test_deleted_document_not_in_fts_results(db_session, tmp_path):
    uid, src = _vault(db_session, tmp_path, {"bio/live.md": LIVE, "bio/old-copy.md": OLD_COPY})
    gone = _doc_id(db_session, "bio/old-copy.md")
    (tmp_path / "bio" / "old-copy.md").unlink()
    scan_and_ingest(db_session, src.id)  # the folder sweep marks it deleted

    rows = get_fts_backend().search(db_session.get_bind(), uid, QUERY, limit=50)
    docs = {r["document_id"] for r in rows}
    assert gone not in docs
    assert _doc_id(db_session, "bio/live.md") in docs


def test_archived_document_not_in_fts_results(db_session, tmp_path):
    uid, _src = _vault(db_session, tmp_path, {"bio/live.md": LIVE, "bio/old-copy.md": OLD_COPY})
    old = _doc_id(db_session, "bio/old-copy.md")
    archive_document(db_session, uid, old)

    rows = get_fts_backend().search(db_session.get_bind(), uid, QUERY, limit=50)
    assert old not in {r["document_id"] for r in rows}
