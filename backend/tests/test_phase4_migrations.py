"""Phase 4 Wave 4 schema changes are additive and safe on existing databases.

Two databases are exercised, never ``backend/student_os.db``:

* a fresh temp DB built by ``create_all`` + ``migrate_schema``;
* an old-schema fixture: a full schema with the Wave 4 columns and tables removed,
  holding one pre-existing row, then migrated.

Both must end with the new columns (defaults applied to old rows), the new tables,
and a second ``migrate_schema`` run that is a no-op.
"""
from __future__ import annotations

from sqlalchemy import create_engine, text

import app.database as database
from app.database import Base, migrate_schema

GAP01_TOPIC_COLUMNS = {"knowledge_type", "mastery_stage", "mastery_gate_json", "mastery_updated_at"}
GAP01_TABLES = {"mastery_overrides"}


def _columns(engine, table: str) -> set[str]:
    with engine.connect() as conn:
        return {row[1] for row in conn.execute(text(f"PRAGMA table_info({table})"))}


def _tables(engine) -> set[str]:
    with engine.connect() as conn:
        return {row[0] for row in conn.execute(text("SELECT name FROM sqlite_master WHERE type='table'"))}


def _migrate(monkeypatch, engine) -> None:
    monkeypatch.setattr(database, "engine", engine)
    migrate_schema()


def test_fresh_database_has_wave4_schema(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'fresh.db'}")
    Base.metadata.create_all(engine)
    _migrate(monkeypatch, engine)

    assert GAP01_TOPIC_COLUMNS <= _columns(engine, "topics")
    assert GAP01_TABLES <= _tables(engine)


def test_old_schema_database_is_migrated_and_rerun_is_noop(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'old.db'}")
    Base.metadata.create_all(engine)
    # Rebuild the pre-Wave-4 shape: drop the new columns and table, keep one old row.
    with engine.begin() as conn:
        conn.execute(text("DROP TABLE mastery_overrides"))
        for col in sorted(GAP01_TOPIC_COLUMNS):
            conn.execute(text(f"ALTER TABLE topics DROP COLUMN {col}"))
        conn.execute(text(
            "INSERT INTO topics (id, user_id, subject_id, name, normalized_name, status) "
            "VALUES (1, 1, 1, 'Old topic', 'old topic', 'confirmed')"
        ))
    assert not (GAP01_TOPIC_COLUMNS & _columns(engine, "topics"))

    _migrate(monkeypatch, engine)
    Base.metadata.create_all(engine)  # startup order: create_all runs alongside migrate

    assert GAP01_TOPIC_COLUMNS <= _columns(engine, "topics")
    assert GAP01_TABLES <= _tables(engine)
    with engine.connect() as conn:
        row = conn.execute(text(
            "SELECT name, knowledge_type, mastery_stage FROM topics WHERE id = 1"
        )).one()
    assert tuple(row) == ("Old topic", "concept", "diagnostic")

    before = _columns(engine, "topics")
    _migrate(monkeypatch, engine)  # second run must not fail or duplicate columns
    assert _columns(engine, "topics") == before
