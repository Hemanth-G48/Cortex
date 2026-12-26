"""Phase 8 W-A: schema, contracts and registration (report section 2.2, 2.13).

Covers:
- ``intel_states`` exists after create_all, with its unique key;
- the two additive columns (``daily_schedule_items.locked``,
  ``user_preferences.provenance_json``) are added on an OLD database through
  the COLUMN_MIGRATIONS registry, and existing rows survive;
- the storage helpers round-trip a keyed row;
- the risk stub returns a valid empty ``RiskList`` (not fake data);
- the Phase 8 settings carry the section 5 defaults.

Never touches backend/student_os.db: every database here is a temp file or an
in-memory engine.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest
from pydantic import ValidationError
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.exc import IntegrityError

import app.models  # noqa: F401  (registers every model on Base.metadata)
from app import database
from app.config import Settings
from app.database import Base, migrate_schema
from app.models.kb.intel_state import IntelState
from app.schemas.intel import (
    ContextBundle,
    ContextSection,
    ContextSources,
    ExpectedBenefit,
    RecommendationItem,
    RiskList,
)
from app.services.kb import intel_state as store

LEGACY_FIXTURE = Path(__file__).parent / "fixtures" / "w4" / "legacy_schema_ec2be26.sql"

# The pre-Phase-8 shape of the two tables that gain a column (no locked / provenance_json).
OLD_DAILY_SCHEDULE_ITEMS = """
CREATE TABLE daily_schedule_items (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL,
    date DATE NOT NULL,
    time_range VARCHAR(30) NOT NULL,
    activity VARCHAR(200) NOT NULL,
    category VARCHAR(30),
    cat_class VARCHAR(50),
    location VARCHAR(200),
    energy VARCHAR(10),
    e_class VARCHAR(50),
    notes TEXT,
    done BOOLEAN,
    created_at DATETIME
);
"""
OLD_USER_PREFERENCES = """
CREATE TABLE user_preferences (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL UNIQUE,
    depth VARCHAR(20),
    examples_vs_theory FLOAT,
    style VARCHAR(20),
    session_length_mins INTEGER,
    explanation_style VARCHAR(20),
    onboarding_completed BOOLEAN,
    created_at DATETIME,
    updated_at DATETIME
);
"""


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


def test_create_all_makes_intel_states_with_expected_columns(tmp_path, use_engine):
    eng = use_engine(tmp_path / "fresh.db")
    Base.metadata.create_all(bind=eng)
    insp = inspect(eng)
    assert "intel_states" in insp.get_table_names()
    cols = {c["name"] for c in insp.get_columns("intel_states")}
    assert cols == {
        "id", "user_id", "kind", "item_key", "status", "fingerprint",
        "payload_json", "reevaluate_after", "created_at", "updated_at",
    }


def test_unique_key_is_user_kind_item_key(tmp_path, use_engine):
    eng = use_engine(tmp_path / "fresh.db")
    Base.metadata.create_all(bind=eng)
    from sqlalchemy.orm import sessionmaker

    Session = sessionmaker(bind=eng)
    with Session() as s:
        s.add(IntelState(user_id=1, kind="recommendation", item_key="study:topic-1", status="dismissed"))
        s.commit()
        # Same user, kind and key: rejected.
        s.add(IntelState(user_id=1, kind="recommendation", item_key="study:topic-1", status="active"))
        with pytest.raises(IntegrityError):
            s.commit()
        s.rollback()
        # Same key under another kind or another user: allowed.
        s.add(IntelState(user_id=1, kind="risk", item_key="study:topic-1", status="active"))
        s.add(IntelState(user_id=2, kind="recommendation", item_key="study:topic-1", status="active"))
        s.commit()
        assert s.query(IntelState).count() == 3


def test_registry_adds_both_columns_on_old_db_and_keeps_rows(tmp_path, use_engine):
    """An old database gains the two columns from COLUMN_MIGRATIONS; old rows survive with defaults."""
    old = tmp_path / "old.db"
    raw = sqlite3.connect(old)
    raw.executescript(LEGACY_FIXTURE.read_text(encoding="utf-8"))
    raw.executescript(OLD_DAILY_SCHEDULE_ITEMS + OLD_USER_PREFERENCES)
    raw.execute(
        "INSERT INTO daily_schedule_items (id, user_id, date, time_range, activity, done) "
        "VALUES (1, 1, '2026-12-27', '08:00-09:00', 'Old block', 0)"
    )
    raw.execute("INSERT INTO user_preferences (id, user_id, depth) VALUES (1, 1, 'overview')")
    raw.commit()
    raw.close()

    eng = use_engine(old)
    with eng.connect() as conn:
        assert "locked" not in _columns(conn, "daily_schedule_items")
        assert "provenance_json" not in _columns(conn, "user_preferences")

    # The real boot order (main.py): create_all, then migrate_schema. create_all only adds
    # missing tables; the two existing old tables are left for the registry to alter.
    Base.metadata.create_all(bind=eng)
    migrate_schema()

    with eng.begin() as conn:
        assert "locked" in _columns(conn, "daily_schedule_items")
        assert "provenance_json" in _columns(conn, "user_preferences")
        row = conn.execute(text("SELECT activity, locked FROM daily_schedule_items WHERE id = 1")).one()
        assert row.activity == "Old block"  # row kept
        assert row.locked in (0, False)  # new column takes the default: unlocked
        prefs = conn.execute(text("SELECT depth, provenance_json FROM user_preferences WHERE id = 1")).one()
        assert prefs.depth == "overview"
        assert prefs.provenance_json is None  # pre-tracking rows read as unknown

    # Second start changes nothing (idempotent registry).
    migrate_schema()


def test_new_columns_are_registered_in_column_migrations():
    assert ("locked", "BOOLEAN DEFAULT 0") in database.COLUMN_MIGRATIONS["daily_schedule_items"]
    assert ("provenance_json", "TEXT") in database.COLUMN_MIGRATIONS["user_preferences"]


def test_state_store_round_trip(db_session):
    fp = store.fingerprint({"b": 2, "a": [1, 2]})
    assert fp == store.fingerprint({"a": [1, 2], "b": 2})  # canonical: key order does not matter
    assert fp != store.fingerprint({"a": [1, 2], "b": 3})

    store.put_state(db_session, 1, "risk", "risk:deadline_overdue:a1", status="dismissed", fingerprint=fp, payload={"note": "moved"})
    db_session.commit()
    row = store.get_state(db_session, 1, "risk", "risk:deadline_overdue:a1")
    assert row is not None and row.status == "dismissed" and row.fingerprint == fp
    assert store.payload_of(row) == {"note": "moved"}

    # Upsert on the same key updates the one row.
    store.put_state(db_session, 1, "risk", "risk:deadline_overdue:a1", status="active")
    db_session.commit()
    assert db_session.query(IntelState).filter_by(kind="risk").count() == 1
    assert store.payload_of(store.get_state(db_session, 1, "risk", "risk:deadline_overdue:a1")) is None

    assert store.delete_state(db_session, 1, "risk", "risk:deadline_overdue:a1") is True
    db_session.commit()
    assert store.get_state(db_session, 1, "risk", "risk:deadline_overdue:a1") is None
    assert store.delete_state(db_session, 1, "risk", "risk:deadline_overdue:a1") is False


def test_risk_route_returns_valid_contract(client):
    # W-D changed this from a stub that always returned []. The seeded owner has real overdue
    # assignments, so the expectation is now the contract itself, not an empty list.
    resp = client.get("/api/kb/risk")
    assert resp.status_code == 200
    parsed = RiskList.model_validate(resp.json())  # the contract, not just any JSON
    assert parsed.total == len(parsed.items)


def test_risk_stub_is_in_openapi(client):
    paths = client.get("/openapi.json").json()["paths"]
    assert "/api/kb/risk" in paths


def test_recommendation_contract_requires_evidence_and_estimate_flag():
    base = dict(
        id="study:topic-1", domain="study", action="Review", title="T", reason="r", reason_text="r",
        priority=0.5, rank=1, estimated_minutes=20, deadline=None, confidence=0.6,
        expires_at="2027-01-03T00:00:00", reevaluate_when="expires",
        expected_benefit={"text": "estimate", "estimate": True},
    )
    with pytest.raises(ValidationError):
        RecommendationItem(**base, evidence=[])  # at least one evidence ref
    with pytest.raises(ValidationError):
        ExpectedBenefit(text="x", estimate=False)  # benefit is always an estimate


def test_context_bundle_contract_has_every_source_group():
    empty = ContextSection(status="empty")
    sources = ContextSources(
        assignments=empty, courses=empty, academic=empty, tasks=empty, mastery=empty, activity=empty,
        notes=empty, preferences=empty, history=empty, memory=empty, plan=empty,
    )
    dumped = ContextBundle(sources=sources, existing_key="kept").model_dump()
    # Eleven groups: the eight frozen keys plus courses, academic and tasks (P8 W-A2).
    assert set(dumped["sources"]) == {
        "assignments", "courses", "academic", "tasks", "mastery", "activity",
        "notes", "preferences", "history", "memory", "plan",
    }
    assert dumped["existing_key"] == "kept"  # existing bundle keys survive


def test_phase8_settings_have_section5_defaults():
    s = Settings()
    assert s.KB_INTEL_STALE_DAYS == 14
    assert s.KB_INTEL_RECOMMENDATION_CAP == 5
    assert s.KB_INTEL_RECOMMENDATION_EXPIRY_DAYS == 7
    assert s.KB_INTEL_DEADLINE_WINDOW_DAYS == 3
    assert s.KB_INTEL_PREP_WINDOW_DAYS == 14


def test_daily_schedule_response_exposes_locked_default_false():
    from datetime import date as _date

    from app.schemas.daily_schedule import DailyScheduleItemResponse

    base = dict(id=1, date=_date(2027, 1, 2), time_range="09:00-10:00", activity="Read")
    assert DailyScheduleItemResponse(**base).locked is False
    assert DailyScheduleItemResponse(**base, locked=True).locked is True

