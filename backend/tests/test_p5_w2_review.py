"""Wave 2 review blockers B1 to B3 (INDEPENDENT_VERIFICATION_W2.md).

B1: two chunk pairs for the same two documents in one auto_duplicates run must
not collide with the unique edge index. B2: MENTIONS rows are written whatever
their weight; readers hide the low ones. B3: LLM canonical names are capped and
stripped of control characters.
"""
from __future__ import annotations

import json
import pytest
import re

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models import KbChunk, KbConcept, KbDocument, KbEdge, KbEmbedding, User
from app.services.kb import concepts, graph
from app.services.kb.auto_duplicates import run

V_DUPLICATE = [1.0, 0.0]
GRAPH_TEXT = (
    "Gradient descent updates weights. Machine learning uses gradient descent to fit models. "
    "Random forest is a different model family. Gradient descent again."
)


def _signup(client: TestClient, db: Session) -> int:
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Review", "username": "review-user", "email": "review@test.com",
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return db.query(User).filter(User.email == "review@test.com").one().id


def _doc_with_chunks(db: Session, uid: int, vectors: list[list[float]], title: str) -> KbDocument:
    """A document with one chunk and one embedding per vector."""
    doc = KbDocument(user_id=uid, title=title, doc_type="md", path_rel=f"{title}.md",
                     extracted_text=f"content {title}", content_hash=f"hash-{title}", char_count=10)
    db.add(doc)
    db.commit()
    db.refresh(doc)
    for seq, vec in enumerate(vectors):
        chunk = KbChunk(user_id=uid, document_id=doc.id, seq=seq,
                        content=f"content {title} {seq}", token_estimate=5)
        db.add(chunk)
        db.commit()
        db.refresh(chunk)
        db.add(KbEmbedding(user_id=uid, chunk_id=chunk.id, vector=json.dumps(vec),
                           model="test", dim=len(vec)))
        db.commit()
    return doc


class TestB1DuplicateRunSamePair:
    def test_two_chunk_pairs_for_one_document_pair_do_not_collide(self, db_session: Session, client: TestClient, monkeypatch):
        """Fails today: the second chunk pair names the same two documents. autoflush is
        off, so the duplicate check cannot see the first pending edge, and the commit
        raises IntegrityError on uq_kb_edges_dedupe.

        candidate_pairs() yields one pair per document pair today, so the case is forced
        by patching it: the loop itself must tolerate it."""
        uid = _signup(client, db_session)
        a = _doc_with_chunks(db_session, uid, [V_DUPLICATE, V_DUPLICATE], "A")
        b = _doc_with_chunks(db_session, uid, [V_DUPLICATE, V_DUPLICATE], "B")
        emb = {
            (e.chunk.document_id, e.chunk.seq): e
            for e in db_session.query(KbEmbedding).join(KbChunk, KbEmbedding.chunk_id == KbChunk.id).all()
        }
        pairs = [(emb[(a.id, s)], emb[(b.id, s)], 0.99) for s in (0, 1)]
        monkeypatch.setattr("app.services.kb.auto_duplicates.candidate_pairs",
                            lambda db, user_id, method=None: pairs)

        summary = run(db_session, uid)

        assert summary["duplicates"] == 1
        pair_edges = (
            db_session.query(KbEdge)
            .filter(KbEdge.user_id == uid, KbEdge.relation == "DUPLICATE_OF",
                    KbEdge.source_document_id != KbEdge.target_document_id)
            .all()
        )
        assert len(pair_edges) == 1


class TestB2MentionsFloorAtReadTime:
    def _fixture(self, db_session: Session, monkeypatch):
        monkeypatch.setattr(concepts, "ai_available", lambda: False)
        monkeypatch.setattr(concepts, "tfidf_concepts",
                            lambda db, doc, top_n=8: ["gradient descent", "machine learning", "random forest"])
        user = User(name="W2 b2", username="w2-b2", email="w2-b2@test.com", role="student")
        db_session.add(user)
        db_session.flush()
        doc = KbDocument(user_id=user.id, path_rel="b2.md", title="B2", doc_type="md",
                         status="active", extracted_text=GRAPH_TEXT)
        db_session.add(doc)
        db_session.commit()
        return user.id, doc

    def test_every_mention_row_is_written_whatever_its_weight(self, db_session: Session, monkeypatch):
        """Every candidate is stored whatever its weight. Ingestion weights are
        count / words (22 words here): gradient descent 3/22, the other two clamped to 0.05."""
        uid, doc = self._fixture(db_session, monkeypatch)

        concepts.extract_for_document(db_session, doc)
        ingested = sorted(round(e.weight, 4) for e in db_session.query(KbEdge).filter(
            KbEdge.source_document_id == doc.id, KbEdge.relation == "MENTIONS"))

        assert ingested == [0.05, 0.05, 0.1364], f"expected one row per concept, got {ingested}"

    def test_readers_still_hide_weights_below_the_floor(self, db_session: Session, monkeypatch):
        """Positive control: every weight here is below 0.3, so concepts_of shows none,
        although all three rows are stored."""
        uid, doc = self._fixture(db_session, monkeypatch)
        concepts.extract_for_document(db_session, doc)

        assert db_session.query(KbEdge).filter(KbEdge.source_document_id == doc.id,
                                               KbEdge.relation == "MENTIONS").count() == 3
        assert {c["name"] for c in graph.concepts_of(db_session, uid, doc.id)} == set()


class TestB3CanonicalNameCapped:
    def test_hostile_canonical_name_is_capped_and_stripped(self, db_session: Session, monkeypatch):
        """Fails today: canonicalize() keeps length and control bytes; the name is a
        dedupe key and reaches prompts."""
        monkeypatch.setattr(concepts, "ai_available", lambda: True)
        monkeypatch.setattr(concepts, "budget_allows", lambda db, uid: True)
        hostile = "Gradient" + "x" * 5000 + "\x07\x1b tail"
        monkeypatch.setattr(concepts, "generate_json",
                            lambda *a, **k: [{"concept": hostile, "definition": "d", "aliases": []}])
        user = User(name="W2 b3", username="w2-b3", email="w2-b3@test.com", role="student")
        db_session.add(user)
        db_session.flush()
        doc = KbDocument(user_id=user.id, path_rel="b3.md", title="B3", doc_type="md",
                         status="active", extracted_text="Gradient descent.")
        db_session.add(doc)
        db_session.commit()

        result = concepts.extract_concepts(db_session, doc)

        assert result, "positive control: the LLM concept must be returned"
        name = result[0].canonical_name
        assert len(name) <= 300
        assert not re.search(r"[\x00-\x08\x0b-\x1f\x7f]", name)


class TestMentionsPerDocument:
    """MENTIONS selection and weight follow ingestion: only the concepts a document
    was extracted with, weighted count / total words (the pre-W2 ingestion formula)."""

    def _two_docs(self, db_session: Session, monkeypatch):
        monkeypatch.setattr(concepts, "ai_available", lambda: False)
        per_title = {"A": ["alpha"], "B": ["beta"]}
        monkeypatch.setattr(concepts, "tfidf_concepts",
                            lambda db, doc, top_n=8: per_title[doc.title])
        user = User(name="W2 per-doc", username="w2-perdoc", email="w2-perdoc@test.com", role="student")
        db_session.add(user)
        db_session.flush()
        a = KbDocument(user_id=user.id, path_rel="a.md", title="A", doc_type="md",
                       status="active", extracted_text="Alpha is here. Alpha again.")
        b = KbDocument(user_id=user.id, path_rel="b.md", title="B", doc_type="md",
                       status="active", extracted_text="Alpha appears once. Beta appears here twice, beta.")
        db_session.add_all([a, b])
        db_session.commit()
        return user.id, a, b

    def test_document_links_only_its_own_extracted_concepts(self, db_session: Session, monkeypatch):
        """Fails with a vault-wide writer: B mentions 'alpha', which only A extracted."""
        uid, a, b = self._two_docs(db_session, monkeypatch)
        concepts.extract_for_document(db_session, a)
        concepts.extract_for_document(db_session, b)

        names = {
            db_session.get(KbConcept, e.target_concept_id).canonical_name
            for e in db_session.query(KbEdge).filter(KbEdge.source_document_id == b.id,
                                                     KbEdge.relation == "MENTIONS")
        }
        assert names == {"beta"}

    def test_weight_is_count_over_document_words(self, db_session: Session, monkeypatch):
        uid, a, b = self._two_docs(db_session, monkeypatch)
        concepts.extract_for_document(db_session, b)

        words = len(re.findall(r"\b\w+\b", b.extracted_text))  # 11
        beta = db_session.query(KbEdge).filter(KbEdge.source_document_id == b.id,
                                               KbEdge.relation == "MENTIONS").one()
        assert beta.weight == pytest.approx(2 / words)


class TestLegacyNullExtractionReindexesAsBase:
    """A note with no stored extraction (mention_concept_ids NULL, e.g. ingested before
    W2) must reindex exactly as base did: every vault concept whose name or alias occurs
    in the text, weight = share of matches, the 0.3 floor applied at write time."""

    def test_null_extraction_reindex_matches_base_edges(self, db_session: Session):
        user = User(name="W2 legacy", username="w2-legacy", email="w2-legacy@test.com", role="student")
        db_session.add(user)
        db_session.flush()
        gd = KbConcept(user_id=user.id, canonical_name="gradient descent")
        ml = KbConcept(user_id=user.id, canonical_name="machine learning")
        rf = KbConcept(user_id=user.id, canonical_name="random forest")
        db_session.add_all([gd, ml, rf])
        db_session.flush()
        doc = KbDocument(
            user_id=user.id, path_rel="legacy.md", title="Legacy", doc_type="md", status="active",
            extracted_text=(
                "Gradient descent updates weights. Machine learning uses gradient descent to fit models. "
                "Random forest is a different model family. Gradient descent again."
            ),
        )
        db_session.add(doc)
        db_session.commit()
        assert doc.mention_concept_ids is None

        graph.link_mentions_edges(db_session, user.id, doc)

        rows = {
            (e.target_concept_id, round(e.weight, 4), e.provenance)
            for e in db_session.query(KbEdge).filter(KbEdge.source_document_id == doc.id,
                                                     KbEdge.relation == "MENTIONS")
        }
        # Base 41ac00e on this fixture: one row, gradient descent 3/5 = 0.6, rule.
        # machine learning and random forest are 0.2 and fall under the 0.3 floor.
        assert rows == {(gd.id, 0.6, "rule")}
