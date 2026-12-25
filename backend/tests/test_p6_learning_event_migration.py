"""P6-01: provenance columns on ``learning_events`` (additive, idempotent).

Runs only on a temp COPY of a pre-Phase-6 database. ``backend/student_os.db`` is never opened.
"""
from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text

import app.models  # noqa: F401  (registers every model on Base.metadata)
from app import database
from app.database import Base, migrate_schema

FIXTURE = Path(__file__).parent / "fixtures" / "p6" / "legacy_learning_events.sql"
NEW_COLUMNS = {"source_type", "source_id", "evidence_kind", "event_key"}
OLD_COLUMNS = ["id", "user_id", "topic_id", "event_type", "value", "created_at"]


def _columns(conn) -> set[str]:
    return {row[1] for row in conn.execute(text("PRAGMA table_info(learning_events)"))}


def _boot(eng) -> None:
    """The real startup order: create_all, migrate_schema, create_all."""
    Base.metadata.create_all(bind=eng)
    migrate_schema()
    Base.metadata.create_all(bind=eng)


@pytest.fixture
def old_copy(tmp_path, monkeypatch):
    """A copy of the pre-change fixture DB, with the engine pointed at it."""
    path = tmp_path / "old_copy.db"
    raw = sqlite3.connect(path)
    try:
        raw.executescript(FIXTURE.read_text(encoding="utf-8"))
    finally:
        raw.close()
    eng = create_engine(f"sqlite:///{path}")
    monkeypatch.setattr(database, "engine", eng)
    return eng


def test_p6_learning_event_columns_added_on_old_schema_copy(old_copy):
    with old_copy.connect() as conn:
        assert not (NEW_COLUMNS & _columns(conn))
    _boot(old_copy)
    with old_copy.connect() as conn:
        assert NEW_COLUMNS <= _columns(conn)
        rows = conn.execute(
            text("SELECT id, event_type, value, source_type, source_id, evidence_kind, event_key "
                 "FROM learning_events ORDER BY id")
        ).fetchall()
        # Existing rows keep their values; the new columns stay NULL until P6-03.
        assert [tuple(r) for r in rows] == [
            (1, "quiz", 0.8, None, None, None, None),
            (2, "session", 25.0, None, None, None, None),
            (3, "study", 45.0, None, None, None, None),
        ]


def test_p6_learning_event_migration_second_run_noop(old_copy):
    _boot(old_copy)
    with old_copy.connect() as conn:
        schema_before = conn.execute(
            text("SELECT sql FROM sqlite_master WHERE tbl_name='learning_events' ORDER BY name")
        ).fetchall()
    _boot(old_copy)
    migrate_schema()
    with old_copy.connect() as conn:
        schema_after = conn.execute(
            text("SELECT sql FROM sqlite_master WHERE tbl_name='learning_events' ORDER BY name")
        ).fetchall()
        assert schema_after == schema_before
        assert conn.execute(text("SELECT COUNT(*) FROM learning_events")).scalar() == 3
        assert conn.execute(text("PRAGMA integrity_check")).scalar() == "ok"


def test_p6_previous_code_still_reads_and_writes_upgraded_copy(old_copy):
    """Old code selects and inserts only the six pre-change columns; it must still work."""
    _boot(old_copy)
    cols = ", ".join(OLD_COLUMNS)
    with old_copy.begin() as conn:
        assert len(conn.execute(text(f"SELECT {cols} FROM learning_events")).fetchall()) == 3
        conn.execute(
            text("INSERT INTO learning_events (user_id, topic_id, event_type, value) "
                 "VALUES (1, 1, 'revision', 4.0)")
        )
        assert conn.execute(text("SELECT COUNT(*) FROM learning_events")).scalar() == 4


def test_p6_event_key_index_added_on_old_schema_copy(old_copy):
    """P6-02 index (S2) is created on the old copy as a partial unique index; re-runs are covered above."""
    _boot(old_copy)
    with old_copy.connect() as conn:
        sql = conn.execute(
            text("SELECT sql FROM sqlite_master WHERE name = 'uq_learning_event_key'")
        ).scalar()
    assert sql is not None
    assert "UNIQUE" in sql and "WHERE event_key IS NOT NULL" in sql
