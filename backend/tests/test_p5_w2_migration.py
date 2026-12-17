"""W2-5 / D5: the edge dedupe index on an existing database.

The tester file covers the duplicate-present path (rows kept). These cover the
other branches: a clean legacy table gets the unique index, and a table with
duplicates gets no index and keeps every row.
"""
from __future__ import annotations

import sqlite3

from sqlalchemy import create_engine

from app import database
from app.database import Base, migrate_schema

INDEX = "uq_kb_edges_dedupe"

LEGACY_EDGES = """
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


def _legacy_db(tmp_path, name, rows):
    """A database with the full schema, then a legacy kb_edges table holding ``rows``."""
    path = tmp_path / name
    seed = create_engine(f"sqlite:///{path}")
    Base.metadata.create_all(bind=seed)
    seed.dispose()
    conn = sqlite3.connect(path)
    conn.execute("DROP TABLE kb_edges")
    conn.executescript(LEGACY_EDGES)
    for doc_target, concept in rows:
        conn.execute(
            "INSERT INTO kb_edges (user_id, source_document_id, target_document_id, "
            "target_concept_id, relation, weight, provenance, status, target_type) "
            "VALUES (1, 1, ?, ?, 'WIKILINK', 1.0, 'rule', 'active', 'document')",
            (doc_target, concept),
        )
    conn.commit()
    conn.close()
    return path


def _run_migration(path, monkeypatch):
    engine = create_engine(f"sqlite:///{path}")
    monkeypatch.setattr(database, "engine", engine)
    migrate_schema()
    with engine.connect() as c:
        names = {r[1] for r in c.exec_driver_sql("PRAGMA index_list(kb_edges)")}
        count = c.exec_driver_sql("SELECT COUNT(*) FROM kb_edges").scalar()
    engine.dispose()
    return names, count


def test_unique_index_added_when_no_duplicates(tmp_path, monkeypatch):
    path = _legacy_db(tmp_path, "clean.db", rows=[(2, None), (3, None)])

    names, count = _run_migration(path, monkeypatch)

    assert INDEX in names, "a clean legacy table should get the dedupe index"
    assert count == 2


def test_unique_index_skipped_when_duplicates_exist(tmp_path, monkeypatch):
    path = _legacy_db(tmp_path, "dupes.db", rows=[(2, None), (2, None)])

    names, count = _run_migration(path, monkeypatch)

    assert INDEX not in names, "duplicates present: the index must not be added"
    assert count == 2, "no duplicate row may be deleted automatically"
