"""Safe embedding migration (Second Brain Phase 3).

A migration builds a second embedding space beside the active one, validates
it, switches atomically, can be rolled back, and deletes old vectors only on
explicit, confirmed request.

Two kinds of model pair are used:

- **hash 384 → hash 256**: the deterministic embedder at two dimensions. Fast,
  and a mix-up shows immediately as a length mismatch.
- **BAAI/bge-small-en-v1.5 → sentence-transformers/all-MiniLM-L6-v2**: two real
  sentence models with the *same* dimension (384), so only the recorded space
  tells their vectors apart. Skipped when the models cannot be loaded.

No test relabels existing rows to stand in for another model.
"""

from __future__ import annotations

import json
import threading

import pytest
from sqlalchemy import create_engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, sessionmaker

from app.config import settings
from app.database import Base
from app.models import (
    KbChunk,
    KbDocument,
    KbDocumentTag,
    KbEdge,
    KbEmbedding,
    KbEmbeddingSpace,
    KbJob,
    KbSource,
    User,
)
from app.services import embeddings
from app.services.kb import (
    KbService,
    embedding_migration as migration,
    embedding_space,
    integrity,
    jobs,
    vector_index,
)
from app.services.kb.embedding_migration import MigrationError
from app.services.kb.embedding_space import EmbeddingUnavailable, Space
from app.services.kb.neardup import scan_duplicates
from app.services.kb.scanner import scan_and_ingest
from app.services.kb.search import KbSearcher

HASH_A = f"hash:token-hash:{settings.EMBEDDINGS_DIM}"
HASH_B = "hash:token-hash:256"
BGE = "BAAI/bge-small-en-v1.5"
MINILM = "sentence-transformers/all-MiniLM-L6-v2"

NOTES = {
    "bio.md": "# Photosynthesis\n\nChlorophyll absorbs sunlight to make glucose in plants.\n",
    "fw.md": "# Firewalls\n\nA stateful firewall tracks connections and filters packets.\n",
    "dns.md": "# DNS\n\nA resolver looks up the address record for a domain name.\n",
}


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #


def _user(db: Session, username: str = "migration-user") -> User:
    user = db.query(User).filter(User.username == username).first()
    if user is None:
        user = User(name=username, username=username, email=f"{username}@test.com", role="student")
        db.add(user)
        db.commit()
        db.refresh(user)
    return user


def _vault(db: Session, tmp_path, files: dict[str, str] = NOTES):
    uid = _user(db).id
    for rel, text in files.items():
        (tmp_path / rel).write_text(text)
    src = KbSource(
        user_id=uid, name="notes", source_type="vault_folder", root_path=str(tmp_path), enabled=True
    )
    db.add(src)
    db.commit()
    db.refresh(src)
    scan_and_ingest(db, src.id)
    return uid, src


def _doc(db: Session, src: KbSource, path_rel: str) -> KbDocument:
    db.expire_all()
    return (
        db.query(KbDocument)
        .filter(KbDocument.source_id == src.id, KbDocument.path_rel == path_rel)
        .one()
    )


def _rows(db: Session, uid: int, key: str) -> list[KbEmbedding]:
    db.expire_all()
    return (
        db.query(KbEmbedding)
        .filter(KbEmbedding.user_id == uid, KbEmbedding.space == key)
        .order_by(KbEmbedding.chunk_id)
        .all()
    )


def _snapshot(db: Session, uid: int, key: str) -> dict[int, tuple]:
    """chunk id → (row id, vector text, hash) for one space, to prove a space
    was not touched."""
    return {r.chunk_id: (r.id, r.vector, r.content_hash) for r in _rows(db, uid, key)}


def _chunks(db: Session, uid: int) -> int:
    return db.query(KbChunk).filter(KbChunk.user_id == uid).count()


def _status(db: Session, uid: int) -> dict[str, str]:
    db.expire_all()
    return {r.space_key: r.status for r in embedding_space.registered(db, uid)}


def _semantic(db: Session, uid: int, query: str) -> list[str]:
    return [i["source_path"] for i in KbSearcher(db, uid).search(query, mode="semantic")["items"]]


def _ready(db: Session, uid: int, provider="hash", model=None, dim=256) -> KbEmbeddingSpace:
    """Start a migration (the job runs inline under pytest) and validate it."""
    row = migration.start(db, uid, provider, model, dim)
    report = migration.validate(db, uid, row.id)
    assert report["ok"], report
    return migration.get_space(db, uid, row.id)


@pytest.fixture
def vault(db_session, tmp_path):
    uid, src = _vault(db_session, tmp_path)
    return uid, src, tmp_path


# --------------------------------------------------------------------------- #
# Upgrading an existing database
# --------------------------------------------------------------------------- #


class TestModelUnavailable:
    """If the active space's model cannot run, nothing is stored under another
    model's name and nothing already stored is touched."""

    def test_search_falls_back_to_keywords_and_ingestion_leaves_the_note_pending(
        self, db_session, vault, monkeypatch
    ):
        uid, src, root = vault
        before = _snapshot(db_session, uid, HASH_A)

        def unavailable(space, texts):
            raise EmbeddingUnavailable("model files missing")

        monkeypatch.setattr(embedding_space, "embed", unavailable)

        assert _semantic(db_session, uid, "stateful firewall packets") == []
        hybrid = KbSearcher(db_session, uid).search("firewall", mode="hybrid")["items"]
        assert [i["source_path"] for i in hybrid] == ["fw.md"]  # keyword leg still answers

        (root / "tls.md").write_text("# TLS\n\nA handshake negotiates keys before data is sent.\n")
        summary = scan_and_ingest(db_session, src.id)

        tls = _doc(db_session, src, "tls.md")
        assert summary["ingested"] == 1 and summary["embedded"] == 0
        assert tls.embedding_dirty is True  # retried by the next scan or reindex
        assert _snapshot(db_session, uid, HASH_A).items() >= before.items()  # nothing lost or rewritten
        assert db_session.query(KbEmbedding).filter(KbEmbedding.space != HASH_A).count() == 0
        monkeypatch.undo()
        scan_and_ingest(db_session, src.id)
        assert _doc(db_session, src, "tls.md").embedding_dirty is False


class TestRelevanceFloor:
    """Similarity scores are not comparable between models, so a floor measured
    on one model must not be applied to another (found by activating a second
    real model on a 1,572-note vault: a correct paraphrase scored 0.32 against
    a floor of 0.6 and was dropped)."""

    def test_the_calibrated_floor_applies_only_to_the_model_it_was_measured_on(self):
        from app.services.kb.search import _semantic_floor

        calibrated = Space("fastembed", settings.KB_SEMANTIC_MIN_SCORE_MODEL, 384)
        other = Space("fastembed", MINILM, 384)
        fallback = Space("hash", "token-hash", 384)

        assert _semantic_floor(calibrated) == settings.KB_SEMANTIC_MIN_SCORE == 0.6
        assert _semantic_floor(other) == 0.0
        assert _semantic_floor(fallback) == settings.KB_SEMANTIC_MIN_SCORE_FALLBACK

    def test_a_floor_can_be_configured_for_the_new_model(self, monkeypatch):
        from app.services.kb.search import _semantic_floor

        monkeypatch.setattr(settings, "KB_SEMANTIC_MIN_SCORE_MODEL", MINILM)
        monkeypatch.setattr(settings, "KB_SEMANTIC_MIN_SCORE", 0.3)

        assert _semantic_floor(Space("fastembed", MINILM, 384)) == 0.3
        assert _semantic_floor(Space("fastembed", BGE, 384)) == 0.0


class TestSchemaUpgrade:
    OLD_TABLE = (
        "CREATE TABLE kb_embeddings (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, "
        "chunk_id INTEGER NOT NULL, model VARCHAR(100), dim INTEGER, content_hash VARCHAR(64), "
        "vector TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)"
    )

    def _upgrade(self, tmp_path, monkeypatch, ddl: list[str]):
        from sqlalchemy import text

        from app import database

        legacy = create_engine(f"sqlite:///{tmp_path / 'legacy.db'}")
        # Every other table as it is today; only kb_embeddings is put back into
        # its pre-Phase-2 shape (and the registry table is removed).
        Base.metadata.create_all(bind=legacy)
        with legacy.begin() as conn:
            conn.execute(text("DROP TABLE kb_embeddings"))
            conn.execute(text("DROP TABLE kb_embedding_spaces"))
            for statement in ddl:
                conn.execute(text(statement))
        monkeypatch.setattr(database, "engine", legacy)
        database.migrate_schema()
        return legacy

    def test_the_old_one_vector_per_chunk_index_becomes_one_per_chunk_and_space(
        self, tmp_path, monkeypatch
    ):
        from sqlalchemy import text

        legacy = self._upgrade(
            tmp_path,
            monkeypatch,
            [
                self.OLD_TABLE,
                "CREATE UNIQUE INDEX ix_kb_embeddings_chunk_id ON kb_embeddings (chunk_id)",
                "INSERT INTO kb_embeddings (user_id, chunk_id, model, dim, vector) "
                "VALUES (1, 7, 'fastembed', 384, '[0.1]')",
            ],
        )

        with legacy.begin() as conn:
            unique = {r[1]: bool(r[2]) for r in conn.execute(text("PRAGMA index_list('kb_embeddings')"))}
            assert unique["ix_kb_embeddings_chunk_id"] is False  # still an index, no longer unique
            assert unique["uq_kb_embeddings_chunk_space"] is True
            columns = {r[1] for r in conn.execute(text("PRAGMA table_info('kb_embeddings')"))}
            assert "space" in columns
            assert conn.execute(text("SELECT vector FROM kb_embeddings")).scalar() == "[0.1]"
            # A second space for the same chunk is now allowed; a second row in the same space is not.
            conn.execute(
                text("INSERT INTO kb_embeddings (user_id, chunk_id, space, vector) VALUES (1, 7, 'b', '[]')")
            )
        with pytest.raises(IntegrityError):
            with legacy.begin() as conn:
                conn.execute(
                    text("INSERT INTO kb_embeddings (user_id, chunk_id, space, vector) VALUES (1, 7, 'b', '[]')")
                )
        # The registry table exists too.
        with legacy.begin() as conn:
            assert conn.execute(text("SELECT count(*) FROM kb_embedding_spaces")).scalar() == 0

    def test_running_the_upgrade_twice_changes_nothing(self, tmp_path, monkeypatch):
        from sqlalchemy import text

        from app import database

        legacy = self._upgrade(tmp_path, monkeypatch, [self.OLD_TABLE])
        with legacy.begin() as conn:
            before = sorted(r[1:3] for r in conn.execute(text("PRAGMA index_list('kb_embeddings')")))

        database.migrate_schema()

        with legacy.begin() as conn:
            assert sorted(r[1:3] for r in conn.execute(text("PRAGMA index_list('kb_embeddings')"))) == before

    def test_a_table_of_an_unknown_shape_is_left_alone(self, tmp_path, monkeypatch):
        self._upgrade(tmp_path, monkeypatch, ["CREATE TABLE kb_embeddings (id INTEGER PRIMARY KEY)"])


# --------------------------------------------------------------------------- #
# 16. An index that was never migrated behaves as before
# --------------------------------------------------------------------------- #


class TestSingleSpace:
    def test_search_works_without_any_registry_row_and_reading_creates_none(
        self, db_session, vault
    ):
        uid, _, _ = vault
        db_session.query(KbEmbeddingSpace).delete()
        db_session.commit()

        info = migration.overview(db_session, uid)

        assert info["active"] == HASH_A and info["active_id"] is None and info["spaces"] == []
        assert db_session.query(KbEmbeddingSpace).count() == 0  # a read wrote nothing
        assert _semantic(db_session, uid, "stateful firewall packets")[0] == "fw.md"

    def test_ingestion_registers_the_active_space_once(self, db_session, vault):
        uid, _, _ = vault

        assert _status(db_session, uid) == {HASH_A: "active"}
        assert len(_rows(db_session, uid, HASH_A)) == _chunks(db_session, uid)
        assert integrity.audit(db_session, uid)["ok"] is True

    def test_the_database_refuses_a_second_active_space(self, db_session, vault):
        uid, _, _ = vault
        db_session.add(
            KbEmbeddingSpace(
                user_id=uid, space_key=HASH_B, provider="hash", model="token-hash", dim=256,
                status="active",
            )
        )

        with pytest.raises(IntegrityError):
            db_session.commit()
        db_session.rollback()

    def test_the_database_refuses_two_vectors_for_one_chunk_in_one_space(self, db_session, vault):
        uid, _, _ = vault
        first = _rows(db_session, uid, HASH_A)[0]
        db_session.add(
            KbEmbedding(
                user_id=uid, chunk_id=first.chunk_id, space=HASH_A, model="local",
                dim=first.dim, vector=first.vector, content_hash=first.content_hash,
            )
        )

        with pytest.raises(IntegrityError):
            db_session.commit()
        db_session.rollback()


# --------------------------------------------------------------------------- #
# 1, 2, 5. Side-by-side generation
# --------------------------------------------------------------------------- #


class TestSideBySide:
    def test_a_migration_builds_a_second_space_and_leaves_the_first_untouched(
        self, db_session, vault
    ):
        uid, _, _ = vault
        before = _snapshot(db_session, uid, HASH_A)

        row = migration.start(db_session, uid, "hash", dim=256)

        assert _status(db_session, uid) == {HASH_A: "active", HASH_B: "building"}
        assert _snapshot(db_session, uid, HASH_A) == before  # same rows, same bytes
        new = _rows(db_session, uid, HASH_B)
        assert len(new) == len(before) == _chunks(db_session, uid)
        assert {len(json.loads(r.vector)) for r in new} == {256}
        assert {(r.model, r.dim) for r in new} == {("local", 256)}
        info = migration.describe(db_session, row)
        assert info["missing_chunks"] == 0 and info["vector_count"] == len(new)
        job = db_session.get(KbJob, row.job_id)
        assert (job.job_type, job.status) == ("embed_migrate", "done")
        assert job.processed_items == job.total_items == len(new)

    def test_retrieval_keeps_using_the_active_space_while_a_candidate_exists(
        self, db_session, vault
    ):
        uid, _, _ = vault
        migration.start(db_session, uid, "hash", dim=256)

        assert embedding_space.active(db_session, uid).id == HASH_A
        index = vector_index.describe(db_session, uid)
        assert index["dim"] == settings.EMBEDDINGS_DIM and index["vectors"] == _chunks(db_session, uid)
        assert _semantic(db_session, uid, "stateful firewall packets")[0] == "fw.md"
        # Counts and checks cover the active space, not both.
        report = integrity.audit(db_session, uid)
        assert report["ok"] is True and report["totals"]["index_vectors"] == _chunks(db_session, uid)
        assert report["embedding_space"]["other_spaces"] == {HASH_B: _chunks(db_session, uid)}
        from app.services.kb.embedder import stats

        assert stats(db_session, uid)["embedding_count"] == _chunks(db_session, uid)

    def test_running_the_job_again_adds_nothing(self, db_session, vault):
        uid, _, _ = vault
        row = migration.start(db_session, uid, "hash", dim=256)
        before = _snapshot(db_session, uid, HASH_B)

        again = migration.resume(db_session, uid, row.id)

        assert _snapshot(db_session, uid, HASH_B) == before
        summary = json.loads(db_session.get(KbJob, again.job_id).summary_json)
        assert summary["embedded"] == 0 and summary["complete"] is True

    def test_start_is_refused_for_the_active_space_and_while_another_migration_runs(
        self, db_session, vault
    ):
        uid, _, _ = vault
        with pytest.raises(MigrationError, match="already the active"):
            migration.start(db_session, uid, "hash", dim=settings.EMBEDDINGS_DIM)
        migration.start(db_session, uid, "hash", dim=256)

        with pytest.raises(MigrationError, match="already in progress"):
            migration.start(db_session, uid, "hash", dim=128)
        with pytest.raises(MigrationError, match="already exists"):
            migration.start(db_session, uid, "hash", dim=256)
        with pytest.raises(MigrationError, match="unknown provider"):
            migration.start(db_session, uid, "openai", "text-embedding-3-small")

    def test_starting_labels_older_unlabelled_vectors_without_changing_them(
        self, db_session, vault
    ):
        uid, _, _ = vault
        for row in _rows(db_session, uid, HASH_A):  # as written before spaces were recorded
            row.space = None
        db_session.commit()
        vectors = {r.chunk_id: r.vector for r in db_session.query(KbEmbedding)}

        migration.start(db_session, uid, "hash", dim=256)

        assert {c: v[1] for c, v in _snapshot(db_session, uid, HASH_A).items()} == vectors
        assert db_session.query(KbEmbedding).filter(KbEmbedding.space.is_(None)).count() == 0


# --------------------------------------------------------------------------- #
# 3, 4, 17. Interruption, partial failure, restart
# --------------------------------------------------------------------------- #


class TestRecovery:
    def test_a_chunk_that_cannot_be_embedded_fails_the_space_but_not_the_others(
        self, db_session, vault, monkeypatch
    ):
        uid, src, _ = vault
        real = embedding_space.embed

        def flaky(space: Space, texts: list[str]):
            if space.id == HASH_B and any("firewall" in t for t in texts):
                raise EmbeddingUnavailable("tokenizer rejected the text")
            return real(space, texts)

        monkeypatch.setattr(embedding_space, "embed", flaky)
        row = migration.start(db_session, uid, "hash", dim=256)

        db_session.refresh(row)
        fw = _doc(db_session, src, "fw.md")
        fw_chunks = {c.id for c in db_session.query(KbChunk).filter(KbChunk.document_id == fw.id)}
        done = {r.chunk_id for r in _rows(db_session, uid, HASH_B)}
        assert row.status == "failed" and "tokenizer rejected" in row.last_error
        assert done and not (done & fw_chunks) and len(done) == _chunks(db_session, uid) - len(fw_chunks)
        job = db_session.get(KbJob, row.job_id)
        assert job.status == "failed" and "could not be embedded" in job.error
        # A failed space can be neither validated nor activated.
        with pytest.raises(MigrationError):
            migration.validate(db_session, uid, row.id)
        with pytest.raises(MigrationError):
            migration.activate(db_session, uid, row.id)

        monkeypatch.undo()
        resumed = migration.resume(db_session, uid, row.id)

        assert resumed.status == "building" and resumed.last_error is None
        assert {r.chunk_id for r in _rows(db_session, uid, HASH_B)} == done | fw_chunks
        assert migration.validate(db_session, uid, row.id)["ok"] is True

    def test_when_the_model_is_unavailable_the_job_stops_and_the_active_space_is_unaffected(
        self, db_session, vault, monkeypatch
    ):
        uid, _, _ = vault
        before = _snapshot(db_session, uid, HASH_A)
        real = embedding_space.embed

        def down(space: Space, texts: list[str]):
            if space.id == HASH_B:
                raise EmbeddingUnavailable("model files missing")
            return real(space, texts)

        monkeypatch.setattr(embedding_space, "embed", down)
        row = migration.start(db_session, uid, "hash", dim=256)

        db_session.refresh(row)
        assert row.status == "failed" and _rows(db_session, uid, HASH_B) == []
        assert _snapshot(db_session, uid, HASH_A) == before
        assert _semantic(db_session, uid, "stateful firewall packets")[0] == "fw.md"

    def test_a_job_cut_off_by_a_restart_is_finished_at_startup(self, db_session, vault, monkeypatch):
        uid, _, _ = vault
        monkeypatch.setattr(migration, "BATCH_SIZE", 1)
        real_write = migration._write_vectors
        written = {"n": 0}

        def crash_after_first(*args, **kwargs):
            if written["n"] >= 1:
                raise KeyboardInterrupt("process killed")
            written["n"] += 1
            return real_write(*args, **kwargs)

        monkeypatch.setattr(migration, "_write_vectors", crash_after_first)
        with pytest.raises(KeyboardInterrupt):
            migration.start(db_session, uid, "hash", dim=256)
        db_session.rollback()
        monkeypatch.undo()

        # What a killed process leaves behind: a partial space and a job that
        # still says "running".
        row = db_session.query(KbEmbeddingSpace).filter_by(space_key=HASH_B).one()
        job = db_session.get(KbJob, row.job_id)
        assert row.status == "building" and job.status == "running"
        assert len(_rows(db_session, uid, HASH_B)) == 1
        job_id, space_id = job.id, row.id

        # The startup routine closes the session it is given.
        recovered = jobs.resume_interrupted_jobs(lambda: db_session)

        assert recovered == 1
        assert db_session.get(KbJob, job_id).status == "done"
        rows = _rows(db_session, uid, HASH_B)
        assert len(rows) == _chunks(db_session, uid) == len({r.chunk_id for r in rows})
        assert migration.validate(db_session, uid, space_id)["ok"] is True

    def test_a_job_left_running_by_a_crash_needs_force_to_be_taken_over(self, db_session, vault):
        uid, _, _ = vault
        row = migration.start(db_session, uid, "hash", dim=256)
        victim = _rows(db_session, uid, HASH_B)[0]
        db_session.delete(victim)
        stale = db_session.get(KbJob, row.job_id)
        stale.status = "running"  # what kill -9 leaves behind
        db_session.commit()

        with pytest.raises(MigrationError, match="recorded as running"):
            migration.resume(db_session, uid, row.id)
        assert len(_rows(db_session, uid, HASH_B)) == _chunks(db_session, uid) - 1

        resumed = migration.resume(db_session, uid, row.id, force=True)

        db_session.refresh(stale)
        assert (stale.status, stale.error) == ("interrupted", "superseded by a forced resume")
        assert resumed.job_id != stale.id
        assert len(_rows(db_session, uid, HASH_B)) == _chunks(db_session, uid)

    def test_cancelling_keeps_the_vectors_and_blocks_activation(self, db_session, vault):
        uid, _, _ = vault
        row = _ready(db_session, uid)

        cancelled = migration.cancel(db_session, uid, row.id)

        assert cancelled.status == "failed" and cancelled.last_error == "cancelled"
        assert len(_rows(db_session, uid, HASH_B)) == _chunks(db_session, uid)
        with pytest.raises(MigrationError):
            migration.activate(db_session, uid, row.id)
        assert embedding_space.active(db_session, uid).id == HASH_A


# --------------------------------------------------------------------------- #
# 6, 7, 8. Notes change while a migration is in progress
# --------------------------------------------------------------------------- #


class TestNotesChangeDuringMigration:
    def test_a_new_note_gets_a_vector_in_both_spaces(self, db_session, vault):
        uid, src, root = vault
        migration.start(db_session, uid, "hash", dim=256)

        (root / "tls.md").write_text("# TLS\n\nA handshake negotiates keys before data is sent.\n")
        scan_and_ingest(db_session, src.id)

        tls = _doc(db_session, src, "tls.md")
        ids = {c.id for c in db_session.query(KbChunk).filter(KbChunk.document_id == tls.id)}
        assert ids
        assert ids <= {r.chunk_id for r in _rows(db_session, uid, HASH_A)}
        assert ids <= {r.chunk_id for r in _rows(db_session, uid, HASH_B)}

    def test_an_edited_note_is_replaced_in_both_spaces(self, db_session, vault):
        uid, src, root = vault
        row = migration.start(db_session, uid, "hash", dim=256)

        (root / "bio.md").write_text("# Photosynthesis\n\nThe Calvin cycle fixes carbon into sugar.\n")
        scan_and_ingest(db_session, src.id)

        total = _chunks(db_session, uid)
        for key in (HASH_A, HASH_B):
            rows = _rows(db_session, uid, key)
            assert len(rows) == total
            contents = dict(db_session.query(KbChunk.id, KbChunk.content))
            assert all(r.content_hash == embeddings.embedding_hash(contents[r.chunk_id]) for r in rows)
        assert migration.validate(db_session, uid, row.id)["ok"] is True

    def test_a_deleted_note_leaves_no_vector_in_either_space(self, db_session, vault):
        uid, src, _ = vault
        row = migration.start(db_session, uid, "hash", dim=256)
        fw = _doc(db_session, src, "fw.md")

        KbService.delete_document(db_session, fw)
        db_session.commit()

        assert db_session.query(KbEmbedding).outerjoin(
            KbChunk, KbChunk.id == KbEmbedding.chunk_id
        ).filter(KbChunk.id.is_(None)).count() == 0
        assert len(_rows(db_session, uid, HASH_B)) == _chunks(db_session, uid)
        assert migration.validate(db_session, uid, row.id)["ok"] is True

    def test_a_candidate_that_fell_behind_fails_validation_until_it_is_resumed(
        self, db_session, vault, monkeypatch
    ):
        uid, src, root = vault
        row = migration.start(db_session, uid, "hash", dim=256)
        # The best-effort top-up after ingest does not happen.
        monkeypatch.setattr(migration, "top_up_candidates", lambda *a, **k: None)
        (root / "tls.md").write_text("# TLS\n\nA handshake negotiates keys before data is sent.\n")
        scan_and_ingest(db_session, src.id)

        report = migration.validate(db_session, uid, row.id)

        assert report["ok"] is False and report["checks"]["coverage"]["missing"] >= 1
        assert migration.get_space(db_session, uid, row.id).status == "building"
        with pytest.raises(MigrationError, match="passed validation"):
            migration.activate(db_session, uid, row.id)

        migration.resume(db_session, uid, row.id)
        assert migration.validate(db_session, uid, row.id)["ok"] is True


# --------------------------------------------------------------------------- #
# 9. Validation
# --------------------------------------------------------------------------- #


class TestValidation:
    def test_a_complete_candidate_passes_and_the_report_is_kept(self, db_session, vault):
        uid, _, _ = vault
        row = migration.start(db_session, uid, "hash", dim=256)

        report = migration.validate(db_session, uid, row.id)

        assert report["ok"] is True
        assert set(report["checks"]) == {
            "coverage", "dimensions", "duplicates", "orphans", "incompatible",
            "stale", "isolated_index", "retrieval",
        }
        retrieval = report["checks"]["retrieval"]
        assert retrieval["sample"] == _chunks(db_session, uid)
        assert retrieval["recall_at_1"] == retrieval["recall_at_5"] == 1.0
        stored = migration.describe(db_session, migration.get_space(db_session, uid, row.id))
        assert stored["status"] == "ready" and stored["validation"] == report
        assert stored["validated_at"] is not None

    @pytest.mark.parametrize(
        "damage, failing",
        [
            ("delete_one", "coverage"),
            ("wrong_length", "dimensions"),
            ("wrong_recorded_dim", "dimensions"),
            ("wrong_marker", "incompatible"),
            ("stale_hash", "stale"),
            ("orphan", "orphans"),
        ],
    )
    def test_each_kind_of_damage_fails_its_check_and_blocks_activation(
        self, db_session, vault, damage, failing
    ):
        uid, _, _ = vault
        row = migration.start(db_session, uid, "hash", dim=256)
        victim = _rows(db_session, uid, HASH_B)[0]
        if damage == "delete_one":
            db_session.delete(victim)
        elif damage == "wrong_length":
            victim.vector = json.dumps([0.1] * 300)
        elif damage == "wrong_recorded_dim":
            victim.dim = 384
        elif damage == "wrong_marker":
            victim.model = "fastembed"
        elif damage == "stale_hash":
            victim.content_hash = "0" * 64
        elif damage == "orphan":
            db_session.add(
                KbEmbedding(
                    user_id=uid, chunk_id=987_654, space=HASH_B, model="local", dim=256,
                    vector=json.dumps([0.0] * 256), content_hash="x",
                )
            )
        db_session.commit()
        vector_index.invalidate()

        report = migration.validate(db_session, uid, row.id)

        assert report["ok"] is False and report["checks"][failing]["ok"] is False
        stored = migration.get_space(db_session, uid, row.id)
        assert stored.status == "building"
        assert json.loads(stored.validation_json)["ok"] is False
        with pytest.raises(MigrationError):
            migration.activate(db_session, uid, row.id)
        assert embedding_space.active(db_session, uid).id == HASH_A

    def test_validation_searches_only_the_candidate(self, db_session, vault, monkeypatch):
        uid, _, _ = vault
        row = migration.start(db_session, uid, "hash", dim=256)
        searched: list[str] = []
        real = vector_index.search

        def spy(db, user_id, qvec, limit=20, exclude_chunk_ids=None, space=None):
            searched.append((space.id, len(qvec)))
            return real(db, user_id, qvec, limit=limit, exclude_chunk_ids=exclude_chunk_ids, space=space)

        monkeypatch.setattr(vector_index, "search", spy)
        migration.validate(db_session, uid, row.id)

        assert searched and set(searched) == {(HASH_B, 256)}


# --------------------------------------------------------------------------- #
# 10, 11, 13. Activation and rollback
# --------------------------------------------------------------------------- #


class TestActivation:
    def test_activation_switches_everything_and_keeps_the_old_vectors(self, db_session, vault):
        uid, _, _ = vault
        before = _snapshot(db_session, uid, HASH_A)
        row = _ready(db_session, uid)

        activated = migration.activate(db_session, uid, row.id)

        assert _status(db_session, uid) == {HASH_A: "retired", HASH_B: "active"}
        assert activated.previous_space_id is not None and activated.activated_at is not None
        assert _snapshot(db_session, uid, HASH_A) == before
        index = vector_index.describe(db_session, uid)
        assert (index["dim"], index["vectors"]) == (256, _chunks(db_session, uid))
        assert _semantic(db_session, uid, "stateful firewall packets")[0] == "fw.md"
        assert integrity.audit(db_session, uid)["ok"] is True
        assert migration.overview(db_session, uid)["rollback_to"] == HASH_A

    def test_new_notes_are_embedded_in_the_new_active_space_only(self, db_session, vault):
        uid, src, root = vault
        migration.activate(db_session, uid, _ready(db_session, uid).id)
        retired_before = _snapshot(db_session, uid, HASH_A)

        (root / "tls.md").write_text("# TLS\n\nA handshake negotiates keys before data is sent.\n")
        scan_and_ingest(db_session, src.id)

        tls = _doc(db_session, src, "tls.md")
        ids = {c.id for c in db_session.query(KbChunk).filter(KbChunk.document_id == tls.id)}
        assert ids <= {r.chunk_id for r in _rows(db_session, uid, HASH_B)}
        assert _snapshot(db_session, uid, HASH_A) == retired_before  # retired space is frozen
        assert "tls.md" in _semantic(db_session, uid, "handshake negotiates keys")

    def test_near_duplicates_use_the_active_space(self, db_session, tmp_path):
        text = "# Routing\n\n" + "Dynamic routing protocols exchange reachability between routers. " * 6
        uid, _ = _vault(db_session, tmp_path, {"a.md": text, "b.md": text + "\nOne more line.\n"})
        migration.activate(db_session, uid, _ready(db_session, uid).id)
        db_session.query(KbEdge).filter(KbEdge.relation == "DUPLICATE_OF").delete()
        db_session.commit()
        used: list[int] = []
        from app.services.kb import neardup

        real = neardup._normalized_vec

        def spy(vector, dim):
            used.append(dim)
            return real(vector, dim)

        import pytest as _pytest

        with _pytest.MonkeyPatch.context() as mp:
            mp.setattr(neardup, "_normalized_vec", spy)
            pairs = scan_duplicates(db_session, uid)

        assert len(pairs) == 1 and set(used) == {256}

    def test_every_vector_dependent_feature_follows_the_active_space(self, db_session, vault):
        """Hybrid search, Tutor and RAG retrieval, related notes and automatic
        linking each read the active space and nothing else. The two spaces use
        different dimensions, so a feature that read the wrong one would fail
        outright (length mismatch), not just rank differently."""
        from app.services.kb import auto_link, rag, related, tutor

        uid, src, _ = vault
        migration.activate(db_session, uid, _ready(db_session, uid).id)
        fw = _doc(db_session, src, "fw.md")

        hybrid = KbSearcher(db_session, uid).search("stateful firewall packets", mode="hybrid")["items"]
        assert hybrid and hybrid[0]["source_path"] == "fw.md"
        assert [i["source_path"] for i in tutor.retrieve_chunks(db_session, uid, "stateful firewall packets")][:1] == ["fw.md"]
        assert [i["source_path"] for i in rag.retrieve(db_session, uid, "stateful firewall packets")][:1] == ["fw.md"]

        vec = related.doc_avg_embedding(db_session, uid, fw.id)
        assert vec is not None and len(vec) == 256
        assert related.infer_related_for_doc(db_session, uid, fw.id) >= 0
        assert isinstance(auto_link.run(db_session, uid), dict)  # reads 256-dimension vectors only

        # And back again: the same calls now see the 384-dimension space.
        migration.rollback(db_session, uid)
        assert len(related.doc_avg_embedding(db_session, uid, fw.id)) == settings.EMBEDDINGS_DIM
        assert [i["source_path"] for i in tutor.retrieve_chunks(db_session, uid, "stateful firewall packets")][:1] == ["fw.md"]

    def test_a_failed_activation_changes_nothing(self, db_session, vault, monkeypatch):
        uid, src, root = vault
        row = _ready(db_session, uid)
        # A note arrives after validation and the candidate is not topped up.
        monkeypatch.setattr(migration, "top_up_candidates", lambda *a, **k: None)
        (root / "tls.md").write_text("# TLS\n\nA handshake negotiates keys before data is sent.\n")
        scan_and_ingest(db_session, src.id)

        with pytest.raises(MigrationError, match="have no vector"):
            migration.activate(db_session, uid, row.id)

        assert _status(db_session, uid) == {HASH_A: "active", HASH_B: "ready"}
        assert embedding_space.active_row(db_session, uid).retired_at is None
        assert "tls.md" in _semantic(db_session, uid, "handshake negotiates keys")

    def test_only_a_validated_space_can_be_activated(self, db_session, vault):
        uid, _, _ = vault
        row = migration.start(db_session, uid, "hash", dim=256)  # complete, not validated

        with pytest.raises(MigrationError, match="passed validation"):
            migration.activate(db_session, uid, row.id)

    def test_rollback_restores_the_previous_space_and_catches_it_up(self, db_session, vault):
        uid, src, root = vault
        migration.activate(db_session, uid, _ready(db_session, uid).id)
        (root / "tls.md").write_text("# TLS\n\nA handshake negotiates keys before data is sent.\n")
        (root / "bio.md").write_text("# Photosynthesis\n\nThe Calvin cycle fixes carbon into sugar.\n")
        scan_and_ingest(db_session, src.id)
        new_space = _snapshot(db_session, uid, HASH_B)

        result = migration.rollback(db_session, uid)

        assert result["active"] == HASH_A and result["retired"] == HASH_B
        assert result["caught_up_passages"] >= 2 and result["documents_flagged_for_embedding"] == 0
        assert _status(db_session, uid) == {HASH_A: "active", HASH_B: "retired"}
        assert _snapshot(db_session, uid, HASH_B) == new_space  # kept for rolling forward
        assert len(_rows(db_session, uid, HASH_A)) == _chunks(db_session, uid)
        assert integrity.audit(db_session, uid)["ok"] is True
        assert "tls.md" in _semantic(db_session, uid, "handshake negotiates keys")
        # And forward again.
        assert migration.rollback(db_session, uid)["active"] == HASH_B

    def test_rollback_without_a_previous_space_is_refused(self, db_session, vault):
        uid, _, _ = vault
        with pytest.raises(MigrationError, match="no previous"):
            migration.rollback(db_session, uid)


# --------------------------------------------------------------------------- #
# 14, 15. Cleanup
# --------------------------------------------------------------------------- #


class TestPurge:
    def _counts(self, db, uid):
        return {
            "documents": db.query(KbDocument).filter(KbDocument.user_id == uid).count(),
            "chunks": _chunks(db, uid),
            "tags": db.query(KbDocumentTag).filter(KbDocumentTag.user_id == uid).count(),
            "edges": db.query(KbEdge).filter(KbEdge.user_id == uid).count(),
        }

    def test_the_active_space_and_a_running_migration_cannot_be_purged(self, db_session, vault):
        uid, _, _ = vault
        row = migration.start(db_session, uid, "hash", dim=256)
        active = embedding_space.active_row(db_session, uid)

        with pytest.raises(MigrationError, match="active embedding space cannot be purged"):
            migration.purge(db_session, uid, active.id, confirm=HASH_A)
        with pytest.raises(MigrationError, match="migration in progress"):
            migration.purge(db_session, uid, row.id, confirm=HASH_B)
        assert len(_rows(db_session, uid, HASH_A)) == len(_rows(db_session, uid, HASH_B)) > 0

    def test_purge_needs_the_exact_key_and_deletes_only_that_spaces_vectors(
        self, db_session, vault
    ):
        uid, _, _ = vault
        migration.activate(db_session, uid, _ready(db_session, uid).id)
        retired = db_session.query(KbEmbeddingSpace).filter_by(space_key=HASH_A).one()
        before = self._counts(db_session, uid)
        kept = _snapshot(db_session, uid, HASH_B)
        total = len(_rows(db_session, uid, HASH_A))

        plan = migration.purge(db_session, uid, retired.id)
        assert plan == {
            "dry_run": True, "space": HASH_A, "status": "retired", "vectors": total,
            "other_records": 0,
            "untouched": "documents, chunks, tags, graph edges and every other space",
            "ends_rollback": True,
        }
        assert len(_rows(db_session, uid, HASH_A)) == total  # a dry run deletes nothing
        for wrong in ("yes", HASH_B, HASH_A.upper(), ""):
            with pytest.raises(MigrationError, match="confirm with its key"):
                migration.purge(db_session, uid, retired.id, confirm=wrong)
        assert len(_rows(db_session, uid, HASH_A)) == total

        result = migration.purge(db_session, uid, retired.id, confirm=HASH_A)

        assert result["deleted"] == total and _rows(db_session, uid, HASH_A) == []
        assert _snapshot(db_session, uid, HASH_B) == kept
        assert self._counts(db_session, uid) == before
        assert _status(db_session, uid) == {HASH_A: "purged", HASH_B: "active"}
        assert _semantic(db_session, uid, "stateful firewall packets")[0] == "fw.md"
        # Rollback is no longer possible, and says so.
        assert migration.overview(db_session, uid)["rollback_to"] is None
        with pytest.raises(MigrationError, match="no previous"):
            migration.rollback(db_session, uid)

    def test_an_interrupted_purge_is_finished_by_running_it_again(
        self, db_session, vault, monkeypatch
    ):
        uid, _, _ = vault
        migration.activate(db_session, uid, _ready(db_session, uid).id)
        retired = db_session.query(KbEmbeddingSpace).filter_by(space_key=HASH_A).one()
        monkeypatch.setattr(migration, "PURGE_BATCH", 1)
        real_commit = db_session.commit
        commits = {"n": 0}

        def die_on_second_commit():
            commits["n"] += 1
            if commits["n"] == 2:
                raise KeyboardInterrupt("process killed")
            return real_commit()

        monkeypatch.setattr(db_session, "commit", die_on_second_commit)
        with pytest.raises(KeyboardInterrupt):
            migration.purge(db_session, uid, retired.id, confirm=HASH_A)
        monkeypatch.setattr(db_session, "commit", real_commit)
        db_session.rollback()
        left = len(_rows(db_session, uid, HASH_A))
        assert 0 < left and _status(db_session, uid)[HASH_A] == "retired"

        result = migration.purge(db_session, uid, retired.id, confirm=HASH_A)

        assert result["deleted"] == left and _rows(db_session, uid, HASH_A) == []
        assert _status(db_session, uid)[HASH_A] == "purged"

    def test_a_failed_candidate_can_be_purged_and_started_again(self, db_session, vault):
        uid, _, _ = vault
        row = migration.cancel(db_session, uid, migration.start(db_session, uid, "hash", dim=256).id)

        migration.purge(db_session, uid, row.id, confirm=HASH_B)
        assert _rows(db_session, uid, HASH_B) == [] and _status(db_session, uid)[HASH_B] == "purged"

        again = migration.start(db_session, uid, "hash", dim=256)
        assert again.id == row.id and len(_rows(db_session, uid, HASH_B)) == _chunks(db_session, uid)

    def test_repair_registers_leftover_spaces_instead_of_overwriting_them(self, db_session, vault):
        """Vectors of a space no registry row accounts for (here: written by a
        fallback embedder) are made visible for explicit cleanup. Repair does
        not delete or re-label them."""
        uid, src, _ = vault
        bio = _doc(db_session, src, "bio.md")
        chunk = db_session.query(KbChunk).filter(KbChunk.document_id == bio.id).first()
        stray = Space("hash", "token-hash", 128)
        vec = embedding_space.embed(stray, [chunk.content])[0]
        row = KbEmbedding(
            user_id=uid, chunk_id=chunk.id, vector=json.dumps(vec),
            content_hash=embeddings.embedding_hash(chunk.content),
        )
        embedding_space.stamp(row, stray, vec)
        db_session.add(row)
        db_session.commit()
        assert integrity.audit(db_session, uid)["checks"]["foreign_space_vectors"]["count"] == 1

        result = integrity.repair(db_session, uid, dry_run=False)

        assert result["actions"]["unregistered_spaces_retired"] == 1 and result["after"]["ok"] is True
        assert _status(db_session, uid) == {HASH_A: "active", stray.id: "retired"}
        assert len(_rows(db_session, uid, stray.id)) == 1  # still there
        registered = db_session.query(KbEmbeddingSpace).filter_by(space_key=stray.id).one()
        assert migration.purge(db_session, uid, registered.id, confirm=stray.id)["deleted"] == 1


# --------------------------------------------------------------------------- #
# 12. Searches while the active space is switched
# --------------------------------------------------------------------------- #


class TestConcurrentSearch:
    def test_every_search_uses_one_space_while_activation_and_rollback_run(
        self, tmp_path, monkeypatch
    ):
        """A file database with one connection per thread, so searches really
        do run while the active space is being switched."""
        engine = create_engine(
            f"sqlite:///{tmp_path / 'concurrent.db'}",
            connect_args={"check_same_thread": False, "timeout": 30},
        )
        Base.metadata.create_all(bind=engine)
        factory = sessionmaker(autocommit=False, autoflush=False, bind=engine)
        vault_dir = tmp_path / "vault"
        vault_dir.mkdir()
        db = factory()
        try:
            uid, _ = _vault(db, vault_dir)
            row = _ready(db, uid)

            seen: list[tuple[str, int, int]] = []
            seen_lock = threading.Lock()
            problems: list[str] = []
            real = vector_index.search

            def spy(sdb, user_id, qvec, limit=20, exclude_chunk_ids=None, space=None):
                hits = real(sdb, user_id, qvec, limit=limit, exclude_chunk_ids=exclude_chunk_ids, space=space)
                index = vector_index.describe(sdb, user_id, space)
                with seen_lock:
                    seen.append((space.id, len(qvec), index["dim"]))
                return hits

            monkeypatch.setattr(vector_index, "search", spy)
            stop = threading.Event()
            # A few searches must complete before the first switch: a fresh
            # thread pool may not have run any search by the time the switch
            # loop starts (its threads are still importing/warming). Waiting
            # for observations — not for a fixed duration — keeps both spaces
            # exercised on a fast or loaded machine alike.
            warmed_up = threading.Event()

            def searcher():
                session = factory()
                try:
                    while not stop.is_set():
                        items = KbSearcher(session, uid).search(
                            "stateful firewall packets", mode="semantic"
                        )["items"]
                        if not items or items[0]["source_path"] != "fw.md":
                            problems.append(f"unexpected result: {[i['source_path'] for i in items]}")
                        session.rollback()  # end the read transaction; see the next switch
                        with seen_lock:
                            if len(seen) >= 4:
                                warmed_up.set()
                except Exception as exc:  # noqa: BLE001
                    problems.append(repr(exc))
                finally:
                    session.close()

            threads = [threading.Thread(target=searcher) for _ in range(4)]
            for t in threads:
                t.start()
            try:
                # Do not switch until searches are actually flowing, and do
                # not finish while they are still starved: the switcher must
                # keep toggling until the postcondition (>=20 searches) has
                # been observed, so the run cannot end with an empty bucket.
                assert warmed_up.wait(timeout=30), "search threads never completed a search"
                migration.activate(db, uid, row.id)
                toggles = 0
                while True:
                    migration.rollback(db, uid)
                    toggles += 1
                    with seen_lock:
                        enough = len(seen) > 20
                    if enough or toggles >= 20:
                        break
            finally:
                stop.set()
                for t in threads:
                    t.join(timeout=30)

            assert problems == []
            # Both spaces were searched, and never with the other one's vector.
            assert {s for s, _, _ in seen} == {HASH_A, HASH_B}
            expected = {HASH_A: settings.EMBEDDINGS_DIM, HASH_B: 256}
            assert all(qlen == expected[key] == idx for key, qlen, idx in seen), set(seen)
            assert len(seen) > 20
        finally:
            db.close()
            engine.dispose()


# --------------------------------------------------------------------------- #
# Two real sentence models of the same dimension
# --------------------------------------------------------------------------- #


@pytest.fixture(scope="module")
def real_models():
    try:
        a = embedding_space.probe("fastembed", BGE)
        b = embedding_space.probe("fastembed", MINILM)
    except EmbeddingUnavailable as exc:
        pytest.skip(f"real embedding models unavailable: {exc}")
    return a, b


class TestRealModels:
    """BAAI/bge-small-en-v1.5 → all-MiniLM-L6-v2. Both are 384-dimensional, so
    nothing but the recorded space separates their vectors."""

    @pytest.fixture
    def bge_vault(self, db_session, tmp_path, real_models):
        a, _ = real_models
        uid = _user(db_session).id
        db_session.add(
            KbEmbeddingSpace(
                user_id=uid, space_key=a.id, provider=a.provider, model=a.model, dim=a.dim,
                status="active",
            )
        )
        db_session.commit()
        uid, src = _vault(db_session, tmp_path)
        return uid, src, tmp_path

    def test_the_two_models_are_different_spaces_of_the_same_dimension(self, real_models):
        a, b = real_models

        assert a.dim == b.dim == 384 and a.id != b.id
        va = embedding_space.embed(a, ["a stateful firewall tracks connections"])[0]
        vb = embedding_space.embed(b, ["a stateful firewall tracks connections"])[0]
        cosine = sum(x * y for x, y in zip(va, vb)) / (
            sum(x * x for x in va) ** 0.5 * sum(y * y for y in vb) ** 0.5
        )
        assert abs(cosine) < 0.5  # the same sentence, unrelated coordinates

    def test_migrate_validate_activate_and_roll_back_between_real_models(
        self, db_session, bge_vault, real_models
    ):
        a, b = real_models
        uid, src, root = bge_vault
        total = _chunks(db_session, uid)
        original = _snapshot(db_session, uid, a.id)
        assert len(original) == total
        assert _semantic(db_session, uid, "which note is about packet filtering?")[0] == "fw.md"

        row = migration.start(db_session, uid, "fastembed", MINILM)

        # Side by side: same chunks, same dimension, different vectors.
        assert _status(db_session, uid) == {a.id: "active", b.id: "building"}
        assert _snapshot(db_session, uid, a.id) == original
        new = _snapshot(db_session, uid, b.id)
        assert set(new) == set(original)
        assert all(new[c][1] != original[c][1] for c in new)
        assert {r.dim for r in _rows(db_session, uid, b.id)} == {384}
        # Search is still the first model's.
        assert embedding_space.active(db_session, uid) == a

        report = migration.validate(db_session, uid, row.id)
        assert report["ok"] is True, report
        assert report["checks"]["retrieval"]["recall_at_5"] == 1.0
        assert report["checks"]["isolated_index"]["index_vectors"] == total

        migration.activate(db_session, uid, row.id)

        assert embedding_space.active(db_session, uid) == b
        assert _snapshot(db_session, uid, a.id) == original
        assert _semantic(db_session, uid, "which note is about packet filtering?")[0] == "fw.md"
        assert _semantic(db_session, uid, "how do plants make sugar from light?")[0] == "bio.md"
        assert integrity.audit(db_session, uid)["ok"] is True

        # A note written under the second model, then back to the first.
        (root / "tls.md").write_text("# TLS\n\nA handshake negotiates keys before data is sent.\n")
        scan_and_ingest(db_session, src.id)
        result = migration.rollback(db_session, uid)

        assert result["active"] == a.id and result["caught_up_passages"] >= 1
        assert embedding_space.active(db_session, uid) == a
        assert {c: v for c, v in _snapshot(db_session, uid, a.id).items() if c in original} == original
        assert "tls.md" in _semantic(db_session, uid, "handshake that negotiates encryption keys")
        assert integrity.audit(db_session, uid)["ok"] is True

    def test_a_query_is_never_scored_against_the_other_models_vectors(
        self, db_session, bge_vault, real_models, monkeypatch
    ):
        a, b = real_models
        uid, _, _ = bge_vault
        migration.start(db_session, uid, "fastembed", MINILM)
        calls: list[tuple[str, int]] = []
        real_build = vector_index._build

        def spy(db, user_id, space, signature, generation):
            index = real_build(db, user_id, space, signature, generation)
            calls.append((space.id, int(index.chunk_ids.shape[0])))
            return index

        monkeypatch.setattr(vector_index, "_build", spy)
        vector_index.invalidate()

        _semantic(db_session, uid, "packet filtering")

        # One index, the active model's, holding exactly one vector per chunk
        # although twice as many 384-dimensional vectors are stored.
        assert calls == [(a.id, _chunks(db_session, uid))]
        assert db_session.query(KbEmbedding).filter(KbEmbedding.user_id == uid).count() == 2 * _chunks(db_session, uid)


# --------------------------------------------------------------------------- #
# API
# --------------------------------------------------------------------------- #


class TestApi:
    def test_the_whole_lifecycle_over_http(self, client, tmp_path):
        for rel, text in NOTES.items():
            (tmp_path / rel).write_text(text)
        created = client.post(
            "/api/kb/sources",
            json={"name": "Vault", "source_type": "vault_folder", "root_path": str(tmp_path)},
        )
        client.post(f"/api/kb/sources/{created.json()['id']}/scan")
        base = "/api/kb/embedding-spaces"

        listing = client.get(base).json()
        assert listing["active"] == HASH_A and [s["status"] for s in listing["spaces"]] == ["active"]

        started = client.post(f"{base}/migrate", json={"provider": "hash", "dim": 256})
        assert started.status_code == 202, started.text
        sid = started.json()["id"]
        assert started.json()["status"] == "building" and started.json()["missing_chunks"] == 0
        assert client.get(f"{base}/{sid}").json()["job"]["status"] == "done"

        refused = client.post(f"{base}/{sid}/activate")
        assert refused.status_code == 409 and "passed validation" in refused.json()["detail"]

        assert client.post(f"{base}/{sid}/validate").json()["ok"] is True
        activated = client.post(f"{base}/{sid}/activate")
        assert activated.status_code == 200 and activated.json()["status"] == "active"
        listing = client.get(base).json()
        assert listing["active"] == HASH_B and listing["rollback_to"] == HASH_A
        assert client.get("/api/kb/integrity").json()["embedding_space"]["active"] == HASH_B
        hits = client.post("/api/kb/search", json={"query": "stateful firewall packets", "mode": "semantic"})
        assert hits.json()["items"][0]["source_path"] == "fw.md"

        rolled = client.post(f"{base}/rollback")
        assert rolled.status_code == 200 and rolled.json()["active"] == HASH_A

        dry = client.post(f"{base}/{sid}/purge").json()
        assert dry["dry_run"] is True and dry["vectors"] > 0
        wrong = client.post(f"{base}/{sid}/purge", json={"confirm": "yes"})
        assert wrong.status_code == 409
        done = client.post(f"{base}/{sid}/purge", json={"confirm": HASH_B}).json()
        assert done["deleted"] == dry["vectors"]

        assert client.get(f"{base}/9999").status_code == 404
        bad = client.post(f"{base}/migrate", json={"provider": "nope"})
        assert bad.status_code == 409 and "unknown provider" in bad.json()["detail"]
