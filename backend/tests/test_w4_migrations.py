"""Wave 4 additive migrations (roadmap W4-1/W4-2; architecture §6 and §11).

Two throwaway SQLite files are exercised, never ``student_os.db``:

- a fresh database built from the current models;
- an old-schema database loaded from ``fixtures/w4/legacy_schema_ec2be26.sql``
  (the pre-W4 tables with seeded rows).

Expected behaviour: migrations only add. Existing rows and legacy columns
survive, new columns take the documented defaults, and the boot sequence
(``create_all`` -> ``migrate_schema`` -> ``create_all``) is safe to repeat.
"""
from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text

import app.models  # noqa: F401  (registers every model on Base.metadata)
from app import database
from app.database import Base, migrate_schema

FIXTURE = Path(__file__).parent / "fixtures" / "w4" / "legacy_schema_ec2be26.sql"

NEW_TABLES = {"mastery_overrides", "review_strategy_bindings"}
NEW_TOPIC_COLUMNS = {"knowledge_type", "mastery_stage", "mastery_gate_json", "mastery_updated_at"}
NEW_REVISION_COLUMNS = {"desired_retention", "strategy_preset", "interval_scale"}


def _tables(conn) -> set[str]:
    return {row[0] for row in conn.execute(text("SELECT name FROM sqlite_master WHERE type='table'"))}


def _columns(conn, table: str) -> set[str]:
    return {row[1] for row in conn.execute(text(f"PRAGMA table_info({table})"))}


@pytest.fixture
def use_engine(monkeypatch):
    """``migrate_schema`` reads the module-level engine; point it at a temp file."""

    def _use(path: Path):
        eng = create_engine(f"sqlite:///{path}")
        monkeypatch.setattr(database, "engine", eng)
        return eng

    return _use


def _boot(eng) -> None:
    """The real startup order: create_all, migrate_schema, create_all."""
    Base.metadata.create_all(bind=eng)
    migrate_schema()
    Base.metadata.create_all(bind=eng)


class TestFreshDatabase:
    def test_new_tables_and_columns_exist(self, tmp_path, use_engine):
        eng = use_engine(tmp_path / "fresh.db")
        _boot(eng)
        with eng.connect() as conn:
            assert NEW_TABLES <= _tables(conn)
            assert NEW_TOPIC_COLUMNS <= _columns(conn, "topics")
            assert NEW_REVISION_COLUMNS <= _columns(conn, "revision_schedule")

    def test_boot_sequence_is_idempotent(self, tmp_path, use_engine):
        eng = use_engine(tmp_path / "fresh.db")
        _boot(eng)
        _boot(eng)  # second start must not fail or duplicate columns
        with eng.connect() as conn:
            topic_cols = [row[1] for row in conn.execute(text("PRAGMA table_info(topics)"))]
            rev_cols = [row[1] for row in conn.execute(text("PRAGMA table_info(revision_schedule)"))]
            assert len(topic_cols) == len(set(topic_cols))
            assert len(rev_cols) == len(set(rev_cols))
            assert NEW_TOPIC_COLUMNS <= set(topic_cols)
            assert NEW_REVISION_COLUMNS <= set(rev_cols)


class TestOldSchemaDatabase:
    @pytest.fixture
    def legacy_db(self, tmp_path, use_engine):
        path = tmp_path / "legacy.db"
        conn = sqlite3.connect(path)
        try:
            conn.executescript(FIXTURE.read_text(encoding="utf-8"))
        finally:
            conn.close()
        return use_engine(path)

    def test_migration_adds_new_tables_and_columns_to_old_schema(self, legacy_db):
        with legacy_db.connect() as conn:
            assert not (NEW_TABLES & _tables(conn))
            assert not (NEW_TOPIC_COLUMNS & _columns(conn, "topics"))
        _boot(legacy_db)
        with legacy_db.connect() as conn:
            assert NEW_TABLES <= _tables(conn)
            assert NEW_TOPIC_COLUMNS <= _columns(conn, "topics")
            assert NEW_REVISION_COLUMNS <= _columns(conn, "revision_schedule")

    def test_existing_rows_and_legacy_columns_survive(self, legacy_db):
        _boot(legacy_db)
        with legacy_db.connect() as conn:
            topics = conn.execute(
                text("SELECT id, name, mastery_score, mastery_classification FROM topics ORDER BY id")
            ).fetchall()
            assert [tuple(r) for r in topics] == [
                (1, "Paging", 0.62, "medium"),
                (2, "Scheduling", 0.0, "unknown"),
            ]
            assert conn.execute(text("SELECT COUNT(*) FROM learning_events")).scalar() == 1
            assert conn.execute(text("SELECT COUNT(*) FROM topic_dependencies")).scalar() == 1
            rev = conn.execute(
                text(
                    "SELECT interval_days, ease, repetitions, due_date, stability, difficulty, state "
                    "FROM revision_schedule WHERE id = 1"
                )
            ).one()
            assert tuple(rev) == (8, 2.6, 2, "2026-12-20 00:00:00", 8.2956, 5.0, 2)

    def test_new_columns_take_documented_defaults(self, legacy_db):
        """Architecture §11: old topics read as concept/not_started; old schedules read as 0.9/1.0."""
        _boot(legacy_db)
        with legacy_db.connect() as conn:
            knowledge_type, stage = conn.execute(
                text("SELECT knowledge_type, mastery_stage FROM topics WHERE id = 1")
            ).one()
            assert knowledge_type == "concept"
            assert stage == "not_started"
            desired, scale, preset = conn.execute(
                text(
                    "SELECT desired_retention, interval_scale, strategy_preset "
                    "FROM revision_schedule WHERE id = 1"
                )
            ).one()
            assert desired == pytest.approx(0.9)
            assert scale == pytest.approx(1.0)
            assert preset is None

    def test_integrity_check_passes_after_migration(self, legacy_db):
        _boot(legacy_db)
        _boot(legacy_db)
        with legacy_db.connect() as conn:
            assert conn.execute(text("PRAGMA integrity_check")).scalar() == "ok"
