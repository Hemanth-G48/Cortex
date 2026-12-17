"""Second Brain index integrity and lifecycle tests.

Covers the behaviour introduced by the 2026-11 hardening pass
(``docs/second-brain/architecture-audit.md``):

- ingestion embeds what it ingests, and re-embeds when a note changes;
- failed documents record why, and are not re-processed on every poll;
- deleted documents drop out of search; metadata filters narrow it;
- the vector index survives bad rows and notices new vectors;
- the integrity audit finds index drift and the repair fixes it without
  deleting documents;
- grounding sends the passage to the model and maps citations by position.

Everything runs against the per-test in-memory database and ``tmp_path``.
"""

from __future__ import annotations

import json
import os
import threading
import time
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from app.config import settings
from app.database import Base
from app.models import (
    KbChunk,
    KbDocument,
    KbDocumentTag,
    KbEdge,
    KbEmbedding,
    KbSource,
    KbTag,
    User,
)
from app.services import embeddings
from app.services.kb import KbService, grounding, integrity, rag, vector_index, watcher
from app.services.kb.scanner import scan_and_ingest
from app.services.kb.search import KbSearcher, SearchFilters


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #


def _user(db: Session, username: str = "integrity-user") -> User:
    user = db.query(User).filter(User.username == username).first()
    if user is None:
        user = User(
            name=username, username=username, email=f"{username}@test.com", role="student"
        )
        db.add(user)
        db.commit()
        db.refresh(user)
    return user


def _source(db: Session, user_id: int, root) -> KbSource:
    src = KbSource(
        user_id=user_id,
        name="notes",
        source_type="vault_folder",
        root_path=str(root),
        enabled=True,
    )
    db.add(src)
    db.commit()
    db.refresh(src)
    return src


def _doc(db: Session, source_id: int, path_rel: str) -> KbDocument | None:
    db.expire_all()
    return (
        db.query(KbDocument)
        .filter(KbDocument.source_id == source_id, KbDocument.path_rel == path_rel)
        .first()
    )


def _chunk_vector_pairs(db: Session, doc_id: int) -> list[tuple[str, str | None]]:
    """(chunk text, stored embedding hash or None) for every chunk of a doc."""
    return (
        db.query(KbChunk.content, KbEmbedding.content_hash)
        .outerjoin(KbEmbedding, KbEmbedding.chunk_id == KbChunk.id)
        .filter(KbChunk.document_id == doc_id)
        .all()
    )


def _vault(tmp_path, files: dict[str, str]):
    for rel, text in files.items():
        target = tmp_path / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)
    return tmp_path


PHOTOSYNTHESIS = "# Photosynthesis\n\nChlorophyll absorbs sunlight to make glucose in plants.\n"
FIREWALLS = "# Firewalls\n\nA stateful firewall tracks connections and filters packets.\n"


# --------------------------------------------------------------------------- #
# Ingestion embeds, and re-embeds on change
# --------------------------------------------------------------------------- #


class TestIngestionEmbeds:
    def test_new_document_is_embedded_by_the_scan(self, db_session, tmp_path):
        uid = _user(db_session).id
        src = _source(db_session, uid, _vault(tmp_path, {"bio.md": PHOTOSYNTHESIS}))

        summary = scan_and_ingest(db_session, src.id)

        doc = _doc(db_session, src.id, "bio.md")
        pairs = _chunk_vector_pairs(db_session, doc.id)
        assert summary["ingested"] == 1 and summary["embedded"] == len(pairs) >= 1
        assert all(h == embeddings.embedding_hash(text) for text, h in pairs)
        assert doc.embedding_dirty is False

    def test_edited_document_is_reembedded_and_flagged_for_reindex(
        self, db_session, tmp_path, monkeypatch
    ):
        # With automatic refresh on, the flags asserted below are cleared again
        # by the refresh job (tests/test_kb_lifecycle.py). Off, they must stay.
        monkeypatch.setattr(settings, "KB_AUTO_REFRESH", False)
        uid = _user(db_session).id
        src = _source(db_session, uid, _vault(tmp_path, {"bio.md": PHOTOSYNTHESIS}))
        scan_and_ingest(db_session, src.id)
        doc = _doc(db_session, src.id, "bio.md")
        # Simulate a completed reindex: every stage is clean.
        doc.graph_dirty = False
        doc.tags_dirty = False
        db_session.commit()

        (tmp_path / "bio.md").write_text(
            "# Photosynthesis\n\nThe Calvin cycle fixes carbon dioxide into sugar.\n"
        )
        summary = scan_and_ingest(db_session, src.id)

        doc = _doc(db_session, src.id, "bio.md")
        pairs = _chunk_vector_pairs(db_session, doc.id)
        assert summary["changed"] == 1
        assert pairs and all(h == embeddings.embedding_hash(text) for text, h in pairs)
        assert any("Calvin" in text for text, _ in pairs)
        # Vectors are fresh; the deferred stages know the note changed.
        assert doc.embedding_dirty is False
        assert doc.graph_dirty is True and doc.tags_dirty is True

    def test_edited_document_is_found_by_its_new_content(self, db_session, tmp_path):
        uid = _user(db_session).id
        src = _source(db_session, uid, _vault(tmp_path, {"bio.md": PHOTOSYNTHESIS}))
        scan_and_ingest(db_session, src.id)
        (tmp_path / "bio.md").write_text("# Notes\n\nMitochondria produce ATP energy.\n")
        scan_and_ingest(db_session, src.id)

        searcher = KbSearcher(db_session, uid)
        new = searcher.search("mitochondria ATP energy", mode="semantic")["items"]
        old = searcher.search("chlorophyll sunlight glucose", mode="semantic")["items"]

        assert [i["source_path"] for i in new] == ["bio.md"]
        assert old == []  # nothing in the vault is about that any more

    def test_embedding_failure_does_not_fail_ingest_and_heals_next_scan(
        self, db_session, tmp_path, monkeypatch
    ):
        uid = _user(db_session).id
        src = _source(db_session, uid, _vault(tmp_path, {"bio.md": PHOTOSYNTHESIS}))

        def boom(*_args, **_kwargs):
            raise RuntimeError("model unavailable")

        monkeypatch.setattr("app.services.kb.embedder.embeddings.backend_embed", boom)
        summary = scan_and_ingest(db_session, src.id)

        doc = _doc(db_session, src.id, "bio.md")
        assert summary["ingested"] == 1 and summary["embedded"] == 0
        assert doc.status == "unchanged" and doc.embedding_dirty is True
        # Keyword search still finds it.
        hits = KbSearcher(db_session, uid).search("chlorophyll", mode="keyword")["items"]
        assert [i["source_path"] for i in hits] == ["bio.md"]

        monkeypatch.undo()
        summary = scan_and_ingest(db_session, src.id)  # nothing changed on disk

        doc = _doc(db_session, src.id, "bio.md")
        assert summary["embedded"] >= 1 and doc.embedding_dirty is False

    def test_embed_on_ingest_can_be_switched_off(self, db_session, tmp_path, monkeypatch):
        uid = _user(db_session).id
        src = _source(db_session, uid, _vault(tmp_path, {"bio.md": PHOTOSYNTHESIS}))
        monkeypatch.setattr(settings, "KB_EMBED_ON_INGEST", False)

        summary = scan_and_ingest(db_session, src.id)

        assert summary["embedded"] == 0
        assert db_session.query(KbEmbedding).filter(KbEmbedding.user_id == uid).count() == 0


class TestUpload:
    def _upload(self, client, name: str, body: bytes):
        return client.post(
            "/api/kb/documents/upload", files={"file": (name, body, "text/markdown")}
        )

    def test_upload_is_embedded_immediately(self, client, db_session):
        resp = self._upload(client, "upload.md", PHOTOSYNTHESIS.encode())
        assert resp.status_code == 201, resp.text
        doc_id = resp.json()["document"]["id"]

        pairs = _chunk_vector_pairs(db_session, doc_id)
        assert pairs and all(h is not None for _, h in pairs)
        assert resp.json()["document"]["embedding_dirty"] is False

    def test_duplicate_upload_leaves_no_orphan_file(self, client):
        first = self._upload(client, "a.md", FIREWALLS.encode())
        assert first.status_code == 201 and first.json()["deduped"] is False
        stored = set(os.listdir(settings.UPLOAD_DIR))

        again = self._upload(client, "b.md", FIREWALLS.encode())

        assert again.status_code == 201 and again.json()["deduped"] is True
        assert set(os.listdir(settings.UPLOAD_DIR)) == stored


# --------------------------------------------------------------------------- #
# Failed documents
# --------------------------------------------------------------------------- #


class TestFailedDocuments:
    def _failing_vault(self, tmp_path):
        # Whitespace only: a valid file with no extractable text.
        return _vault(tmp_path, {"empty.md": "   \n\n  ", "bio.md": PHOTOSYNTHESIS})

    def test_failure_reason_is_recorded_and_others_still_ingest(self, db_session, tmp_path):
        uid = _user(db_session).id
        src = _source(db_session, uid, self._failing_vault(tmp_path))

        summary = scan_and_ingest(db_session, src.id)

        bad = _doc(db_session, src.id, "empty.md")
        good = _doc(db_session, src.id, "bio.md")
        assert summary["ingested"] == 1 and summary["failed"] == 1
        assert bad.status == "failed" and bad.last_error == "no extractable text"
        assert good.status == "unchanged" and good.last_error is None

    def test_corrupt_pdf_fails_with_a_reason(self, db_session, tmp_path):
        uid = _user(db_session).id
        (tmp_path / "broken.pdf").write_bytes(b"%PDF-1.4\nthis is not a real pdf body")
        src = _source(db_session, uid, tmp_path)

        scan_and_ingest(db_session, src.id)

        doc = _doc(db_session, src.id, "broken.pdf")
        assert doc.status == "failed" and doc.last_error

    def test_unsupported_formats_are_ignored(self, db_session, tmp_path):
        uid = _user(db_session).id
        _vault(tmp_path, {"bio.md": PHOTOSYNTHESIS, "photo.png": "x", "data.bin": "y"})
        src = _source(db_session, uid, tmp_path)

        summary = scan_and_ingest(db_session, src.id)

        assert summary["files_seen"] == 1
        assert db_session.query(KbDocument).filter(KbDocument.source_id == src.id).count() == 1

    def test_watcher_pass_does_not_retry_but_explicit_scan_does(
        self, db_session, tmp_path, monkeypatch
    ):
        uid = _user(db_session).id
        src = _source(db_session, uid, self._failing_vault(tmp_path))
        scan_and_ingest(db_session, src.id)

        from app.services.kb import scanner

        attempts: list[str] = []
        real_ingest = scanner.ingest_document
        monkeypatch.setattr(
            scanner,
            "ingest_document",
            lambda db, doc: (attempts.append(doc.path_rel), real_ingest(db, doc))[1],
        )

        scan_and_ingest(db_session, src.id, retry_failed=False)  # what the watcher does
        assert attempts == []

        scan_and_ingest(db_session, src.id)  # the user pressed "Scan"
        assert attempts == ["empty.md"]

    def test_fixing_the_file_recovers_it_even_on_a_watcher_pass(self, db_session, tmp_path):
        uid = _user(db_session).id
        src = _source(db_session, uid, self._failing_vault(tmp_path))
        scan_and_ingest(db_session, src.id)

        (tmp_path / "empty.md").write_text("# Now it has content\n\nAbout enzymes.\n")
        scan_and_ingest(db_session, src.id, retry_failed=False)

        doc = _doc(db_session, src.id, "empty.md")
        assert doc.status == "unchanged" and doc.last_error is None
        assert all(h is not None for _, h in _chunk_vector_pairs(db_session, doc.id))


# --------------------------------------------------------------------------- #
# Retrieval rules
# --------------------------------------------------------------------------- #


class TestRetrieval:
    def _two_note_vault(self, db_session, tmp_path):
        uid = _user(db_session).id
        _vault(tmp_path, {"science/bio.md": PHOTOSYNTHESIS, "security/fw.md": FIREWALLS})
        src = _source(db_session, uid, tmp_path)
        scan_and_ingest(db_session, src.id)
        return uid, src

    @pytest.mark.parametrize("mode", ["keyword", "semantic", "hybrid"])
    def test_deleted_file_drops_out_of_search_and_returns_when_restored(
        self, db_session, tmp_path, mode
    ):
        uid, src = self._two_note_vault(db_session, tmp_path)
        searcher = KbSearcher(db_session, uid)
        query = "stateful firewall packets"
        assert "security/fw.md" in [
            i["source_path"] for i in searcher.search(query, mode=mode)["items"]
        ]

        (tmp_path / "security" / "fw.md").unlink()
        scan_and_ingest(db_session, src.id)

        assert _doc(db_session, src.id, "security/fw.md").status == "deleted"
        assert "security/fw.md" not in [
            i["source_path"] for i in searcher.search(query, mode=mode)["items"]
        ]

        (tmp_path / "security" / "fw.md").write_text(FIREWALLS)
        scan_and_ingest(db_session, src.id)

        assert "security/fw.md" in [
            i["source_path"] for i in searcher.search(query, mode=mode)["items"]
        ]

    def test_semantic_hits_carry_a_preview_and_content_on_request(self, db_session, tmp_path):
        uid, _ = self._two_note_vault(db_session, tmp_path)
        searcher = KbSearcher(db_session, uid)

        plain = searcher.search("chlorophyll sunlight", mode="semantic")["items"]
        grounded = searcher.search(
            "chlorophyll sunlight", mode="semantic", include_content=True
        )["items"]

        assert plain and plain[0]["snippet"].startswith("# Photosynthesis")
        assert "content" not in plain[0]
        assert "Chlorophyll absorbs sunlight" in grounded[0]["content"]

    def test_off_topic_query_returns_nothing(self, db_session, tmp_path):
        uid, _ = self._two_note_vault(db_session, tmp_path)

        result = KbSearcher(db_session, uid).search(
            "medieval japanese court poetry", mode="hybrid"
        )

        assert result["items"] == [] and result["total"] == 0

    def test_folder_filter(self, db_session, tmp_path):
        uid, _ = self._two_note_vault(db_session, tmp_path)
        searcher = KbSearcher(db_session, uid)
        # Both notes contain "and"-free shared word "to"/"a" → use a broad query.
        everything = searcher.search("firewall chlorophyll", mode="semantic")["items"]
        scoped = searcher.search(
            "firewall chlorophyll",
            mode="semantic",
            filters=SearchFilters(path_prefix="science"),
        )["items"]

        assert {i["source_path"] for i in everything} == {"science/bio.md", "security/fw.md"}
        assert {i["source_path"] for i in scoped} == {"science/bio.md"}

    def test_folder_filter_does_not_match_sibling_prefix(self, db_session, tmp_path):
        uid = _user(db_session).id
        _vault(tmp_path, {"sci/a.md": PHOTOSYNTHESIS, "science/b.md": FIREWALLS})
        src = _source(db_session, uid, tmp_path)
        scan_and_ingest(db_session, src.id)

        scoped = KbSearcher(db_session, uid).search(
            "firewall chlorophyll", mode="semantic", filters=SearchFilters(path_prefix="sci")
        )["items"]

        assert {i["source_path"] for i in scoped} == {"sci/a.md"}

    def test_doc_type_and_tag_filters(self, db_session, tmp_path):
        uid, src = self._two_note_vault(db_session, tmp_path)
        (tmp_path / "plain.txt").write_text("Firewall rules in a plain text file.")
        scan_and_ingest(db_session, src.id)
        fw = _doc(db_session, src.id, "security/fw.md")
        tag = KbTag(user_id=uid, name="exam", kind="manual")
        db_session.add(tag)
        db_session.flush()
        db_session.add(KbDocumentTag(user_id=uid, document_id=fw.id, tag_id=tag.id))
        db_session.commit()
        searcher = KbSearcher(db_session, uid)

        txt = searcher.search("firewall", mode="keyword", filters=SearchFilters(doc_type="txt"))
        tagged = searcher.search("firewall", mode="keyword", filters=SearchFilters(tag="#Exam"))
        none = searcher.search("firewall", mode="keyword", filters=SearchFilters(tag="nope"))

        assert {i["source_path"] for i in txt["items"]} == {"plain.txt"}
        assert {i["source_path"] for i in tagged["items"]} == {"security/fw.md"}
        assert none["items"] == []

    def test_search_endpoint_accepts_filters(self, client, db_session, tmp_path):
        _vault(tmp_path, {"science/bio.md": PHOTOSYNTHESIS, "security/fw.md": FIREWALLS})
        created = client.post(
            "/api/kb/sources",
            json={"name": "Vault", "source_type": "vault_folder", "root_path": str(tmp_path)},
        )
        assert created.status_code == 201, created.text
        scan = client.post(f"/api/kb/sources/{created.json()['id']}/scan")
        assert scan.status_code == 200, scan.text

        resp = client.post(
            "/api/kb/search",
            json={"query": "firewall chlorophyll", "mode": "semantic", "folder": "security"},
        )

        assert resp.status_code == 200, resp.text
        assert {i["source_path"] for i in resp.json()["items"]} == {"security/fw.md"}

    @pytest.mark.parametrize("query", ['"unterminated', "AND OR NOT", "a*b(c", "💥", "x" * 400])
    def test_malformed_queries_do_not_error(self, db_session, tmp_path, query):
        uid, _ = self._two_note_vault(db_session, tmp_path)

        result = KbSearcher(db_session, uid).search(query, mode="hybrid")

        assert isinstance(result["items"], list)


# --------------------------------------------------------------------------- #
# Vector index
# --------------------------------------------------------------------------- #


class TestVectorIndex:
    def _embedded_vault(self, db_session, tmp_path):
        uid = _user(db_session).id
        _vault(tmp_path, {"bio.md": PHOTOSYNTHESIS, "fw.md": FIREWALLS})
        src = _source(db_session, uid, tmp_path)
        scan_and_ingest(db_session, src.id)
        return uid, src

    def test_corrupt_and_wrong_dimension_rows_are_skipped_not_fatal(
        self, db_session, tmp_path
    ):
        uid, src = self._embedded_vault(db_session, tmp_path)
        bio_chunk = (
            db_session.query(KbChunk)
            .filter(KbChunk.document_id == _doc(db_session, src.id, "bio.md").id)
            .first()
        )
        # Two extra chunks whose vectors are unusable in different ways.
        for seq, vector in ((90, "not json"), (91, json.dumps([0.1, 0.2, 0.3]))):
            chunk = KbChunk(
                user_id=uid, document_id=bio_chunk.document_id, seq=seq, content=f"junk {seq}"
            )
            db_session.add(chunk)
            db_session.flush()
            db_session.add(
                KbEmbedding(user_id=uid, chunk_id=chunk.id, vector=vector, content_hash="x")
            )
        db_session.commit()

        info = vector_index.describe(db_session, uid)
        hits = KbSearcher(db_session, uid).search("chlorophyll sunlight", mode="semantic")

        assert info["skipped"] == 2 and info["dim"] == settings.EMBEDDINGS_DIM
        # The good rows still rank correctly (no index shift from the bad ones).
        assert hits["items"][0]["source_path"] == "bio.md"

    def test_index_notices_new_vectors(self, db_session, tmp_path):
        uid, src = self._embedded_vault(db_session, tmp_path)
        before = vector_index.describe(db_session, uid)["vectors"]

        (tmp_path / "new.md").write_text("# Enzymes\n\nEnzymes catalyse reactions.\n")
        scan_and_ingest(db_session, src.id)

        assert vector_index.describe(db_session, uid)["vectors"] > before
        hits = KbSearcher(db_session, uid).search("enzymes catalyse", mode="semantic")
        assert hits["items"][0]["source_path"] == "new.md"

    def test_query_of_another_dimension_returns_nothing(self, db_session, tmp_path):
        uid, _ = self._embedded_vault(db_session, tmp_path)

        assert vector_index.search(db_session, uid, [0.5, 0.5], limit=5) == []

    def test_empty_index(self, db_session):
        uid = _user(db_session).id

        assert vector_index.search(db_session, uid, [0.0] * settings.EMBEDDINGS_DIM) == []
        assert vector_index.describe(db_session, uid) == {"vectors": 0, "dim": 0, "skipped": 0}


# --------------------------------------------------------------------------- #
# Integrity audit and repair
# --------------------------------------------------------------------------- #


class TestIntegrity:
    def _vault_with_drift(self, db_session, tmp_path):
        """A clean two-note vault with one of every kind of drift injected."""
        uid = _user(db_session).id
        _vault(tmp_path, {"bio.md": PHOTOSYNTHESIS, "fw.md": FIREWALLS})
        src = _source(db_session, uid, tmp_path)
        scan_and_ingest(db_session, src.id)
        bio = _doc(db_session, src.id, "bio.md")
        fw = _doc(db_session, src.id, "fw.md")
        bio_chunk = db_session.query(KbChunk).filter(KbChunk.document_id == bio.id).first()
        fw_chunk = db_session.query(KbChunk).filter(KbChunk.document_id == fw.id).first()
        bio_emb = db_session.query(KbEmbedding).filter(KbEmbedding.chunk_id == bio_chunk.id).one()
        fw_emb = db_session.query(KbEmbedding).filter(KbEmbedding.chunk_id == fw_chunk.id).one()

        # I1: bio's vector is really fw's (the stale-row defect).
        bio_emb.vector = fw_emb.vector
        bio_emb.content_hash = fw_emb.content_hash
        # I2: a vector for a chunk that does not exist.
        db_session.add(
            KbEmbedding(user_id=uid, chunk_id=999_001, vector=fw_emb.vector, content_hash="gone")
        )
        # I3: fw loses its vector but is not flagged.
        db_session.delete(fw_emb)
        # I5: edges to a missing document and a missing concept.
        db_session.add(KbEdge(user_id=uid, source_document_id=bio.id, target_document_id=999_002))
        db_session.add(
            KbEdge(
                user_id=uid,
                source_document_id=bio.id,
                target_type="concept",
                target_concept_id=999_003,
                relation="MENTIONS",
            )
        )
        # I6: three duplicate-counter self-loops on one document. Duplicate edge rows
        # only exist in a database that predates the unique edge index (W2-5), so
        # drop it first to model that legacy state.
        db_session.connection().exec_driver_sql("DROP INDEX IF EXISTS uq_kb_edges_dedupe")
        for _ in range(3):
            db_session.add(
                KbEdge(
                    user_id=uid,
                    source_document_id=fw.id,
                    target_document_id=fw.id,
                    relation="DUPLICATE_OF",
                    weight=4.0,
                )
            )
        # A false duplicate pair computed from the invalid vectors, and edges
        # the user or the parser created that must survive.
        db_session.add(
            KbEdge(
                user_id=uid,
                source_document_id=fw.id,
                target_document_id=bio.id,
                relation="DUPLICATE_OF",
                provenance="auto",
            )
        )
        db_session.add(
            KbEdge(
                user_id=uid,
                source_document_id=bio.id,
                target_document_id=fw.id,
                relation="DUPLICATE_OF",
                provenance="manual",
            )
        )
        db_session.add(
            KbEdge(
                user_id=uid,
                source_document_id=bio.id,
                target_document_id=fw.id,
                relation="WIKILINK",
                provenance="rule",
            )
        )
        db_session.commit()
        return uid, src

    def test_clean_vault_passes(self, db_session, tmp_path):
        uid = _user(db_session).id
        src = _source(db_session, uid, _vault(tmp_path, {"bio.md": PHOTOSYNTHESIS}))
        scan_and_ingest(db_session, src.id)

        report = integrity.audit(db_session, uid)

        assert report["ok"] is True and report["issues"] == 0
        assert report["totals"]["chunks"] == report["totals"]["embeddings"] >= 1

    def test_audit_finds_every_kind_of_drift(self, db_session, tmp_path):
        uid, _ = self._vault_with_drift(db_session, tmp_path)

        checks = integrity.audit(db_session, uid)["checks"]

        assert checks["stale_embeddings"]["count"] == 1
        assert checks["stale_embeddings"]["documents"] == 1
        assert checks["orphan_embeddings"]["count"] == 1
        assert checks["unembedded_chunks"]["documents"] == 1
        assert checks["dangling_edges"]["count"] == 2
        assert checks["duplicate_self_loops"]["count"] == 2  # 3 rows, 1 allowed
        assert checks["suspect_duplicate_pairs"]["count"] == 1  # the auto pair only

    def test_dry_run_changes_nothing(self, db_session, tmp_path):
        uid, _ = self._vault_with_drift(db_session, tmp_path)
        before = integrity.audit(db_session, uid)

        result = integrity.repair(db_session, uid)  # dry_run defaults to True

        assert result["dry_run"] is True and result["after"] is None
        assert result["actions"]["documents_marked_for_embedding"] == 2
        assert integrity.audit(db_session, uid) == before

    def test_repair_fixes_the_index_and_keeps_documents_and_real_edges(
        self, db_session, tmp_path
    ):
        uid, src = self._vault_with_drift(db_session, tmp_path)
        docs_before = db_session.query(KbDocument).filter(KbDocument.user_id == uid).count()

        result = integrity.repair(db_session, uid, dry_run=False)

        assert result["after"]["ok"] is True
        assert result["actions"]["chunks_reembedded"] == 2
        assert db_session.query(KbDocument).filter(KbDocument.user_id == uid).count() == docs_before
        for path in ("bio.md", "fw.md"):
            pairs = _chunk_vector_pairs(db_session, _doc(db_session, src.id, path).id)
            assert pairs and all(h == embeddings.embedding_hash(t) for t, h in pairs)
        edges = {
            (e.relation, e.provenance, e.source_document_id == e.target_document_id)
            for e in db_session.query(KbEdge).filter(KbEdge.user_id == uid)
        }
        assert edges == {
            ("DUPLICATE_OF", "auto", True),  # one self-loop kept
            ("DUPLICATE_OF", "manual", False),  # the user's own edge survives
            ("WIKILINK", "rule", False),
        }
        loop = (
            db_session.query(KbEdge)
            .filter(KbEdge.relation == "DUPLICATE_OF", KbEdge.provenance == "auto")
            .one()
        )
        assert loop.weight == 1.0

    def test_repaired_vault_searches_correctly(self, db_session, tmp_path):
        uid, _ = self._vault_with_drift(db_session, tmp_path)
        searcher = KbSearcher(db_session, uid)
        # Before: bio.md carries the firewall vector, so it ranks for firewalls.
        wrong = searcher.search("stateful firewall packets", mode="semantic")["items"]
        assert [i["source_path"] for i in wrong] == ["bio.md"]

        integrity.repair(db_session, uid, dry_run=False)

        right = searcher.search("stateful firewall packets", mode="semantic")["items"]
        assert right[0]["source_path"] == "fw.md"

    def test_rerun_finishes_a_repair_that_stopped_before_embedding(self, db_session, tmp_path):
        """A repair interrupted after flagging leaves documents pending; the
        audit no longer reports them, so the rerun must embed them itself."""
        uid = _user(db_session).id
        src = _source(db_session, uid, _vault(tmp_path, {"fw.md": FIREWALLS}))
        scan_and_ingest(db_session, src.id)
        fw = _doc(db_session, src.id, "fw.md")
        db_session.query(KbEmbedding).filter(KbEmbedding.user_id == uid).delete()
        fw.embedding_dirty = True
        db_session.commit()
        assert integrity.audit(db_session, uid)["ok"] is True  # pending, not invalid

        result = integrity.repair(db_session, uid, dry_run=False)

        assert result["actions"]["chunks_reembedded"] >= 1
        pairs = _chunk_vector_pairs(db_session, fw.id)
        assert pairs and all(h == embeddings.embedding_hash(t) for t, h in pairs)
        db_session.refresh(fw)
        assert fw.embedding_dirty is False

    def test_cli_applies_schema_migrations_before_writing_only(self, monkeypatch):
        """The CLI may meet a database the app has not opened since an upgrade."""
        from app import database
        from app.cli import kb as kb_cli

        calls: list[str] = []
        monkeypatch.setattr(database, "migrate_schema", lambda: calls.append("migrated"))
        monkeypatch.setattr(kb_cli, "cmd_integrity", lambda *a, **k: 0)

        kb_cli.main(["integrity"])
        assert calls == []  # the read-only report leaves the schema alone
        kb_cli.main(["integrity", "--repair"])
        assert calls == ["migrated"]

    def test_tag_links_and_citations_of_deleted_notes_are_found_and_removed(
        self, db_session, tmp_path
    ):
        from app.models import KbCitation, KbDocumentTag, KbTag

        uid = _user(db_session).id
        src = _source(db_session, uid, _vault(tmp_path, {"bio.md": PHOTOSYNTHESIS}))
        scan_and_ingest(db_session, src.id)
        bio = _doc(db_session, src.id, "bio.md")
        tag = KbTag(user_id=uid, name="keep", kind="inline")
        db_session.add(tag)
        db_session.flush()
        gone = 999_001  # a note that no longer exists
        db_session.add_all([
            KbDocumentTag(user_id=uid, document_id=bio.id, tag_id=tag.id, provenance="manual"),
            KbDocumentTag(user_id=uid, document_id=gone, tag_id=tag.id, provenance="rule"),
            KbCitation(user_id=uid, document_id=gone, cite_key="orphan"),
            KbCitation(user_id=uid, document_id=None, cite_key="no-document-is-allowed"),
            KbCitation(user_id=uid, document_id=bio.id, cite_key="live"),
        ])
        db_session.commit()

        check = integrity.audit(db_session, uid)["checks"]["orphan_children"]
        assert check == {"count": 2, "tables": {"document_tags": 1, "kb_citations": 1}}
        dry = integrity.repair(db_session, uid)  # dry run
        assert dry["actions"]["orphan_children_deleted"] == 2
        assert db_session.query(KbCitation).count() == 3  # nothing deleted yet

        result = integrity.repair(db_session, uid, dry_run=False)

        assert result["after"]["ok"] is True
        assert {c.cite_key for c in db_session.query(KbCitation)} == {"no-document-is-allowed", "live"}
        links = db_session.query(KbDocumentTag).filter(KbDocumentTag.user_id == uid).all()
        assert [(l.document_id, l.provenance) for l in links] == [(bio.id, "manual")]

    def test_endpoints(self, client, db_session, tmp_path):
        _vault(tmp_path, {"bio.md": PHOTOSYNTHESIS})
        created = client.post(
            "/api/kb/sources",
            json={"name": "Vault", "source_type": "vault_folder", "root_path": str(tmp_path)},
        )
        client.post(f"/api/kb/sources/{created.json()['id']}/scan")

        audit = client.get("/api/kb/integrity")
        dry = client.post("/api/kb/integrity/repair")
        real = client.post("/api/kb/integrity/repair", params={"dry_run": "false"})

        assert audit.status_code == 200 and audit.json()["ok"] is True
        assert dry.status_code == 200 and dry.json()["dry_run"] is True
        assert real.status_code == 200 and real.json()["after"]["ok"] is True


class TestEdgeHygiene:
    def test_record_duplicate_is_idempotent_within_a_transaction(self, db_session):
        uid = _user(db_session).id
        doc = KbDocument(user_id=uid, title="canonical", content_hash="h1")
        db_session.add(doc)
        db_session.commit()

        for _ in range(4):  # no commit or flush between calls
            KbService.record_duplicate(db_session, uid, doc.id)
        db_session.commit()

        loops = db_session.query(KbEdge).filter(KbEdge.source_document_id == doc.id).all()
        assert len(loops) == 1 and loops[0].weight == 4.0

    def test_delete_document_removes_its_edges_both_ways(self, db_session):
        uid = _user(db_session).id
        a = KbDocument(user_id=uid, title="a", content_hash="ha")
        b = KbDocument(user_id=uid, title="b", content_hash="hb")
        db_session.add_all([a, b])
        db_session.commit()
        db_session.add_all(
            [
                KbEdge(user_id=uid, source_document_id=a.id, target_document_id=b.id),
                KbEdge(user_id=uid, source_document_id=b.id, target_document_id=a.id),
                KbEdge(user_id=uid, source_document_id=b.id, target_document_id=b.id),
            ]
        )
        db_session.commit()

        KbService.delete_document(db_session, a)
        db_session.commit()

        remaining = db_session.query(KbEdge).filter(KbEdge.user_id == uid).all()
        assert [(e.source_document_id, e.target_document_id) for e in remaining] == [(b.id, b.id)]
        assert integrity.audit(db_session, uid)["checks"]["dangling_edges"]["count"] == 0

    def test_file_hash_matches_content_hash(self, tmp_path):
        target = tmp_path / "big.bin"
        target.write_bytes(os.urandom(3 * 1024 * 1024 + 17))

        assert KbService.file_hash(str(target), block_size=4096) == KbService.content_hash(
            target.read_bytes()
        )


# --------------------------------------------------------------------------- #
# Persistence across a restart
# --------------------------------------------------------------------------- #


class TestRestart:
    def test_index_survives_a_restart(self, tmp_path):
        """Ingest into a file database, drop every in-process object, reopen."""
        vault = tmp_path / "vault"
        vault.mkdir()
        _vault(vault, {"bio.md": PHOTOSYNTHESIS, "fw.md": FIREWALLS})
        url = f"sqlite:///{tmp_path / 'kb.db'}"

        engine = create_engine(url, connect_args={"check_same_thread": False})
        Base.metadata.create_all(bind=engine)
        db = sessionmaker(bind=engine, autoflush=False)()
        uid = _user(db).id
        src_id = _source(db, uid, vault).id
        scan_and_ingest(db, src_id)
        bio = _doc(db, src_id, "bio.md")
        fw = _doc(db, src_id, "fw.md")
        db.add(
            KbEdge(
                user_id=uid,
                source_document_id=bio.id,
                target_document_id=fw.id,
                relation="RELATED",
                provenance="manual",
            )
        )
        db.commit()
        counts = (
            db.query(KbDocument).count(),
            db.query(KbChunk).count(),
            db.query(KbEmbedding).count(),
        )
        db.close()
        engine.dispose()
        vector_index.invalidate()  # a new process starts with an empty cache

        engine = create_engine(url, connect_args={"check_same_thread": False})
        db = sessionmaker(bind=engine, autoflush=False)()
        try:
            assert (
                db.query(KbDocument).count(),
                db.query(KbChunk).count(),
                db.query(KbEmbedding).count(),
            ) == counts
            assert db.query(KbEdge).filter(KbEdge.relation == "RELATED").count() == 1
            assert integrity.audit(db, uid)["ok"] is True
            hits = KbSearcher(db, uid).search("stateful firewall packets", mode="hybrid")
            assert hits["items"][0]["source_path"] == "fw.md"
            # A rescan after restart finds nothing to do.
            summary = scan_and_ingest(db, src_id)
            assert summary["unchanged"] == 2 and summary["ingested"] == 0
        finally:
            db.close()
            engine.dispose()


# --------------------------------------------------------------------------- #
# Grounding and RAG
# --------------------------------------------------------------------------- #


ITEMS = [
    {
        "chunk_id": 41,
        "document_id": 7,
        "title": "Bio",
        "source_path": "bio.md",
        "heading_path": "Photosynthesis",
        "snippet": "<mark>Chlorophyll</mark> absorbs …",
        "content": "Chlorophyll absorbs sunlight to make glucose in plants.",
    },
    {
        "chunk_id": 42,
        "document_id": 8,
        "title": "Net",
        "source_path": "fw.md",
        "heading_path": None,
        "snippet": "",
        "content": "A stateful firewall tracks connections.",
    },
]


class TestGrounding:
    def test_context_uses_the_passage_not_the_highlight(self):
        context = grounding.build_context(ITEMS)

        # Passages are fenced so document text cannot pose as a block (W3 injection fix).
        assert context.split("\n\n") == [
            "[1] [source: bio.md] <passage>(Photosynthesis) "
            "Chlorophyll absorbs sunlight to make glucose in plants.</passage>",
            "[2] [source: fw.md] <passage>A stateful firewall tracks connections.</passage>",
        ]
        assert "<mark>" not in context

    def test_falls_back_to_snippet_without_marks(self):
        item = {"snippet": "<mark>Chlorophyll</mark> absorbs", "source_path": "bio.md"}

        assert grounding.passage_text(item) == "Chlorophyll absorbs"

    def test_citations_map_by_block_number(self):
        result = grounding.map_citations("Plants make sugar [1]. Unsupported [7].", ITEMS)

        assert result["cited_chunk_ids"] == [41]
        assert result["citations"][0]["source_path"] == "bio.md"
        assert result["missing"] == [42]

    def test_citations_map_by_source_marker(self):
        result = grounding.map_citations("Firewalls track state [source: fw.md].", ITEMS)

        assert result["cited_chunk_ids"] == [42]

    def test_tutor_context_carries_the_full_chunk(self, db_session, tmp_path):
        from app.services.kb import tutor

        uid = _user(db_session).id
        long_note = "# Photosynthesis\n\n" + "Chlorophyll absorbs sunlight. " * 30 + "END-OF-NOTE\n"
        src = _source(db_session, uid, _vault(tmp_path, {"bio.md": long_note}))
        scan_and_ingest(db_session, src.id)

        items = tutor.retrieve_chunks(db_session, uid, "chlorophyll sunlight")
        context = tutor.context_blocks(items)

        # The tail of the chunk reaches the model; a 24-token snippet never did.
        assert "END-OF-NOTE" in context and "<mark>" not in context


class TestRagPipeline:
    def test_llm_rerank_orders_by_returned_chunk_ids(self, monkeypatch):
        monkeypatch.setattr(rag.ai_client, "ai_available", lambda: True)
        monkeypatch.setattr(rag, "budget_allows", lambda db, uid: True)
        prompts: list[str] = []
        monkeypatch.setattr(
            rag.ai_client,
            "generate_json",
            lambda prompt, **kw: (prompts.append(prompt), [42, 41])[1],
        )

        ranked = rag.rerank(None, 1, ITEMS, "firewall")  # type: ignore[arg-type]

        assert [i["chunk_id"] for i in ranked] == [42, 41]
        assert "41: Bio" in prompts[0] and "42: Net" in prompts[0]

    def test_llm_rerank_failure_falls_back_to_term_overlap(self, monkeypatch):
        monkeypatch.setattr(rag.ai_client, "ai_available", lambda: True)
        monkeypatch.setattr(rag, "budget_allows", lambda db, uid: True)

        def boom(*_a, **_kw):
            raise RuntimeError("provider down")

        monkeypatch.setattr(rag.ai_client, "generate_json", boom)

        ranked = rag.rerank(None, 1, ITEMS, "stateful firewall")  # type: ignore[arg-type]

        assert [i["chunk_id"] for i in ranked] == [42, 41]

    def test_retrieve_runs_one_search_and_returns_content(
        self, db_session, tmp_path, monkeypatch
    ):
        uid = _user(db_session).id
        src = _source(db_session, uid, _vault(tmp_path, {"fw.md": FIREWALLS}))
        scan_and_ingest(db_session, src.id)
        calls = {"semantic": 0}
        real = KbSearcher.semantic
        monkeypatch.setattr(
            KbSearcher,
            "semantic",
            lambda self, q, limit=20: (
                calls.__setitem__("semantic", calls["semantic"] + 1),
                real(self, q, limit=limit),
            )[1],
        )

        items = rag.retrieve(db_session, uid, "stateful firewall")

        assert calls["semantic"] == 1
        assert "stateful firewall tracks connections" in items[0]["content"]

    def test_pipeline_without_llm_cites_its_sources(self, db_session, tmp_path, monkeypatch):
        uid = _user(db_session).id
        src = _source(db_session, uid, _vault(tmp_path, {"fw.md": FIREWALLS}))
        scan_and_ingest(db_session, src.id)
        monkeypatch.setattr(rag.ai_client, "ai_available", lambda: False)
        monkeypatch.setattr(rag.ai_client, "generate", lambda *a, **kw: None)

        result = rag.run_pipeline(db_session, uid, "stateful firewall")

        assert result["ai_used"] is False
        assert "[source: fw.md]" in result["answer"]
        assert [c["source_path"] for c in result["citations"]["citations"]] == ["fw.md"]

    def test_pipeline_with_no_hits_says_not_found(self, db_session):
        uid = _user(db_session).id

        result = rag.run_pipeline(db_session, uid, "anything at all")

        assert result["items"] == [] and result["answer"].startswith("Not found")


# --------------------------------------------------------------------------- #
# Watcher and jobs
# --------------------------------------------------------------------------- #


def _event(event_type: str, src: str, dest: str | None = None):
    return SimpleNamespace(event_type=event_type, src_path=src, dest_path=dest)


class TestWatcher:
    @pytest.mark.parametrize(
        "event, expected",
        [
            (_event("modified", "/vault/notes/a.md"), True),
            (_event("created", "/vault/notes/sub/b.pdf"), True),
            (_event("deleted", "/vault/notes/a.md"), True),
            (_event("opened", "/vault/notes/a.md"), False),  # reading is not a change
            (_event("closed", "/vault/notes/a.md"), False),
            (_event("modified", "/vault/.obsidian/workspace.json"), False),
            (_event("modified", "/vault/.git/index"), False),
            (_event("moved", "/vault/.trash/a.md", "/vault/notes/a.md"), True),
            (_event("moved", "/vault/.obsidian/a", "/vault/.obsidian/b"), False),
        ],
    )
    def test_only_content_changes_trigger_a_scan(self, event, expected):
        assert watcher._should_trigger(event) is expected

    def test_a_burst_of_events_runs_one_scan(self, monkeypatch):
        scans: list[float] = []
        monkeypatch.setattr(watcher, "_poll_once", lambda factory: scans.append(time.monotonic()))
        monkeypatch.setattr(watcher, "EVENT_DEBOUNCE_SECONDS", 0.15)
        watcher._stop.clear()
        watcher._scan_requested.clear()
        worker = threading.Thread(target=watcher._event_loop, args=(None,), daemon=True)
        worker.start()
        try:
            for _ in range(25):
                watcher.request_scan()
                time.sleep(0.01)
            deadline = time.monotonic() + 3
            while not scans and time.monotonic() < deadline:
                time.sleep(0.02)
            time.sleep(0.4)  # long enough for a second scan, had one been queued
        finally:
            watcher._stop.set()
            worker.join(timeout=3)
            watcher._stop.clear()

        assert len(scans) == 1

    def test_scans_never_overlap(self, monkeypatch):
        running = {"now": 0, "max": 0}

        def slow_scan(_factory):
            running["now"] += 1
            running["max"] = max(running["max"], running["now"])
            time.sleep(0.05)
            running["now"] -= 1

        monkeypatch.setattr(watcher, "_scan_all_sources", slow_scan)
        threads = [threading.Thread(target=watcher._poll_once, args=(None,)) for _ in range(5)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=5)

        assert running["max"] == 1


class TestJobs:
    def test_disabling_ai_does_not_force_inline_jobs(self, monkeypatch):
        import sys

        from app.services.kb import jobs

        monkeypatch.setattr(settings, "AI_ENABLED", False)
        monkeypatch.setattr(settings, "KB_JOBS_SYNC", False)
        assert jobs.sync_mode() is True  # under pytest jobs always run inline

        monkeypatch.delitem(sys.modules, "pytest")
        assert jobs.sync_mode() is False  # AI off no longer implies inline
        monkeypatch.setattr(settings, "KB_JOBS_SYNC", True)
        assert jobs.sync_mode() is True

    def test_interrupted_scan_resumes_after_restart(self, db_session, tmp_path):
        from app.models import KbJob
        from app.services.kb import jobs

        uid = _user(db_session).id
        src = _source(db_session, uid, _vault(tmp_path, {"bio.md": PHOTOSYNTHESIS}))
        # A scan that was running when the process died.
        job = KbJob(
            user_id=uid, job_type="scan", status="running", ref_type="source", ref_id=src.id
        )
        db_session.add(job)
        db_session.commit()
        job_id = job.id

        class _KeepOpen:
            """The fixture session, minus ``close`` (the job runner closes its session)."""

            def __init__(self, inner):
                self._inner = inner

            def __getattr__(self, name):
                return getattr(self._inner, name)

            def close(self):
                pass

        recovered = jobs.resume_interrupted_jobs(lambda: _KeepOpen(db_session))

        db_session.expire_all()
        assert recovered == 1
        assert db_session.query(KbJob).filter(KbJob.id == job_id).one().status == "done"
        doc = _doc(db_session, src.id, "bio.md")
        assert doc.status == "unchanged"
        assert all(h is not None for _, h in _chunk_vector_pairs(db_session, doc.id))
