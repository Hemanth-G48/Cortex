"""Learning-journal tests: review history, owner edits, ``learned`` notes.

Builds on DayReview (no second journal table): the student reads past
daily reviews, corrects them, and notes what they learned. Re-running the
evening review must never overwrite owner edits or lose ``learned``.

Pattern mirrors ``test_day_plan.py``: fresh signed-up users, ``ai_client``
monkeypatched off/controlled, fixed future dates.
"""

from __future__ import annotations

from datetime import date, timedelta

from sqlalchemy import create_engine, text
from sqlalchemy.pool import StaticPool

from app.models import DailyScheduleItem, User
from app.models.day_review import DayReview

AUTH = "Authorization"
JOURNAL_DATE = date(2027, 3, 15)  # a Monday, safely in the future


def _signup(client, uname="lj-user", email="lj@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={
            "name": "LJ User",
            "username": uname,
            "email": email,
            "password": "pass123",
            "role": "student",
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _auth(token):
    return {AUTH: f"Bearer {token}"}


def _uid(db, uname="lj-user") -> int:
    user = db.query(User).filter(User.username == uname).first()
    assert user is not None
    return user.id


def _no_ai(monkeypatch):
    from app.services import ai_client

    monkeypatch.setattr(ai_client, "ai_available", lambda: False)


def _add_review(db, uid, day, summary="s", next_focus="f", learned="", edited=False):
    row = DayReview(
        user_id=uid,
        date=day,
        summary=summary,
        next_focus=next_focus,
        learned=learned,
        edited=edited,
        ai_used=False,
    )
    db.add(row)
    db.flush()
    return row


# ---------------------------------------------------------------------------
# 1. History: newest first, limit applies, only the caller's rows
# ---------------------------------------------------------------------------


def test_reviews_history_newest_first_and_limit(client, db_session):
    token = _signup(client)
    uid = _uid(db_session)
    for i in range(5):
        _add_review(db_session, uid, JOURNAL_DATE - timedelta(days=i), summary=f"s{i}")

    resp = client.get("/api/day/reviews?limit=3", headers=_auth(token))
    assert resp.status_code == 200, resp.text
    dates = [r["date"] for r in resp.json()]
    assert dates == [
        JOURNAL_DATE.isoformat(),
        (JOURNAL_DATE - timedelta(days=1)).isoformat(),
        (JOURNAL_DATE - timedelta(days=2)).isoformat(),
    ]
    # New fields ride along, NULL-safe.
    first = resp.json()[0]
    assert first["learned"] == ""
    assert first["edited"] is False

    # Default limit (14) returns everything seeded here.
    all_resp = client.get("/api/day/reviews", headers=_auth(token))
    assert all_resp.status_code == 200, all_resp.text
    assert len(all_resp.json()) == 5


def test_reviews_limit_validation(client, db_session):
    token = _signup(client)
    assert client.get("/api/day/reviews?limit=0", headers=_auth(token)).status_code == 422
    assert client.get("/api/day/reviews?limit=61", headers=_auth(token)).status_code == 422


def test_reviews_only_own_rows(client, db_session):
    token_a = _signup(client, uname="lj-a", email="lja@test.com")
    uid_a = _uid(db_session, "lj-a")
    token_b = _signup(client, uname="lj-b", email="ljb@test.com")
    uid_b = _uid(db_session, "lj-b")
    _add_review(db_session, uid_a, JOURNAL_DATE, summary="A summary")
    _add_review(db_session, uid_b, JOURNAL_DATE, summary="B summary")

    resp = client.get("/api/day/reviews", headers=_auth(token_a))
    assert resp.status_code == 200, resp.text
    summaries = [r["summary"] for r in resp.json()]
    assert summaries == ["A summary"]


# ---------------------------------------------------------------------------
# 2. PUT edit: creates the row when missing; sets edited only for
#    summary/next_focus edits; learned-only edits stay unedited
# ---------------------------------------------------------------------------


def test_put_creates_row_when_missing(client, db_session):
    token = _signup(client)
    uid = _uid(db_session)

    resp = client.put(
        f"/api/day/review?date={JOURNAL_DATE.isoformat()}",
        json={"next_focus": "Owner focus", "learned": "Streams are lazy"},
        headers=_auth(token),
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["date"] == JOURNAL_DATE.isoformat()
    assert body["next_focus"] == "Owner focus"
    assert body["learned"] == "Streams are lazy"
    assert body["summary"] == ""
    # next_focus was sent → edited.
    assert body["edited"] is True

    row = (
        db_session.query(DayReview)
        .filter(DayReview.user_id == uid, DayReview.date == JOURNAL_DATE)
        .first()
    )
    assert row is not None


def test_put_learned_only_does_not_set_edited(client, db_session):
    token = _signup(client)
    uid = _uid(db_session)
    _add_review(db_session, uid, JOURNAL_DATE, summary="auto", next_focus="auto focus")

    resp = client.put(
        f"/api/day/review?date={JOURNAL_DATE.isoformat()}",
        json={"learned": "Only this note"},
        headers=_auth(token),
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["learned"] == "Only this note"
    assert body["summary"] == "auto"
    assert body["next_focus"] == "auto focus"
    assert body["edited"] is False


def test_put_summary_edit_sets_edited_and_keeps_other_fields(client, db_session):
    token = _signup(client)
    uid = _uid(db_session)
    _add_review(
        db_session,
        uid,
        JOURNAL_DATE,
        summary="auto summary",
        next_focus="auto focus",
        learned="keep me",
    )

    resp = client.put(
        f"/api/day/review?date={JOURNAL_DATE.isoformat()}",
        json={"summary": "Corrected summary"},
        headers=_auth(token),
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["summary"] == "Corrected summary"
    assert body["next_focus"] == "auto focus"
    assert body["learned"] == "keep me"
    assert body["edited"] is True


def test_put_validation_limits(client, db_session):
    token = _signup(client)
    url = f"/api/day/review?date={JOURNAL_DATE.isoformat()}"
    assert (
        client.put(url, json={"summary": "x" * 801}, headers=_auth(token)).status_code
        == 422
    )
    assert (
        client.put(url, json={"next_focus": "x" * 401}, headers=_auth(token)).status_code
        == 422
    )
    assert (
        client.put(url, json={"learned": "x" * 801}, headers=_auth(token)).status_code
        == 422
    )


# ---------------------------------------------------------------------------
# 3. Re-review: owner edits win, learned is never lost; a learned-only
#    edit does not block the model from filling the summary
# ---------------------------------------------------------------------------


def test_rereview_keeps_edits_and_learned(client, db_session, monkeypatch):
    _no_ai(monkeypatch)
    token = _signup(client)
    uid = _uid(db_session)
    db_session.add(
        DailyScheduleItem(
            user_id=uid,
            date=JOURNAL_DATE,
            time_range="08:00-09:00",
            activity="LJ Auto Block",
            category="Study Time",
            done=False,
        )
    )
    db_session.flush()

    # Owner corrects the review and adds a learned note.
    put = client.put(
        f"/api/day/review?date={JOURNAL_DATE.isoformat()}",
        json={
            "summary": "Owner corrected summary",
            "next_focus": "Owner next focus",
            "learned": "What stuck today",
        },
        headers=_auth(token),
    )
    assert put.status_code == 200, put.text

    calls = {"n": 0}

    def counting_available():
        calls["n"] += 1
        return True

    def exploding_generate(prompt, **kwargs):
        raise AssertionError("model must not be called for an edited review")

    from app.services import ai_client

    monkeypatch.setattr(ai_client, "ai_available", counting_available)
    monkeypatch.setattr(ai_client, "generate_json", exploding_generate)

    resp = client.post(
        f"/api/day/review?date={JOURNAL_DATE.isoformat()}", headers=_auth(token)
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["summary"] == "Owner corrected summary"
    assert body["next_focus"] == "Owner next focus"
    assert body["learned"] == "What stuck today"
    assert body["edited"] is True
    assert calls["n"] == 0, "edited rows return before any model/budget check"

    row = (
        db_session.query(DayReview)
        .filter(DayReview.user_id == uid, DayReview.date == JOURNAL_DATE)
        .first()
    )
    assert row.summary == "Owner corrected summary"
    assert row.next_focus == "Owner next focus"
    assert row.learned == "What stuck today"


def test_learned_only_edit_still_lets_review_fill_summary(client, db_session, monkeypatch):
    _no_ai(monkeypatch)
    token = _signup(client)
    uid = _uid(db_session)
    db_session.add(
        DailyScheduleItem(
            user_id=uid,
            date=JOURNAL_DATE,
            time_range="08:00-09:00",
            activity="LJ Done Block",
            category="Study Time",
            done=True,
        )
    )
    db_session.flush()

    put = client.put(
        f"/api/day/review?date={JOURNAL_DATE.isoformat()}",
        json={"learned": "Note before any review"},
        headers=_auth(token),
    )
    assert put.status_code == 200, put.text
    assert put.json()["edited"] is False

    resp = client.post(
        f"/api/day/review?date={JOURNAL_DATE.isoformat()}", headers=_auth(token)
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert "1 of 1" in body["summary"]  # rule-based fill still happened
    assert body["learned"] == "Note before any review"  # ...and note survived
    assert body["edited"] is False


def test_review_payload_includes_learned_and_edited(client, db_session, monkeypatch):
    _no_ai(monkeypatch)
    token = _signup(client)
    uid = _uid(db_session)
    _add_review(db_session, uid, JOURNAL_DATE, summary="s", next_focus="f", learned="L")

    resp = client.post(
        f"/api/day/review?date={JOURNAL_DATE.isoformat()}", headers=_auth(token)
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["learned"] == "L"
    assert body["edited"] is False


# ---------------------------------------------------------------------------
# 4. The edited next focus is what tomorrow's plan uses (carry-over)
# ---------------------------------------------------------------------------


def test_plan_sees_edited_next_focus(client, db_session, monkeypatch):
    _no_ai(monkeypatch)
    token = _signup(client)
    uid = _uid(db_session)
    _add_review(
        db_session,
        uid,
        JOURNAL_DATE,
        summary="auto",
        next_focus="Auto focus",
        edited=False,
    )
    put = client.put(
        f"/api/day/review?date={JOURNAL_DATE.isoformat()}",
        json={"next_focus": "Edited focus wins"},
        headers=_auth(token),
    )
    assert put.status_code == 200, put.text

    next_day = JOURNAL_DATE + timedelta(days=1)
    today_resp = client.get(
        f"/api/kb/today?date={next_day.isoformat()}", headers=_auth(token)
    )
    assert today_resp.status_code == 200, today_resp.text
    assert today_resp.json()["carry_over"] == "Edited focus wins"

    # And through the service that feeds the planner prompt.
    from app.services.day_plan import _latest_next_focus

    assert _latest_next_focus(db_session, uid, next_day) == "Edited focus wins"


# ---------------------------------------------------------------------------
# 5. Migration: a legacy day_reviews table (no learned/edited) gains both
#    columns from migrate_schema, following test_kb_models' legacy pattern
# ---------------------------------------------------------------------------


def test_day_reviews_migration_adds_learned_and_edited(monkeypatch):
    import app.database as database

    legacy = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    with legacy.begin() as conn:
        # Stub tables for every other registered migration (PRAGMA on a
        # missing table returns empty, so migrate_schema would skip them
        # anyway — stubs keep the pattern identical to test_kb_models).
        for table in database.COLUMN_MIGRATIONS:
            if table == "day_reviews":
                continue
            conn.execute(text(f"CREATE TABLE {table} (id INTEGER PRIMARY KEY)"))
        # The real pre-feature table: every model column except
        # learned/edited.
        conn.execute(
            text(
                "CREATE TABLE day_reviews ("
                "id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, "
                "date DATE NOT NULL, summary TEXT, next_focus VARCHAR(500), "
                "ai_used BOOLEAN DEFAULT 0, created_at DATETIME)"
            )
        )
        conn.execute(
            text(
                "INSERT INTO day_reviews (user_id, date, summary, next_focus) "
                "VALUES (1, '2027-03-15', 'legacy summary', 'legacy focus')"
            )
        )

    monkeypatch.setattr(database, "engine", legacy)
    database.migrate_schema()

    with legacy.connect() as conn:
        cols = {
            row[1]
            for row in conn.execute(text("PRAGMA table_info(day_reviews)")).fetchall()
        }
    assert "learned" in cols
    assert "edited" in cols

    # Exactly one registry entry for the table.
    entries = [k for k in database.COLUMN_MIGRATIONS if k == "day_reviews"]
    assert len(entries) == 1

    # The legacy row now loads through the ORM without OperationalError,
    # and NULL-able new columns read back as "" / False via the model.
    from sqlalchemy.orm import sessionmaker

    LegacySession = sessionmaker(bind=legacy)
    session = LegacySession()
    row = session.query(DayReview).filter_by(user_id=1).first()
    assert row is not None
    assert row.summary == "legacy summary"
    assert (row.learned or "") == ""
    assert bool(row.edited) is False
    session.close()

    # Idempotent.
    database.migrate_schema()
    with legacy.connect() as conn:
        count = conn.execute(text("SELECT COUNT(*) FROM day_reviews")).fetchone()[0]
    assert count == 1
