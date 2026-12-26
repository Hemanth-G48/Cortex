"""P6-03: idempotent backfill of ``learning_events.evidence_kind`` (script, data only).

Behaviour under test: ``backend/scripts/phase6_backfill_evidence.py`` (LEARNER_STATE_ARCHITECTURE §4, D30).
No existing test covers this script. Runs only on a temp copy of an old-schema DB.
"""
from __future__ import annotations

import importlib.util
import sqlite3
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text

import app.models  # noqa: F401  (registers every model on Base.metadata)
from app import database
from app.database import Base, migrate_schema

BACKFILL_PATH = Path(__file__).resolve().parents[1] / "scripts" / "phase6_backfill_evidence.py"
FIXTURE = Path(__file__).parent / "fixtures" / "p6" / "legacy_learning_events.sql"


def _load_script():
    spec = importlib.util.spec_from_file_location("phase6_backfill_evidence", BACKFILL_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


backfill = _load_script()


@pytest.fixture
def old_copy(tmp_path, monkeypatch):
    """Pre-change DB copy, migrated to the P6-01/P6-02 schema, plus one row per event type."""
    path = tmp_path / "old_copy.db"
    raw = sqlite3.connect(path)
    try:
        raw.executescript(FIXTURE.read_text(encoding="utf-8"))
    finally:
        raw.close()
    eng = create_engine(f"sqlite:///{path}")
    monkeypatch.setattr(database, "engine", eng)
    Base.metadata.create_all(bind=eng)
    migrate_schema()
    Base.metadata.create_all(bind=eng)
    with eng.begin() as conn:
        # Linked practice row: the backfill links only when this row exists.
        conn.execute(text(
            "INSERT INTO practice_interactions (id, user_id, question_id, topic_id, status) "
            "VALUES (777, 1, 1, 1, 'answered')"
        ))
        rows = [
            (10, "quiz", None, None), (11, "grade", None, None), (12, "revision", None, None),
            (13, "session", None, None), (14, "study", None, None), (15, "lab", None, None),
            (16, "outcome", None, None), (17, "mistake", None, None), (18, "recall", None, None),
            (19, "doubt", None, None),
            (20, "practice", None, None),          # legacy practice, no link -> activity (D30)
            (21, "practice", "practice:777", None),  # linked -> observed
            (22, "practice", "practice:999", None),  # key with no row -> activity
            (23, "chat", None, None),              # not in the mapping -> stays NULL
            (30, "practice", "practice:5", "observed"),  # already set by P6-06 -> untouched
        ]
        for row_id, etype, key, kind in rows:
            conn.execute(
                text("INSERT INTO learning_events (id, user_id, topic_id, event_type, value, event_key, evidence_kind) "
                     "VALUES (:id, 1, NULL, :etype, 1.0, :key, :kind)"),
                {"id": row_id, "etype": etype, "key": key, "kind": kind},
            )
    return f"sqlite:///{path}"


EXPECTED = {
    1: ("observed", None, None),    # quiz (fixture)
    2: ("activity", None, None),    # session (fixture)
    3: ("activity", None, None),    # study (fixture)
    10: ("observed", None, None),
    11: ("observed", None, None),
    12: ("self_report", None, None),
    13: ("activity", None, None),
    14: ("activity", None, None),
    15: ("activity", None, None),
    16: ("activity", None, None),
    17: ("activity", None, None),
    18: ("activity", None, None),
    19: ("activity", None, None),
    20: ("activity", None, None),
    21: ("observed", "practice_interaction", 777),
    22: ("activity", None, None),
    23: (None, None, None),
    30: ("observed", None, None),
}


def _state(url):
    eng = create_engine(url)
    try:
        with eng.connect() as conn:
            return {
                row[0]: (row[1], row[2], row[3])
                for row in conn.execute(
                    text("SELECT id, evidence_kind, source_type, source_id FROM learning_events")
                )
            }
    finally:
        eng.dispose()


def test_p6_backfill_maps_each_event_type(old_copy):
    result = backfill.backfill(old_copy, apply=True)
    assert _state(old_copy) == EXPECTED
    assert result["updated"] == len(EXPECTED) - 2  # chat (23) and the pre-set row (30) are not updated
    assert result["unmapped"] == {"chat": 1}


def test_p6_backfill_legacy_practice_is_activity(old_copy):
    backfill.backfill(old_copy, apply=True)
    state = _state(old_copy)
    assert state[20] == ("activity", None, None)  # no link: never counted as observed
    assert state[22] == ("activity", None, None)  # key with no matching interaction row
    assert state[21] == ("observed", "practice_interaction", 777)


def test_p6_backfill_second_run_noop(old_copy):
    backfill.backfill(old_copy, apply=True)
    first = _state(old_copy)
    second = backfill.backfill(old_copy, apply=True)
    assert second["updated"] == 0
    assert _state(old_copy) == first


def test_p6_backfill_dry_run_writes_nothing(old_copy):
    before = _state(old_copy)
    result = backfill.backfill(old_copy, apply=False)
    assert result["updated"] > 0  # it reports what would change
    assert _state(old_copy) == before
