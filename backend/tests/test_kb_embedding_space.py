"""Embedding spaces: recording, and which vectors belong to the active space.

Every stored vector records the model that produced it, and one space per user
is active. Retrieval and ingestion use the active space only. Changing between
models is a migration (tests/test_kb_embedding_migration.py); this file covers
the identity rules, including vectors written before spaces were recorded.

The test environment uses the deterministic hash embedder, so the active space
here is ``hash:token-hash:<EMBEDDINGS_DIM>`` with marker ``local``.
"""

from __future__ import annotations

import pytest
from sqlalchemy.orm import Session

from app.config import settings
from app.models import KbChunk, KbDocument, KbEmbedding, KbEmbeddingSpace, KbSource, User
from app.services import embeddings
from app.services.kb import embedding_space, integrity, vector_index
from app.services.kb.embedding_space import Space
from app.services.kb.scanner import scan_and_ingest
from app.services.kb.search import KbSearcher

HASH = Space("hash", "token-hash", settings.EMBEDDINGS_DIM)


def _user(db: Session, username: str = "space-user") -> User:
    user = db.query(User).filter(User.username == username).first()
    if user is None:
        user = User(name=username, username=username, email=f"{username}@test.com", role="student")
        db.add(user)
        db.commit()
        db.refresh(user)
    return user


def _doc(db: Session, source_id: int, path_rel: str) -> KbDocument:
    db.expire_all()
    return (
        db.query(KbDocument)
        .filter(KbDocument.source_id == source_id, KbDocument.path_rel == path_rel)
        .one()
    )


def _vectors(db: Session, uid: int, doc_id: int | None = None) -> list[KbEmbedding]:
    db.expire_all()
    query = db.query(KbEmbedding).filter(KbEmbedding.user_id == uid)
    if doc_id is not None:
        query = query.join(KbChunk, KbChunk.id == KbEmbedding.chunk_id).filter(
            KbChunk.document_id == doc_id
        )
    return query.all()


def _as_written_before_spaces(db: Session, rows: list[KbEmbedding], **values) -> None:
    """Strip the recorded space, as on rows written before the column existed,
    optionally with another marker or dimension."""
    for row in rows:
        row.space = None
        for key, value in values.items():
            setattr(row, key, value)
    db.commit()
    vector_index.invalidate()


PHOTOSYNTHESIS = "# Photosynthesis\n\nChlorophyll absorbs sunlight to make glucose in plants.\n"
FIREWALLS = "# Firewalls\n\nA stateful firewall tracks connections and filters packets.\n"


@pytest.fixture
def vault(db_session, tmp_path):
    uid = _user(db_session).id
    (tmp_path / "bio.md").write_text(PHOTOSYNTHESIS)
    (tmp_path / "fw.md").write_text(FIREWALLS)
    src = KbSource(
        user_id=uid, name="notes", source_type="vault_folder", root_path=str(tmp_path), enabled=True
    )
    db_session.add(src)
    db_session.commit()
    scan_and_ingest(db_session, src.id)
    return uid, src


def _semantic(db: Session, uid: int, query: str) -> list[str]:
    return [i["source_path"] for i in KbSearcher(db, uid).search(query, mode="semantic")["items"]]


class TestRecording:
    def test_a_space_names_provider_model_and_dimension(self):
        assert embedding_space.configured() == HASH
        assert HASH.id == f"hash:token-hash:{settings.EMBEDDINGS_DIM}" and HASH.marker == "local"
        assert embedding_space.parse("fastembed:BAAI/bge-small-en-v1.5:384") == Space(
            "fastembed", "BAAI/bge-small-en-v1.5", 384
        )
        assert Space("fastembed", "a/b", 384).marker == "fastembed"

    def test_two_models_of_the_same_dimension_are_different_spaces(self, monkeypatch):
        monkeypatch.setattr(embeddings, "local_backend_marker", lambda: embeddings.FASTEMBED_MODEL)
        monkeypatch.setattr(settings, "EMBEDDINGS_LOCAL_MODEL", "BAAI/bge-small-en-v1.5")
        first = embedding_space.configured()
        monkeypatch.setattr(settings, "EMBEDDINGS_LOCAL_MODEL", "sentence-transformers/all-MiniLM-L6-v2")
        second = embedding_space.configured()

        assert first.dim == second.dim == 384 and first != second and first.id != second.id

    def test_every_new_vector_records_its_space_and_real_length(self, db_session, vault):
        uid, _ = vault
        rows = _vectors(db_session, uid)

        assert rows
        for row in rows:
            assert (row.space, row.model, row.dim) == (HASH.id, "local", settings.EMBEDDINGS_DIM)

    def test_embedding_never_answers_in_another_space(self, monkeypatch):
        """If the fallback embedder answers in place of the space's model, that
        is an error, not a vector stored under the wrong name."""
        fast = Space("fastembed", settings.EMBEDDINGS_LOCAL_MODEL, 384)
        monkeypatch.setattr(embedding_space, "configured", lambda: fast)
        monkeypatch.setattr(
            embeddings, "backend_embed", lambda texts, **_k: ([[0.0] * 384 for _ in texts], "local")
        )

        with pytest.raises(embedding_space.EmbeddingUnavailable, match="fallback answered"):
            embedding_space.embed(fast, ["text"])
        with pytest.raises(embedding_space.EmbeddingUnavailable, match="not supported"):
            embedding_space.embed(Space("api", "text-embedding-3-small", 1536), ["text"])

    def test_a_vector_of_the_wrong_length_is_refused(self, monkeypatch):
        monkeypatch.setattr(
            embeddings, "backend_embed", lambda texts, **_k: ([[0.0] * 10 for _ in texts], "local")
        )

        with pytest.raises(embedding_space.EmbeddingUnavailable, match="length 10"):
            embedding_space.embed(HASH, ["text"])


class TestTheActiveSpace:
    def test_changing_the_model_in_settings_does_not_change_what_retrieval_uses(
        self, db_session, vault, monkeypatch
    ):
        uid, _ = vault
        before = {r.id: r.vector for r in _vectors(db_session, uid)}

        other = Space("fastembed", "another/model", 384)
        monkeypatch.setattr(embedding_space, "configured", lambda: other)

        assert embedding_space.active(db_session, uid) == HASH
        assert _semantic(db_session, uid, "stateful firewall packets")[0] == "fw.md"
        info = integrity.audit(db_session, uid)["embedding_space"]
        assert info["active"] == HASH.id and info["configured"] == other.id
        assert info["configured_differs"] is True
        assert {r.id: r.vector for r in _vectors(db_session, uid)} == before

    def test_an_index_without_a_registry_row_is_read_as_the_space_of_its_vectors(
        self, db_session, vault, monkeypatch
    ):
        """An index built before the registry existed, whose model setting has
        since been edited, is still its vectors' space."""
        uid, _ = vault
        db_session.query(KbEmbeddingSpace).delete()
        db_session.commit()
        monkeypatch.setattr(
            embedding_space, "configured", lambda: Space("fastembed", "another/model", 384)
        )

        assert embedding_space.active(db_session, uid) == HASH
        assert embedding_space.ensure_active(db_session, uid).space_key == HASH.id

    def test_a_brand_new_index_starts_in_the_configured_space(self, db_session):
        uid = _user(db_session).id

        assert embedding_space.active(db_session, uid) == embedding_space.configured()


class TestClassification:
    @pytest.mark.parametrize(
        "row_space, model, dim, expected",
        [
            ("hash:token-hash:384", "local", 384, "labelled"),
            ("fastembed:BAAI/bge-small-en-v1.5:384", "fastembed", 384, "foreign"),
            ("hash:token-hash:768", "local", 768, "foreign"),  # same model, other dimension
            (None, "local", 384, "legacy"),
            (None, "local", None, "legacy"),
            (None, "fastembed", 384, "foreign"),  # the other local embedder
            (None, "local", 768, "foreign"),
            (None, "text-embedding-3-small", 1536, "unknown"),
            (None, None, None, "unknown"),
        ],
    )
    def test_rules(self, row_space, model, dim, expected):
        space = Space("hash", "token-hash", 384)
        assert embedding_space._classify(row_space, model, dim, space) == expected

    def test_the_sql_conditions_agree_with_the_rules(self, db_session, vault):
        """``compatible`` and ``foreign`` are written out separately in SQL
        (NULL makes negation unsafe); they must split every row the same way
        as ``_classify``."""
        uid, _ = vault
        first = _vectors(db_session, uid)[0]
        cases = [
            (HASH.id, "local", HASH.dim),
            ("fastembed:some/model:384", "fastembed", 384),
            (None, "local", HASH.dim),
            (None, "local", None),
            (None, "fastembed", HASH.dim),
            (None, "local", HASH.dim + 1),
            (None, "anything-else", 1536),
            (None, None, None),
        ]
        for row_space, model, dim in cases:
            first.space, first.model, first.dim = row_space, model, dim
            db_session.commit()
            expected_foreign = embedding_space._classify(row_space, model, dim, HASH) == "foreign"
            base = db_session.query(KbEmbedding).filter(KbEmbedding.id == first.id)

            assert base.filter(embedding_space.foreign(HASH)).count() == int(expected_foreign)
            assert base.filter(embedding_space.compatible(HASH)).count() == int(not expected_foreign)
            assert embedding_space.is_compatible(first, HASH) is (not expected_foreign)


class TestVectorsWrittenBeforeSpacesWereRecorded:
    def test_those_of_the_active_embedder_keep_working(self, db_session, vault):
        uid, _ = vault
        total = len(_vectors(db_session, uid))
        _as_written_before_spaces(db_session, _vectors(db_session, uid))

        report = integrity.audit(db_session, uid)

        assert report["ok"] is True
        assert report["embedding_space"]["legacy_unlabelled"] == total
        assert report["embedding_space"]["labelled"] == 0
        assert _semantic(db_session, uid, "stateful firewall packets")[0] == "fw.md"

    def test_adopting_labels_them_and_only_them(self, db_session, vault):
        uid, src = vault
        bio = _doc(db_session, src.id, "bio.md")
        fw = _doc(db_session, src.id, "fw.md")
        _as_written_before_spaces(db_session, _vectors(db_session, uid, bio.id))
        _as_written_before_spaces(db_session, _vectors(db_session, uid, fw.id), model="fastembed")
        before = {r.id: r.vector for r in _vectors(db_session, uid)}

        labelled = embedding_space.adopt_legacy(db_session, uid)

        assert labelled == len(_vectors(db_session, uid, bio.id))
        assert {r.space for r in _vectors(db_session, uid, bio.id)} == {HASH.id}
        assert {r.space for r in _vectors(db_session, uid, fw.id)} == {None}  # contradicts: left alone
        assert {r.id: r.vector for r in _vectors(db_session, uid)} == before  # no vector touched
        assert embedding_space.adopt_legacy(db_session, uid) == 0

    def test_those_of_the_other_local_embedder_are_left_out_and_repair_does_not_overwrite_them(
        self, db_session, vault
    ):
        uid, src = vault
        bio = _doc(db_session, src.id, "bio.md")
        strangers = _vectors(db_session, uid, bio.id)
        _as_written_before_spaces(db_session, strangers, model="fastembed")
        kept = {r.id: r.vector for r in strangers}

        report = integrity.audit(db_session, uid)
        assert report["embedding_space"]["foreign"] == {
            f"unlabelled:fastembed:{settings.EMBEDDINGS_DIM}": len(strangers)
        }
        assert report["checks"]["unembedded_chunks"]["documents"] == 1
        assert "bio.md" not in _semantic(db_session, uid, "chlorophyll sunlight glucose")

        result = integrity.repair(db_session, uid, dry_run=False)

        assert result["after"]["ok"] is True
        assert "bio.md" in _semantic(db_session, uid, "chlorophyll sunlight glucose")
        # The strangers are still there, byte for byte, now under a name that
        # the embedding-space commands can purge on request.
        db_session.expire_all()
        survivors = {r.id: r for r in db_session.query(KbEmbedding).filter(KbEmbedding.id.in_(kept))}
        assert {i: r.vector for i, r in survivors.items()} == kept
        assert {r.space for r in survivors.values()} == {
            f"unlabelled:fastembed:{settings.EMBEDDINGS_DIM}"
        }
        retired = db_session.query(KbEmbeddingSpace).filter_by(status="retired").one()
        assert retired.space_key == f"unlabelled:fastembed:{settings.EMBEDDINGS_DIM}"

    def test_those_of_unknown_origin_are_accepted_and_counted(self, db_session, vault):
        uid, _ = vault
        total = len(_vectors(db_session, uid))
        _as_written_before_spaces(
            db_session, _vectors(db_session, uid), model="text-embedding-3-small", dim=1536
        )

        report = integrity.audit(db_session, uid)

        assert report["embedding_space"]["unknown_origin"] == total
        assert report["checks"]["foreign_space_vectors"]["count"] == 0
        # Their real length is still checked by the index, row by row.
        assert report["totals"]["index_vectors"] == total


class TestSurfaces:
    def test_the_integrity_endpoint_reports_the_space(self, client, tmp_path):
        (tmp_path / "bio.md").write_text(PHOTOSYNTHESIS)
        created = client.post(
            "/api/kb/sources",
            json={"name": "Vault", "source_type": "vault_folder", "root_path": str(tmp_path)},
        )
        client.post(f"/api/kb/sources/{created.json()['id']}/scan")

        body = client.get("/api/kb/integrity").json()

        assert body["embedding_space"]["active"] == HASH.id
        assert body["embedding_space"]["labelled"] >= 1
        assert body["checks"]["foreign_space_vectors"]["count"] == 0

    def test_cli_changes_the_schema_only_for_commands_that_write(self, monkeypatch):
        from app import database
        from app.cli import kb as kb_cli

        calls: list[str] = []
        monkeypatch.setattr(database, "migrate_schema", lambda: calls.append("migrated"))
        monkeypatch.setattr(kb_cli, "cmd_embedding_space", lambda *a, **k: 0)
        monkeypatch.setattr(kb_cli, "cmd_embedding_space_action", lambda *a, **k: 0)

        for read_only in (["embedding-space"], ["embedding-space", "list"],
                          ["embedding-space", "status", "--space", "1"]):
            kb_cli.main(read_only)
        assert calls == []
        kb_cli.main(["embedding-space", "--adopt"])
        kb_cli.main(["embedding-space", "start", "--provider", "hash"])
        kb_cli.main(["embedding-space", "purge", "--space", "1"])
        assert calls == ["migrated"] * 3
        assert kb_cli.main(["migrate"]) == 0 and len(calls) == 4
