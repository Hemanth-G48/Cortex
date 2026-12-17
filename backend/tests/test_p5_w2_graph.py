"""Phase 5 Wave 2 acceptance tests: knowledge-graph correctness.

Source: IMPLEMENTATION_PLAN.md §5 (W2-1 to W2-6) and decision D5.
Behaviour is checked through the public readers and writers (neighbors,
related_docs, build_graph, graph_expand, link_mentions_edges, extract_for_document,
extract_concepts, create_or_reuse, migrate_schema). No model is called: the
LLM concept path is replaced with canned JSON, and the TF-IDF fallback with a
fixed name list.

Each test docstring says why it fails on the current code.
"""
from __future__ import annotations

import json
import re
import sqlite3

import pytest
from sqlalchemy import create_engine
from sqlalchemy.exc import IntegrityError

from app import database
from app.config import settings
from app.database import Base, migrate_schema
from app.models import KbChunk, KbConcept, KbDocument, KbEdge, User
from app.services.kb import concepts, fusion, graph

WIKILINK = "WIKILINK"


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
def _user(db, tag: str) -> int:
    u = User(name=f"W2 {tag}", username=f"w2-{tag}", email=f"w2-{tag}@test.com", role="student")
    db.add(u)
    db.flush()
    return u.id


def _doc(db, uid: int, title: str, *, status: str = "active", text: str = "") -> KbDocument:
    slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")
    d = KbDocument(
        user_id=uid,
        path_rel=f"{slug}.md",
        title=title,
        doc_type="md",
        status=status,
        extracted_text=text,
    )
    db.add(d)
    db.flush()
    return d


def _chunk(db, uid: int, doc: KbDocument, content: str) -> None:
    db.add(KbChunk(user_id=uid, document_id=doc.id, seq=0, content=content,
                   char_start=0, char_end=len(content)))
    db.flush()


def _edge(db, uid: int, src: KbDocument, tgt: KbDocument, *, relation: str = WIKILINK,
          status: str = "active", weight: float = 1.0) -> KbEdge:
    e = KbEdge(
        user_id=uid,
        source_document_id=src.id,
        target_document_id=tgt.id,
        relation=relation,
        weight=weight,
        provenance="rule",
        status=status,
        target_type="document",
    )
    db.add(e)
    db.flush()
    return e


def _mention_set(db, doc: KbDocument) -> set[tuple[int, float]]:
    rows = (
        db.query(KbEdge)
        .filter(KbEdge.source_document_id == doc.id, KbEdge.relation == "MENTIONS")
        .all()
    )
    return {(e.target_concept_id, round(e.weight, 4)) for e in rows}


# --------------------------------------------------------------------------- #
# W2-1: every reader honours edge status and document status
# --------------------------------------------------------------------------- #
class TestEdgeStatusReaders:
    def test_neighbors_excludes_pending_deleted_and_archived(self, db_session):
        """Fails today: neighbors() returns every edge, whatever its status (graph.py:487)."""
        uid = _user(db_session, "nb")
        hub = _doc(db_session, uid, "Hub")
        ok = _doc(db_session, uid, "Active neighbour")
        pending = _doc(db_session, uid, "Pending suggestion")
        removed = _doc(db_session, uid, "Deleted note", status="deleted")
        archived = _doc(db_session, uid, "Archived note", status="archived")
        _edge(db_session, uid, hub, ok)
        _edge(db_session, uid, hub, pending, status="pending")
        _edge(db_session, uid, hub, removed)
        _edge(db_session, uid, hub, archived)
        db_session.commit()

        got = {n["document_id"] for n in graph.neighbors(db_session, uid, hub.id)}

        assert got == {ok.id}, f"neighbors returned {got - {ok.id}} that should be excluded"

    def test_related_docs_excludes_pending_and_removed_targets(self, db_session):
        """Fails today: related_docs() filters by weight only (graph.py:552-565)."""
        uid = _user(db_session, "rel")
        hub = _doc(db_session, uid, "Hub")
        ok = _doc(db_session, uid, "Active")
        pending = _doc(db_session, uid, "Pending")
        removed = _doc(db_session, uid, "Deleted", status="deleted")
        _edge(db_session, uid, hub, ok)
        _edge(db_session, uid, hub, pending, relation="RELATED", status="pending")
        _edge(db_session, uid, hub, removed, relation="RELATED")
        db_session.commit()

        got = {r["id"] for r in graph.related_docs(db_session, uid, hub.id)}

        assert got == {ok.id}

    def test_build_graph_has_no_edges_to_pending_or_removed_documents(self, db_session):
        """Fails today: build_graph() emits every KbEdge row (graph.py:682)."""
        uid = _user(db_session, "bg")
        hub = _doc(db_session, uid, "Hub")
        ok = _doc(db_session, uid, "Active")
        pending = _doc(db_session, uid, "Pending")
        removed = _doc(db_session, uid, "Deleted", status="deleted")
        _edge(db_session, uid, hub, ok)
        _edge(db_session, uid, hub, pending, status="pending")
        _edge(db_session, uid, hub, removed)
        db_session.commit()

        targets = {e["target"] for e in graph.build_graph(db_session, uid)["edges"]}

        assert f"doc:{pending.id}" not in targets
        assert f"doc:{removed.id}" not in targets
        assert f"doc:{ok.id}" in targets, "positive control: the active edge must still be drawn"

    def test_graph_fusion_excludes_archived_and_deleted_neighbours(self, db_session):
        """Fails today: _neighbor_docs and _first_chunk_map ignore status (fusion.py:168-266)."""
        uid = _user(db_session, "fus")
        hub = _doc(db_session, uid, "Hub", text="hub text")
        ok = _doc(db_session, uid, "Active neighbour", text="active text")
        archived = _doc(db_session, uid, "Archived neighbour", status="archived", text="old text")
        removed = _doc(db_session, uid, "Deleted neighbour", status="deleted", text="gone text")
        for d in (hub, ok, archived, removed):
            _chunk(db_session, uid, d, d.extracted_text)
        _edge(db_session, uid, hub, ok, relation="RELATED")
        _edge(db_session, uid, hub, archived, relation="RELATED")
        _edge(db_session, uid, hub, removed, relation="RELATED")
        db_session.commit()

        hits = [{"chunk_id": 1, "document_id": hub.id, "title": "Hub", "snippet": "",
                 "score": 0.9, "source_path": None, "heading_path": None,
                 "doc_type": "md", "doc_date": None, "char_start": 0, "char_end": 0}]
        expanded_docs = {
            i.get("document_id") for i in fusion.graph_expand(db_session, uid, hits, hops=1, cap=10)
        }

        assert ok.id in expanded_docs, "positive control: the active neighbour must be expanded"
        assert archived.id not in expanded_docs
        assert removed.id not in expanded_docs


# --------------------------------------------------------------------------- #
# W2-2: one MENTIONS writer; W2-6: dropped candidates are counted
# --------------------------------------------------------------------------- #
GRAPH_TEXT = (
    "Gradient descent updates weights. Machine learning uses gradient descent to fit models. "
    "Random forest is a different model family. Gradient descent again."
)


@pytest.fixture
def mention_doc(db_session, monkeypatch):
    """A note whose concepts come from a fixed list, with the AI path switched off."""
    monkeypatch.setattr(concepts, "ai_available", lambda: False)
    monkeypatch.setattr(
        concepts, "tfidf_concepts",
        lambda db, doc, top_n=8: ["gradient descent", "machine learning", "random forest"],
    )
    uid = _user(db_session, "mention")
    doc = _doc(db_session, uid, "Mention note", text=GRAPH_TEXT)
    db_session.commit()
    return uid, doc


class TestMentionsSingleWriter:
    def test_ingest_and_reindex_produce_identical_mention_edges(self, db_session, mention_doc):
        """Fails today: ingestion weights count/total_words with no floor (concepts.py:295);
        reindex weights count/total_mentions with the floor (graph.py:384)."""
        uid, doc = mention_doc

        concepts.extract_for_document(db_session, doc)  # ingestion path
        ingested = _mention_set(db_session, doc)

        db_session.query(KbEdge).filter(
            KbEdge.source_document_id == doc.id, KbEdge.relation == "MENTIONS"
        ).delete()
        db_session.commit()
        graph.link_mentions_edges(db_session, uid, doc)  # reindex path
        reindexed = _mention_set(db_session, doc)

        assert ingested, "positive control: ingestion must write MENTIONS edges"
        assert ingested == reindexed

    def test_below_floor_candidates_are_stored_and_counted_as_hidden(self, db_session, mention_doc, caplog):
        """Renamed from test_dropped_edges_are_counted: nothing is dropped at write time
        (B2). Every MENTIONS candidate is stored. A candidate below KB_EDGE_MIN_WEIGHT is
        hidden from graph readers and counted in the log. On this fixture the base
        ingestion weights (count / 22 words) put all three candidates below 0.3, so the
        count is 3, not 1: machine learning is stored at 0.05 and hidden."""
        uid, doc = mention_doc
        concepts.extract_for_document(db_session, doc)
        ml = db_session.query(KbConcept).filter(
            KbConcept.user_id == uid, KbConcept.canonical_name == "machine learning"
        ).one()
        db_session.query(KbEdge).filter(
            KbEdge.source_document_id == doc.id, KbEdge.relation == "MENTIONS"
        ).delete()
        db_session.commit()

        with caplog.at_level("DEBUG"):
            graph.link_mentions_edges(db_session, uid, doc)

        stored = db_session.query(KbEdge).filter(
            KbEdge.source_document_id == doc.id,
            KbEdge.relation == "MENTIONS",
            KbEdge.target_concept_id == ml.id,
        ).one()
        assert stored.weight < settings.KB_EDGE_MIN_WEIGHT
        assert "machine learning" not in {c["name"] for c in graph.concepts_of(db_session, uid, doc.id)}

        messages = [r.getMessage() for r in caplog.records]
        assert any(
            re.search(r"\b3 candidate\(s\) stored below\b", m) and re.search(r"\bhidden\b", m)
            and re.search(r"machine learning", m)
            for m in messages
        ), f"no log line counts the three hidden candidates; log was {messages}"


# --------------------------------------------------------------------------- #
# W2-3 and W2-4: LLM concept validation and alias resolution
# --------------------------------------------------------------------------- #
class TestConceptValidation:
    def _llm_doc(self, db_session, monkeypatch, payload):
        monkeypatch.setattr(concepts, "ai_available", lambda: True)
        monkeypatch.setattr(concepts, "budget_allows", lambda db, uid: True)
        monkeypatch.setattr(concepts, "generate_json", lambda *a, **k: payload)
        uid = _user(db_session, "llm")
        doc = _doc(db_session, uid, "LLM note", text="Gradient descent is an optimiser.")
        db_session.commit()
        return doc

    def test_llm_definition_is_capped_and_stripped(self, db_session, monkeypatch):
        """Fails today: the definition is stored as returned (concepts.py:171).
        The cap value is not in the plan; the test only requires a finite bound
        of 1000 characters and no control characters."""
        hostile = "Optimiser. " + ("x" * 5000) + "\x00\x07\x1b[2J end"
        doc = self._llm_doc(db_session, monkeypatch, [
            {"concept": "Gradient Descent", "definition": hostile, "aliases": []},
        ])

        result = concepts.extract_concepts(db_session, doc)

        assert result, "positive control: the LLM concept must be returned"
        definition = result[0].definition or ""
        assert len(definition) <= 1000
        assert not re.search(r"[\x00-\x08\x0b-\x1f\x7f]", definition)

    def test_oversized_alias_list_rejected(self, db_session, monkeypatch):
        """Fails today: aliases are stored with no count cap (concepts.py:172-177).
        Either the aliases are capped or the concept is dropped; both pass."""
        flood = [f"alias-{i}" for i in range(500)]
        doc = self._llm_doc(db_session, monkeypatch, [
            {"concept": "Gradient Descent", "definition": "An optimiser.", "aliases": flood},
        ])

        result = concepts.extract_concepts(db_session, doc)

        stored = [json.loads(c.aliases) for c in result if c.aliases]
        assert all(len(a) <= 20 for a in stored), f"stored {max(len(a) for a in stored)} aliases"

    def test_alias_resolves_to_existing_concept(self, db_session):
        """Fails today: create_or_reuse matches canonical_name only (concepts.py:194-215),
        so 'ML' creates a second concept next to 'machine learning'."""
        uid = _user(db_session, "alias")
        first = concepts.create_or_reuse(db_session, uid, "machine learning", aliases=["ML"])
        again = concepts.create_or_reuse(db_session, uid, "ML")

        assert again.id == first.id
        assert db_session.query(KbConcept).filter(KbConcept.user_id == uid).count() == 1


# --------------------------------------------------------------------------- #
# W2-5 and D5: edge uniqueness; existing duplicates are never deleted automatically
# --------------------------------------------------------------------------- #
class TestEdgeUniquenessAndDedupe:
    def test_duplicate_document_edge_is_rejected_by_database(self, db_session):
        """Fails today: models/kb/edge.py has an index but no unique constraint on the
        dedupe key (KG-9). Expected once W2-5 adds the constraint on a fresh schema."""
        uid = _user(db_session, "dupdoc")
        a = _doc(db_session, uid, "A")
        b = _doc(db_session, uid, "B")
        _edge(db_session, uid, a, b, relation=WIKILINK)
        db_session.commit()

        with pytest.raises(IntegrityError):
            _edge(db_session, uid, a, b, relation=WIKILINK)
            db_session.commit()
        db_session.rollback()

    def test_duplicate_concept_edge_is_rejected_by_database(self, db_session):
        """Fails today for the same reason. Note: SQLite treats NULLs as distinct in a
        unique index, so concept edges (target_document_id NULL) need an expression
        index that coalesces the NULL. This test requires that case too."""
        uid = _user(db_session, "dupconcept")
        a = _doc(db_session, uid, "A")
        concept = KbConcept(user_id=uid, canonical_name="gradient descent")
        db_session.add(concept)
        db_session.flush()
        db_session.add(KbEdge(user_id=uid, source_document_id=a.id, target_type="concept",
                              target_concept_id=concept.id, relation="MENTIONS",
                              weight=0.5, provenance="rule"))
        db_session.commit()

        with pytest.raises(IntegrityError):
            db_session.add(KbEdge(user_id=uid, source_document_id=a.id, target_type="concept",
                                  target_concept_id=concept.id, relation="MENTIONS",
                                  weight=0.6, provenance="rule"))
            db_session.commit()
        db_session.rollback()

    def test_existing_duplicate_edges_are_not_deleted_by_migration(self, tmp_path, monkeypatch):
        """D5: on an existing database, the boot migration never deletes edge rows on its
        own. The duplicates must still be there afterwards; removing them is an explicit
        operator action, not part of migrate_schema().

        Passes today (no constraint, no deletion). It guards the constraint work: a
        migration that dedupes-then-constrains would fail here."""
        path = tmp_path / "legacy_edges.db"
        # Full schema first, so migrate_schema finds the tables it expects. kb_edges is
        # then replaced by the legacy shape below.
        seed = create_engine(f"sqlite:///{path}")
        Base.metadata.create_all(bind=seed)
        seed.dispose()
        conn = sqlite3.connect(path)
        conn.execute("DROP TABLE kb_edges")
        # Legacy shape: the kb_edges table with no unique constraint on the dedupe key.
        conn.executescript(
            """
            CREATE TABLE kb_edges (
                id INTEGER PRIMARY KEY,
                user_id INTEGER NOT NULL,
                source_document_id INTEGER NOT NULL,
                target_document_id INTEGER,
                relation VARCHAR(30),
                weight FLOAT,
                provenance VARCHAR(10),
                status VARCHAR(20),
                target_type VARCHAR(20),
                target_concept_id INTEGER
            );
            """
        )
        for _ in range(3):
            conn.execute(
                "INSERT INTO kb_edges (user_id, source_document_id, target_document_id, relation, "
                "weight, provenance, status, target_type) VALUES (1, 1, 2, 'WIKILINK', 1.0, "
                "'rule', 'active', 'document')"
            )
        conn.commit()
        conn.close()

        engine = create_engine(f"sqlite:///{path}")
        monkeypatch.setattr(database, "engine", engine)
        migrate_schema()

        with engine.connect() as c:
            count = c.exec_driver_sql("SELECT COUNT(*) FROM kb_edges").scalar()
        engine.dispose()
        assert count == 3, f"migration changed the duplicate edge rows: {count} left of 3"
