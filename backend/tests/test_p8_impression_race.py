"""P8-IMP: two overlapping writers to intel_states must not fail a read or trip the unique key.

Each thread probes for the row (None), waits at a barrier, then writes, so the old select-then-insert path races
every time. Each thread has its own Session and connection on a file-backed SQLite database, so the writes are
real concurrent transactions (the shared test engine uses one connection and proves nothing here).
"""
from __future__ import annotations

import tempfile
import threading
from datetime import date
from pathlib import Path

import pytest
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker

from app.database import Base
from app.models.kb.intel_state import IntelState
from app.services.kb import intel_state as intel
from app.services.kb import recommendations as rec_service

USER = 4242
DAY = date(2026, 12, 27)
ITEM = {"id": "study:1", "fingerprint": "f" * 64}


@pytest.fixture()
def race_engine():
    with tempfile.TemporaryDirectory(prefix="p8imp-race-") as tmp:
        engine = create_engine(
            f"sqlite:///{Path(tmp) / 'race.db'}", connect_args={"check_same_thread": False, "timeout": 30}
        )

        @event.listens_for(engine, "connect")
        def _wal(dbapi_conn, _record):
            cursor = dbapi_conn.cursor()
            cursor.execute("PRAGMA journal_mode=WAL")
            cursor.close()

        Base.metadata.create_all(engine, tables=[IntelState.__table__])
        yield engine
        engine.dispose()


def _race(engine, work):
    """Run ``work(session, barrier)`` in two threads that start together. Returns (results, errors)."""
    barrier = threading.Barrier(2, timeout=10)
    make_session = sessionmaker(bind=engine, autoflush=False)
    results: list = []
    errors: list[BaseException] = []

    def run():
        db = make_session()
        try:
            results.append(work(db, barrier))
        except BaseException as exc:  # collected and asserted by the test
            errors.append(exc)
        finally:
            db.close()

    threads = [threading.Thread(target=run) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=30)
    return results, errors


def _rows(engine, kind: str) -> int:
    make_session = sessionmaker(bind=engine)
    with make_session() as db:
        return db.query(IntelState).filter(IntelState.user_id == USER, IntelState.kind == kind).count()


def test_overlapping_impression_writes_do_not_fail_and_log_one_row(race_engine):
    key = rec_service._impression_key(ITEM["id"], ITEM["fingerprint"], DAY.isoformat())

    def serve(db, barrier):
        intel.get_state(db, USER, rec_service.IMPRESSION_KIND, key)  # both see "not logged yet"
        barrier.wait()
        return rec_service.record_impressions(db, USER, [ITEM], day=DAY, commit=True)

    _results, errors = _race(race_engine, serve)

    assert errors == []
    assert _rows(race_engine, rec_service.IMPRESSION_KIND) == 1


def test_overlapping_put_state_on_one_key_keeps_one_row_and_no_error(race_engine):
    kind, key = "risk", "risk-item-1"

    def dismiss(db, barrier):
        intel.get_state(db, USER, kind, key)  # both see "no row yet"
        barrier.wait()
        intel.put_state(db, USER, kind, key, status="dismissed", fingerprint="a" * 64)
        db.commit()
        return True

    _results, errors = _race(race_engine, dismiss)

    assert errors == []
    assert _rows(race_engine, kind) == 1
