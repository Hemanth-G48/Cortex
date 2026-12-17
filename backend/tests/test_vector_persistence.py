"""Vector persistence tests (Second Brain Phase 2, Idea 12, phrase 19).

Embedding writes one row per chunk, re-running skips what is already
embedded, and the Knowledge Core statistics count the result.
"""
from __future__ import annotations

import os
import tempfile

import pytest
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base
from app.models import (
    KbChunk,
    KbDocument,
    KbEmbedding,
    KbSource,
    User,
)
from app.services import embeddings
from app.services.kb import KbService
from app.services.kb.embedder import embed_document_chunks, stats
from app.config import settings

USER_A = dict(name="VP A", username="vp-a", email="vp-a@test.com", role="student")


@pytest.fixture(scope="function")
def vp_engine():
    """Isolated engine with FK enforcement ON."""
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )

    @event.listens_for(engine, "connect")
    def _fk_on(dbapi_conn, _record):
        dbapi_conn.execute("PRAGMA foreign_keys=ON")

    Base.metadata.create_all(bind=engine)
    yield engine
    Base.metadata.drop_all(bind=engine)


@pytest.fixture(scope="function")
def vp_session(vp_engine):
    Session = sessionmaker(bind=vp_engine)
    session = Session()
    yield session
    session.close()


def _setup_user_doc(vp_session, tmp_dir: str) -> tuple[User, KbDocument]:
    """Create a user + source + document + 3 chunks."""
    user = User(**USER_A)
    vp_session.add(user)
    vp_session.flush()

    source = KbSource(
        user_id=user.id,
        name="test-source",
        source_type="local_dir",
        root_path=tmp_dir,
        enabled=True,
    )
    vp_session.add(source)
    vp_session.flush()

    doc = KbDocument(
        user_id=user.id,
        source_id=source.id,
        path_rel="notes/test.md",
        title="Test Doc",
        doc_type="md",
        extracted_text="Line one.\n\nLine two.\n\nLine three.",
        char_count=30,
        status="unchanged",
        embedding_dirty=True,
    )
    vp_session.add(doc)
    vp_session.flush()

    chunks = []
    for i, text in enumerate(
        ["Line one.", "Line two.", "Line three."]
    ):
        chunk = KbChunk(
            user_id=user.id,
            document_id=doc.id,
            seq=i,
            content=text,
            char_start=i * 10,
            char_end=(i + 1) * 10,
            token_estimate=len(text) // 4,
        )
        vp_session.add(chunk)
        chunks.append(chunk)
    vp_session.flush()
    return user, doc, chunks


class TestEmbedDocumentChunks:
    def test_embeds_chunks_and_writes_rows(self, vp_session, tmp_path, monkeypatch):
        """embed_document_chunks writes KbEmbedding rows with local model."""
        # Force the deterministic hash backend so the stored marker is stable
        # on any machine: the real chain may resolve to fastembed or the AI
        # provider depending on the environment (this suite must be hermetic).
        monkeypatch.setattr(embeddings, "embed_available", lambda: False)
        monkeypatch.setattr(embeddings, "fastembed_available", lambda: False)

        user, doc, chunks = _setup_user_doc(vp_session, str(tmp_path))
        vp_session.commit()

        result = embed_document_chunks(vp_session, user.id, doc.id)
        assert result["total"] == 3
        assert result["embedded"] == 3
        assert result["skipped"] == 0

        rows = (
            vp_session.query(KbEmbedding)
            .filter(KbEmbedding.user_id == user.id)
            .all()
        )
        assert len(rows) == 3
        for row in rows:
            assert row.model == embeddings.LOCAL_MODEL
            assert row.dim == settings.EMBEDDINGS_DIM
            vec = KbService.json_loads(row.vector)
            assert isinstance(vec, list)
            assert len(vec) == settings.EMBEDDINGS_DIM

        # Doc flag cleared.
        assert doc.embedding_dirty is False

    def test_idempotent_rerun_skips_already_embedded(self, vp_session, tmp_path):
        """Re-running embed_document_chunks skips cached chunks."""
        user, doc, chunks = _setup_user_doc(vp_session, str(tmp_path))
        vp_session.commit()

        result1 = embed_document_chunks(vp_session, user.id, doc.id)
        assert result1["embedded"] == 3

        result2 = embed_document_chunks(vp_session, user.id, doc.id)
        assert result2["embedded"] == 0
        assert result2["skipped"] == 3
        assert result2["total"] == 3

    def test_empty_doc_has_no_embeddings(self, vp_session, tmp_path):
        """Document with no chunks returns zero counts."""
        user = User(**USER_A)
        vp_session.add(user)
        vp_session.flush()

        source = KbSource(
            user_id=user.id,
            name="empty-source",
            source_type="local_dir",
            root_path=str(tmp_path),
            enabled=True,
        )
        vp_session.add(source)
        vp_session.flush()

        doc = KbDocument(
            user_id=user.id,
            source_id=source.id,
            path_rel="notes/empty.md",
            title="Empty",
            doc_type="md",
            extracted_text="",
            char_count=0,
            status="unchanged",
        )
        vp_session.add(doc)
        vp_session.flush()

        result = embed_document_chunks(vp_session, user.id, doc.id)
        assert result["total"] == 0
        assert result["embedded"] == 0
        assert result["skipped"] == 0


class TestStats:
    def test_stats_returns_correct_counts(self, vp_session, tmp_path):
        """stats() returns per-user counts matching the db."""
        user, doc, chunks = _setup_user_doc(vp_session, str(tmp_path))
        vp_session.commit()

        result = embed_document_chunks(vp_session, user.id, doc.id)
        vp_session.refresh(doc)

        stats_result = stats(vp_session, user.id)
        assert stats_result["document_count"] == 1
        assert stats_result["chunk_count"] == 3
        assert stats_result["embedding_count"] == 3
        assert stats_result["embedded_documents"] == 1
        assert stats_result["tag_count"] == 0
        assert stats_result["edge_count"] == 0
        assert stats_result["duplicate_count"] == 0
        assert stats_result["total_tokens"] == 6  # 3 chunks, ~2 tokens each
        assert stats_result["dirty_documents"] == 0  # embedding_dirty cleared

    def test_stats_counts_dirty_documents(self, vp_session, tmp_path):
        """Dirty documents are counted when embedding_dirty=True."""
        user = User(**USER_A)
        vp_session.add(user)
        vp_session.flush()

        source = KbSource(
            user_id=user.id,
            name="dirty-source",
            source_type="local_dir",
            root_path=str(tmp_path),
            enabled=True,
        )
        vp_session.add(source)
        vp_session.flush()

        doc = KbDocument(
            user_id=user.id,
            source_id=source.id,
            path_rel="notes/dirty.md",
            title="Dirty",
            doc_type="md",
            extracted_text="Some text.",
            char_count=10,
            embedding_dirty=True,
        )
        vp_session.add(doc)
        vp_session.flush()

        stats_result = stats(vp_session, user.id)
        assert stats_result["dirty_documents"] == 1
        assert stats_result["document_count"] == 1
        assert stats_result["chunk_count"] == 0


class TestStatsScope:
    def test_token_stats_scoped_to_user(self, vp_session, tmp_path):
        """W7-3: total_tokens counts only the requesting user's chunks, not every user's."""
        user_a, _doc, _chunks = _setup_user_doc(vp_session, str(tmp_path))  # 6 tokens
        user_b = User(name="VP B", username="vp-b", email="vp-b@test.com", role="student")
        vp_session.add(user_b)
        vp_session.flush()
        source_b = KbSource(
            user_id=user_b.id, name="b-source", source_type="local_dir",
            root_path=str(tmp_path), enabled=True,
        )
        vp_session.add(source_b)
        vp_session.flush()
        doc_b = KbDocument(
            user_id=user_b.id, source_id=source_b.id, path_rel="b/notes.md", title="B",
            doc_type="md", extracted_text="B text", char_count=6, status="unchanged",
            embedding_dirty=False,
        )
        vp_session.add(doc_b)
        vp_session.flush()
        vp_session.add(KbChunk(
            user_id=user_b.id, document_id=doc_b.id, seq=0, content="B text",
            char_start=0, char_end=6, token_estimate=1000,
        ))
        vp_session.commit()

        assert stats(vp_session, user_a.id)["total_tokens"] == 6
        assert stats(vp_session, user_b.id)["total_tokens"] == 1000