"""Calendar store + Cortex adapter + migration tests.

Covers: store CRUD/range/recurrence/ICS/google_id/is_completed, the
legacy adapter round-trip, the one-time migration script against a
*synthetic* legacy DB built in a temp folder (tests never touch the
owner's real database or the verified backup), and the repointed routes
(events CRUD + life planner shape, via the shared ``client`` fixture).
"""

from __future__ import annotations

import sqlite3
import subprocess
import sys
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path

import pytest

from app.config import settings as app_settings
from app.services.deeptutor.calendar import adapter
from app.services.deeptutor.calendar.ics import render_calendar
from app.services.deeptutor.calendar.models import EventInput, EventPatchRequest
from app.services.deeptutor.calendar.store import CalendarStore, get_calendar_store

BACKEND = Path(__file__).resolve().parent.parent


@pytest.fixture()
def store(tmp_path):
    return CalendarStore(tmp_path / "calendar.db")


def _utc(days=1, hours=0):
    base = datetime.now(timezone.utc) + timedelta(days=days, hours=hours)
    return base.strftime("%Y-%m-%dT%H:%M:%SZ"), base + timedelta(hours=1)


def _input(title="Standup", google_id=None, is_completed=False, rrule=None, **kw):
    start, end_dt = _utc()
    end_default = end_dt.strftime("%Y-%m-%dT%H:%M:%SZ")
    return EventInput(
        title=title,
        start=kw.pop("start", start),
        end=kw.pop("end", end_default),
        tzid=kw.pop("tzid", "UTC"),
        rrule=rrule,
        google_id=google_id,
        is_completed=is_completed,
        **kw,
    )


# ---------------------------------------------------------------------------
# Store
# ---------------------------------------------------------------------------
class TestStore:
    def test_add_list_range(self, store):
        created = store.create(_input("A"))["event"]
        store.create(_input("B"))
        titles = sorted(e.title for e in store.list_events())
        assert titles == ["A", "B"]
        occ = store.occurrences(
            datetime.now(timezone.utc) - timedelta(days=2),
            datetime.now(timezone.utc) + timedelta(days=3),
            "UTC",
        )["occurrences"]
        assert len(occ) == 2
        assert store.get_event(created.id).title == "A"

    def test_edit_and_delete(self, store):
        ev = store.create(_input("Old"))["event"]
        store.update(ev.id, EventPatchRequest(changes={"title": "New"}))
        assert store.get_event(ev.id).title == "New"
        store.delete_event(ev.id)
        assert store.get_event(ev.id) is None
        assert store.list_events() == []

    def test_recurrence_expands(self, store):
        start, end_dt = _utc(days=2)
        end = end_dt.strftime("%Y-%m-%dT%H:%M:%SZ")
        store.create(_input("Weekly", rrule="FREQ=WEEKLY;COUNT=3", start=start, end=end))
        occ = store.occurrences(
            datetime.now(timezone.utc),
            datetime.now(timezone.utc) + timedelta(days=30),
            "UTC",
        )["occurrences"]
        assert len(occ) == 3
        assert all(o.recurring for o in occ)

    def test_ics_export_has_event(self, store):
        store.create(_input("Dentist"))
        calendars, events = store.export()
        ics = render_calendar(calendars, events)
        assert "SUMMARY:Dentist" in ics
        assert "BEGIN:VCALENDAR" in ics

    def test_google_id_unique(self, store):
        store.create(_input("One", google_id="g-123"))
        with pytest.raises(sqlite3.IntegrityError):
            store.create(_input("Two", google_id="g-123"))

    def test_upsert_by_google_id_idempotent(self, store):
        first = store.upsert_by_google_id(_input("Sync1", google_id="g-9"))["event"]
        second = store.upsert_by_google_id(_input("Sync2", google_id="g-9"))["event"]
        assert first.id == second.id
        assert len(store.list_events()) == 1
        assert store.find_by_google_id("g-9").title == "Sync2"

    def test_is_completed_toggles(self, store):
        ev = store.create(_input("Task-ish"))["event"]
        assert ev.is_completed is False
        assert store.set_completed(ev.id, True)["event"].is_completed is True
        assert store.set_completed(ev.id, False)["event"].is_completed is False


# ---------------------------------------------------------------------------
# Legacy adapter
# ---------------------------------------------------------------------------
class TestAdapter:
    def test_round_trip_timed(self, store):
        store.create(
            adapter.legacy_to_input(
                title="Lunch", ev_date=date(2026, 8, 1), ev_time=time(13, 0),
                location="Bistro 21",
            )
        )
        rows = adapter.legacy_rows(store)
        assert rows == [{
            "id": 1, "user_id": 1, "title": "Lunch", "time": "13:00:00",
            "date": "2026-08-01", "location": "Bistro 21", "is_completed": False,
        }]

    def test_round_trip_all_day(self, store):
        store.create(
            adapter.legacy_to_input(
                title="Holiday", ev_date=date(2026, 12, 25), ev_time=None,
            )
        )
        row = adapter.legacy_rows(store)[0]
        assert row["date"] == "2026-12-25"
        assert row["time"] is None
        assert row["location"] is None

    def test_today_rows(self, store):
        today = date.today()
        store.create(adapter.legacy_to_input(
            title="Today", ev_date=today, ev_time=time(9, 0)))
        store.create(adapter.legacy_to_input(
            title="Tomorrow", ev_date=today + timedelta(days=1), ev_time=time(9, 0)))
        rows = adapter.today_legacy_rows(store, today)
        assert [r["title"] for r in rows] == ["Today"]


# ---------------------------------------------------------------------------
# Migration script (synthetic legacy DB in a temp folder)
# ---------------------------------------------------------------------------
LEGACY_DDL = """
CREATE TABLE events (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, title VARCHAR(200) NOT NULL,
    time TIME, date DATE NOT NULL, location VARCHAR(200), is_completed BOOLEAN,
    created_at DATETIME, google_id VARCHAR(100)
);
"""


def _make_legacy_db(path: Path) -> Path:
    conn = sqlite3.connect(path)
    conn.execute(LEGACY_DDL)
    rows = [
        (1, 1, "Lunch with Sarah", "13:00:00.000000", "2026-07-31", "Bistro 21", 0, "2026-07-31 11:34:54", None),
        (2, 1, "Dentist appointment", "10:00:00.000000", "2026-08-01", "Sunrise Dental", 0, "2026-07-31 11:34:54", None),
        (3, 1, "Synced eval", "14:30:00.000000", "2026-10-23", None, 0, "2026-10-16 15:18:13", "goog-abc"),
    ]
    conn.executemany("INSERT INTO events VALUES (?,?,?,?,?,?,?,?,?)", rows)
    conn.commit()
    conn.close()
    return path


def _run_migrate(*args):
    return subprocess.run(
        [sys.executable, "scripts/migrate_events_to_calendar.py", *args],
        cwd=BACKEND, capture_output=True, text=True, timeout=120,
    )


@pytest.fixture()
def legacy_env(tmp_path):
    src = _make_legacy_db(tmp_path / "student_os.db")
    backup = tmp_path / "verified-backup.db"
    # A byte copy of the source doubles as the verified backup.
    backup.write_bytes(src.read_bytes())
    cal = tmp_path / "calendar.db"
    return src, backup, cal


class TestMigration:
    def test_dry_run_writes_nothing(self, legacy_env):
        src, backup, cal = legacy_env
        proc = _run_migrate("--source", str(src), "--calendar", str(cal))
        assert proc.returncode == 0, proc.stderr
        assert "3 row(s)" in proc.stdout
        assert "dry run" in proc.stdout
        assert not cal.exists()

    def test_apply_copies_and_verifies(self, legacy_env):
        src, backup, cal = legacy_env
        proc = _run_migrate(
            "--source", str(src), "--calendar", str(cal),
            "--apply", "--backup", str(backup),
        )
        assert proc.returncode == 0, proc.stdout + proc.stderr
        assert "3 created" in proc.stdout
        assert "verification OK" in proc.stdout
        store = CalendarStore(cal)
        titles = sorted(e.title for e in store.list_events())
        assert titles == ["Dentist appointment", "Lunch with Sarah", "Synced eval"]
        assert store.find_by_google_id("goog-abc") is not None
        # Source rows are never deleted.
        conn = sqlite3.connect(f"file:{src}?mode=ro", uri=True)
        assert conn.execute("SELECT COUNT(*) FROM events").fetchone()[0] == 3
        conn.close()

    def test_second_apply_adds_nothing(self, legacy_env):
        src, backup, cal = legacy_env
        args = ("--source", str(src), "--calendar", str(cal), "--apply", "--backup", str(backup))
        assert _run_migrate(*args).returncode == 0
        proc = _run_migrate(*args)
        assert proc.returncode == 0, proc.stdout + proc.stderr
        assert "0 created" in proc.stdout
        assert len(CalendarStore(cal).list_events()) == 3

    def test_apply_refuses_without_verified_backup(self, legacy_env):
        src, backup, cal = legacy_env
        proc = _run_migrate(
            "--source", str(src), "--calendar", str(cal),
            "--apply", "--backup", str(src.parent / "nope.db"),
        )
        assert proc.returncode != 0
        assert not cal.exists() or len(CalendarStore(cal).list_events()) == 0

    def test_retire_drops_table_only_after_verified_apply(self, legacy_env):
        src, backup, cal = legacy_env
        proc = _run_migrate(
            "--source", str(src), "--calendar", str(cal),
            "--apply", "--retire", "--backup", str(backup),
        )
        assert proc.returncode == 0, proc.stdout + proc.stderr
        assert "verification OK" in proc.stdout
        assert "retired: dropped legacy 'events' table" in proc.stdout
        conn = sqlite3.connect(f"file:{src}?mode=ro", uri=True)
        gone = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='events'"
        ).fetchone()
        conn.close()
        assert gone is None
        # Calendar store still holds the migrated rows.
        assert len(CalendarStore(cal).list_events()) == 3

    def test_retire_without_apply_drops_nothing(self, legacy_env):
        src, backup, cal = legacy_env
        proc = _run_migrate(
            "--source", str(src), "--calendar", str(cal), "--retire",
        )
        assert proc.returncode != 0
        assert "requires --apply" in proc.stderr
        conn = sqlite3.connect(f"file:{src}?mode=ro", uri=True)
        assert conn.execute("SELECT COUNT(*) FROM events").fetchone()[0] == 3
        conn.close()

    def test_apply_without_retire_keeps_table(self, legacy_env):
        src, backup, cal = legacy_env
        proc = _run_migrate(
            "--source", str(src), "--calendar", str(cal),
            "--apply", "--backup", str(backup),
        )
        assert proc.returncode == 0, proc.stdout + proc.stderr
        assert "retired:" not in proc.stdout
        conn = sqlite3.connect(f"file:{src}?mode=ro", uri=True)
        assert conn.execute("SELECT COUNT(*) FROM events").fetchone()[0] == 3
        conn.close()


# ---------------------------------------------------------------------------
# Routes (shared client fixture; calendar store redirected to a temp file)
# ---------------------------------------------------------------------------
@pytest.fixture()
def cal_client(client, tmp_path, monkeypatch):
    """Client whose calendar store is a fresh temp file (seeded events included).

    The ``client`` fixture already seeded the shared temp calendar store
    via ``seed_database``; this fixture swaps in an isolated store file
    and re-seeds the same five demo events so route tests stay hermetic
    regardless of test order.
    """
    cal_path = str(tmp_path / "route-calendar.db")
    monkeypatch.setattr(app_settings, "CALENDAR_DB_PATH", cal_path)
    store = get_calendar_store()
    today = date.today()
    for title, off, hh, loc in [
        ("Lunch with Sarah", 0, 13, "Bistro 21"),
        ("Dentist appointment", 1, 10, "Sunrise Dental"),
        ("Team meeting", 2, 16, "Conf Room B"),
        ("Grocery run", 3, 18, "Fresh Market"),
        ("Movie night", 4, 19, "Cinema City"),
    ]:
        store.create(adapter.legacy_to_input(
            title=title, ev_date=today + timedelta(days=off),
            ev_time=time(hh, 0), location=loc))
    return client


class TestEventRoutes:
    def test_crud_shape(self, cal_client):
        data = cal_client.get("/api/events").json()
        assert len(data) == 5
        assert set(data[0]) == {
            "id", "user_id", "title", "time", "date", "location", "is_completed",
        }
        created = cal_client.post("/api/events", json={
            "user_id": 1, "title": "Coffee", "date": date.today().isoformat(),
            "time": "15:30:00", "location": "Cafe", "is_completed": False,
        }).json()
        assert created["title"] == "Coffee" and created["time"] == "15:30:00"
        updated = cal_client.put(
            f"/api/events/{created['id']}", json={"is_completed": True}).json()
        assert updated["is_completed"] is True
        assert cal_client.delete(f"/api/events/{created['id']}").json() == {"ok": True}
        assert cal_client.put("/api/events/9999", json={"is_completed": True}).status_code == 404

    def test_today_and_quick_tasks(self, cal_client):
        today_rows = cal_client.get("/api/events/today").json()
        assert all(r["date"] == date.today().isoformat() for r in today_rows)
        assert any(r["title"] == "Lunch with Sarah" for r in today_rows)
        quick = cal_client.get("/api/quick-tasks").json()
        assert any(i["type"] == "event" and i["title"] == "Lunch with Sarah" for i in quick)

    def test_calendar_disconnected_empty(self, cal_client, monkeypatch):
        from app.services import google_oauth

        monkeypatch.setattr(google_oauth, "authorized_get", lambda *a, **k: None)
        resp = cal_client.get("/api/calendar/events")
        assert resp.status_code == 200
        assert resp.json() == []
