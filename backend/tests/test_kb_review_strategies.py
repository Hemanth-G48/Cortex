"""GAP-02 — objective-level review strategies and desired retention.

Presets and bounds, the 0.70-0.99 retention validation, scope resolution
(topic -> subject -> default), the FSRS scheduler receiving the desired
retention, max-interval scaling, binding persistence and ownership, and the
rule that a binding applies from the next review (the schedule keeps the
snapshot it was last reviewed under).
"""
from __future__ import annotations

import pytest

from app.models import CurriculumSubject, RevisionSchedule, Topic, User
from app.services import srs
from app.services.kb import review_strategies as rs
from app.services.kb import revision as revision_service

AUTH = "Authorization"


def _auth(token):
    return {AUTH: f"Bearer {token}"}


def _signup(client, uname, email):
    resp = client.post(
        "/api/auth/signup",
        json={"name": uname, "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _uid(db, email):
    return db.query(User).filter(User.email == email).one().id


def _subject(db, name="Physics"):
    base = db.query(CurriculumSubject).first()
    subject = CurriculumSubject(
        program_id=base.program_id, name=name, code=name[:4].upper(), semester=1,
    )
    db.add(subject)
    db.commit()
    return subject


def _topic(db, uid, subject_id, name="Kinematics"):
    topic = Topic(
        user_id=uid, subject_id=subject_id, name=name,
        normalized_name=name.lower(), status="confirmed",
    )
    db.add(topic)
    db.commit()
    return topic


# ---------------------------------------------------------------------------
# Presets, bounds and arithmetic (pure)
# ---------------------------------------------------------------------------


def test_presets_and_default():
    assert set(rs.PRESETS) == {"daily-long-term", "exam-cramming", "language", "science"}
    assert rs.DEFAULT_PRESET == "daily-long-term"
    default = rs.PRESETS["daily-long-term"]
    # The default must reproduce the pre-GAP-02 behaviour exactly.
    assert default["desired_retention"] == 0.9
    assert default["interval_scale"] == 1.0


def test_every_preset_is_within_bounds():
    for pid, preset in rs.PRESETS.items():
        assert rs.RETENTION_MIN <= preset["desired_retention"] <= rs.RETENTION_MAX, pid
        assert rs.INTERVAL_SCALE_MIN <= preset["interval_scale"] <= rs.INTERVAL_SCALE_MAX, pid


def test_exam_cramming_is_denser_and_science_is_longer():
    assert rs.PRESETS["exam-cramming"]["desired_retention"] > rs.PRESETS["daily-long-term"]["desired_retention"]
    assert rs.PRESETS["science"]["desired_retention"] < rs.PRESETS["daily-long-term"]["desired_retention"]
    # Presets shape timing through retention; interval_scale stays 1.0 unless a binding changes it.
    assert all(p["interval_scale"] == 1.0 for p in rs.PRESETS.values())
    assert set(rs.PRESETS["exam-cramming"]["intervals"]) == {"memory", "concept", "procedure", "design"}


@pytest.mark.parametrize("value", [0.7, 0.9, 0.99])
def test_retention_accepts_bounds(value):
    assert rs.validate_retention(value) == value


@pytest.mark.parametrize("value", [0.69, 0.995, 1.0, 0.0])
def test_retention_rejects_out_of_range(value):
    with pytest.raises(ValueError):
        rs.validate_retention(value)


def test_interval_scale_is_bounded():
    assert rs.validate_scale(1.0) == 1.0
    with pytest.raises(ValueError):
        rs.validate_scale(0.0)
    with pytest.raises(ValueError):
        rs.validate_scale(3.5)


def test_max_interval_scaling():
    assert rs.max_interval_days(365, 1.0) == 365
    assert rs.max_interval_days(365, 0.25) == 91
    assert rs.max_interval_days(1, 0.1) == 1  # never below one day


def test_scheduler_receives_desired_retention():
    assert srs.make_scheduler(365, desired_retention=0.95).desired_retention == 0.95
    # Default keeps the library default, so unbound topics schedule exactly as before.
    assert srs.make_scheduler(365).desired_retention == 0.9


# ---------------------------------------------------------------------------
# Scope resolution and persistence
# ---------------------------------------------------------------------------


def test_resolution_falls_back_to_default_then_subject_then_topic(db_session):
    uid = _user(db_session)
    sub = _subject(db_session)
    topic = _topic(db_session, uid, sub.id)

    assert rs.resolve_strategy(db_session, uid, topic)["source"] == "global"

    rs.set_binding(db_session, uid, "subject", sub.id, preset="science")
    eff = rs.resolve_strategy(db_session, uid, topic)
    assert eff["source"] == "binding" and eff["preset"] == "science"

    rs.set_binding(db_session, uid, "topic", topic.id, preset="exam-cramming")
    eff = rs.resolve_strategy(db_session, uid, topic)
    assert eff["source"] == "binding" and eff["preset"] == "exam-cramming"
    assert eff["desired_retention"] == 0.95
    assert eff["interval_scale"] == 1.0


def test_set_binding_is_idempotent_and_updates_values(db_session):
    from app.models import ReviewStrategyBinding

    uid = _user(db_session)
    sub = _subject(db_session)
    rs.set_binding(db_session, uid, "subject", sub.id, preset="language")
    rs.set_binding(db_session, uid, "subject", sub.id, preset="language", desired_retention=0.92)

    rows = db_session.query(ReviewStrategyBinding).filter_by(user_id=uid, scope="subject", scope_id=sub.id).all()
    assert len(rows) == 1
    assert rows[0].preset == "language"
    assert rows[0].desired_retention == 0.92


def test_set_binding_rejects_bad_input(db_session):
    uid = _user(db_session)
    sub = _subject(db_session)
    with pytest.raises(ValueError):
        rs.set_binding(db_session, uid, "subject", sub.id, preset="nonsense")
    with pytest.raises(ValueError):
        rs.set_binding(db_session, uid, "subject", sub.id, preset="science", desired_retention=0.5)
    with pytest.raises(ValueError):
        rs.set_binding(db_session, uid, "planet", sub.id, preset="science")


# ---------------------------------------------------------------------------
# apply_review uses the effective binding
# ---------------------------------------------------------------------------


def test_default_review_records_default_strategy(db_session):
    uid = _user(db_session)
    topic = _topic(db_session, uid, _subject(db_session).id)
    schedule = revision_service.apply_review(db_session, uid, topic, 4)
    assert schedule.desired_retention == 0.9
    assert schedule.interval_scale == 1.0
    assert schedule.strategy_preset == "daily-long-term"


def test_bound_review_schedules_shorter_and_stores_snapshot(db_session):
    uid = _user(db_session)
    sub = _subject(db_session)
    bound = _topic(db_session, uid, sub.id, name="Bound")
    plain = _topic(db_session, uid, sub.id, name="Plain")
    rs.set_binding(db_session, uid, "topic", bound.id, preset="exam-cramming")

    bound_schedule = plain_schedule = None
    for _ in range(10):
        bound_schedule = revision_service.apply_review(db_session, uid, bound, 5)
        plain_schedule = revision_service.apply_review(db_session, uid, plain, 5)
    # Higher desired retention means FSRS asks for review sooner.
    assert bound_schedule.interval_days < plain_schedule.interval_days
    assert bound_schedule.strategy_preset == "exam-cramming"
    assert bound_schedule.desired_retention == 0.95
    assert plain_schedule.desired_retention == 0.9


def test_binding_applies_from_the_next_review(db_session):
    uid = _user(db_session)
    topic = _topic(db_session, uid, _subject(db_session).id)
    rs.set_binding(db_session, uid, "topic", topic.id, preset="exam-cramming")
    revision_service.apply_review(db_session, uid, topic, 4)

    rs.set_binding(db_session, uid, "topic", topic.id, preset="daily-long-term")
    schedule = db_session.query(RevisionSchedule).filter_by(topic_id=topic.id).one()
    assert schedule.strategy_preset == "exam-cramming"  # snapshot until the next review

    revision_service.apply_review(db_session, uid, topic, 4)
    assert schedule.strategy_preset == "daily-long-term"


def test_due_reviews_expose_strategy_fields(db_session):
    uid = _user(db_session)
    topic = _topic(db_session, uid, _subject(db_session).id)
    rs.set_binding(db_session, uid, "topic", topic.id, preset="science")
    revision_service.apply_review(db_session, uid, topic, 4)
    from datetime import datetime, timedelta

    row = revision_service.due_reviews(db_session, uid, on=datetime.utcnow() + timedelta(days=400))[0]
    assert row["strategy_preset"] == "science"
    assert row["desired_retention"] == 0.85
    assert row["interval_scale"] == 1.0


def _user(db):
    user = User(name="rs", username=f"rs{db.query(User).count()}", email=f"rs{db.query(User).count()}@t.com",
                password_hash="x", role="student")
    db.add(user)
    db.commit()
    return user.id


# ---------------------------------------------------------------------------
# API: list, read, save, ownership, validation
# ---------------------------------------------------------------------------


class TestReviewStrategyApi:
    def test_lists_presets_and_bounds(self, client):
        token = _signup(client, "rsa1", "rsa1@t.com")
        body = client.get("/api/kb/review/strategies", headers=_auth(token)).json()
        ids = [p["id"] for p in body["items"]]
        assert set(ids) == {"daily-long-term", "exam-cramming", "language", "science"}
        assert body["default"] == "daily-long-term"
        assert body["bounds"]["desired_retention"] == [0.7, 0.99]

    def test_save_and_read_subject_strategy(self, client, db_session):
        token = _signup(client, "rsa2", "rsa2@t.com")
        uid = _uid(db_session, "rsa2@t.com")
        sub = _subject(db_session, "Chemistry")
        _topic(db_session, uid, sub.id)

        put = client.put(
            "/api/kb/review/strategy",
            json={"scope": "subject", "subject_id": sub.id, "preset": "language"},
            headers=_auth(token),
        )
        assert put.status_code == 200, put.text
        assert put.json()["effective"]["preset"] == "language"

        got = client.get(f"/api/kb/review/strategy?subject_id={sub.id}", headers=_auth(token)).json()
        assert got["binding"]["preset"] == "language"
        assert got["effective"]["source"] == "binding"

    def test_saving_on_another_users_topic_is_404(self, client, db_session):
        token = _signup(client, "rsa3", "rsa3@t.com")
        _signup(client, "rsa4", "rsa4@t.com")
        other = _uid(db_session, "rsa4@t.com")
        topic = _topic(db_session, other, _subject(db_session, "Biology").id)

        resp = client.put(
            "/api/kb/review/strategy",
            json={"scope": "topic", "topic_id": topic.id, "preset": "science"},
            headers=_auth(token),
        )
        assert resp.status_code == 404

    def test_unknown_preset_and_bad_retention_are_422(self, client, db_session):
        token = _signup(client, "rsa5", "rsa5@t.com")
        uid = _uid(db_session, "rsa5@t.com")
        topic = _topic(db_session, uid, _subject(db_session, "History").id)

        bad_preset = client.put(
            "/api/kb/review/strategy",
            json={"scope": "topic", "topic_id": topic.id, "preset": "nonsense"},
            headers=_auth(token),
        )
        assert bad_preset.status_code == 422

        bad_retention = client.put(
            "/api/kb/review/strategy",
            json={"scope": "topic", "topic_id": topic.id, "preset": "science", "desired_retention": 0.5},
            headers=_auth(token),
        )
        assert bad_retention.status_code == 422
