"""Wave 4 review strategies (roadmap W4-2 / GAP-02; architecture §5.4).

Behaviour under test, through the HTTP contract:

- four frozen presets with DeepTutor's desired-retention values;
- defaults that match pre-W4 behaviour (0.9 retention, scale 1.0, grade 5 -> 8 days);
- a bound strategy changes the FSRS interval and is stored on the schedule;
- binding scope resolves topic -> subject -> global;
- validation (retention 0.70-0.99, known preset, known scope);
- per-user ownership.

The scheduler is deterministic (``enable_fuzzing=False``), so orderings are exact.
Interval orderings are asserted, not exact day counts, so the test does not
depend on rounding.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from app.models import CurriculumSubject, RevisionSchedule, Topic, User

AUTH = "Authorization"

# DeepTutor presets (deeptutor/learning/review_strategy.py), adapted to Cortex ids.
PRESET_RETENTION = {
    "daily-long-term": 0.9,
    "exam-cramming": 0.95,
    "language": 0.9,
    "science": 0.85,
}
DEFAULT_RETENTION = 0.9
# Pre-W4 value for a first Easy review (test_kb_revision.py).
EASY_FIRST_INTERVAL = 8


def _need_column(model, name: str) -> None:
    assert hasattr(model, name), f"{model.__name__}.{name} is missing (Wave 4 column not implemented)"


def _signup(client, uname: str, email: str) -> dict:
    resp = client.post(
        "/api/auth/signup",
        json={"name": uname, "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return {AUTH: f"Bearer {resp.json()['token']}"}


def _uid(db, email: str) -> int:
    return db.query(User).filter(User.email == email).one().id


def _subject(db, name: str) -> CurriculumSubject:
    subject = CurriculumSubject(
        program_id=db.query(CurriculumSubject).first().program_id,
        name=name,
        code=name.replace(" ", "")[:8].upper(),
        semester=1,
    )
    db.add(subject)
    db.commit()
    return subject


def _topic(db, uid: int, subject_id: int, name: str) -> Topic:
    topic = Topic(
        user_id=uid,
        subject_id=subject_id,
        name=name,
        normalized_name=name.lower(),
        status="confirmed",
    )
    db.add(topic)
    db.commit()
    return topic


def _field(body: dict, key: str):
    """Additive fields may sit at the top level or inside ``schedule``."""
    if key in body:
        return body[key]
    return body["schedule"][key]


class TestPresets:
    def test_lists_four_presets_with_deeptutor_retention(self, client):
        resp = client.get("/api/kb/review/strategies")
        assert resp.status_code == 200, resp.text
        items = {item["id"]: item for item in resp.json()["items"]}
        assert set(items) == set(PRESET_RETENTION)
        for preset_id, retention in PRESET_RETENTION.items():
            item = items[preset_id]
            assert item["desired_retention"] == pytest.approx(retention)
            assert 0.70 <= item["desired_retention"] <= 0.99
            assert set(item["intervals"]) == {"memory", "concept", "procedure", "design"}
            for rounds in item["intervals"].values():
                assert rounds, "every knowledge type needs at least one interval round"
                assert all(isinstance(d, int) and d >= 0 for d in rounds)


class TestDefaults:
    def test_no_binding_reports_global_default(self, client):
        resp = client.get("/api/kb/review/strategy")
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["binding"] is None
        effective = body["effective"]
        assert effective["desired_retention"] == pytest.approx(DEFAULT_RETENTION)
        assert effective["interval_scale"] == pytest.approx(1.0)
        assert effective["source"] == "global"

    def test_unbound_review_keeps_pre_w4_interval(self, client, db_session):
        _need_column(RevisionSchedule, "desired_retention")
        email = "w4-default@test.com"
        h = _signup(client, "w4-default", email)
        subject = _subject(db_session, "W4 Default Subject")
        topic = _topic(db_session, _uid(db_session, email), subject.id, "Default topic")

        resp = client.post(f"/api/topics/{topic.id}/review", json={"grade": 5}, headers=h)
        assert resp.status_code == 200, resp.text
        assert resp.json()["schedule"]["interval_days"] == EASY_FIRST_INTERVAL

        schedule = db_session.query(RevisionSchedule).filter_by(topic_id=topic.id).one()
        assert schedule.desired_retention == pytest.approx(DEFAULT_RETENTION)
        assert schedule.interval_scale == pytest.approx(1.0)


class TestScheduling:
    def test_bound_strategy_changes_interval_and_is_stored(self, client, db_session):
        _need_column(RevisionSchedule, "strategy_preset")
        email = "w4-sched@test.com"
        h = _signup(client, "w4-sched", email)
        uid = _uid(db_session, email)
        subject = _subject(db_session, "W4 Sched Subject")
        exam_topic = _topic(db_session, uid, subject.id, "Exam topic")
        science_topic = _topic(db_session, uid, subject.id, "Science topic")

        for topic, preset in ((exam_topic, "exam-cramming"), (science_topic, "science")):
            resp = client.put(
                "/api/kb/review/strategy",
                json={"scope": "topic", "topic_id": topic.id, "preset": preset},
                headers=h,
            )
            assert resp.status_code == 200, resp.text

        exam = client.post(f"/api/topics/{exam_topic.id}/review", json={"grade": 5}, headers=h)
        science = client.post(f"/api/topics/{science_topic.id}/review", json={"grade": 5}, headers=h)
        assert exam.status_code == 200, exam.text
        assert science.status_code == 200, science.text

        # Higher desired retention means shorter intervals: exam < default < science.
        exam_interval = exam.json()["schedule"]["interval_days"]
        science_interval = science.json()["schedule"]["interval_days"]
        assert exam_interval < EASY_FIRST_INTERVAL < science_interval

        assert _field(exam.json(), "desired_retention") == pytest.approx(0.95)
        assert _field(exam.json(), "strategy_preset") == "exam-cramming"
        assert _field(exam.json(), "interval_scale") == pytest.approx(1.0)

        stored = db_session.query(RevisionSchedule).filter_by(topic_id=exam_topic.id).one()
        assert stored.desired_retention == pytest.approx(0.95)
        assert stored.strategy_preset == "exam-cramming"

    def test_due_queue_exposes_strategy_fields(self, client, db_session):
        _need_column(RevisionSchedule, "desired_retention")
        _need_column(RevisionSchedule, "strategy_preset")
        email = "w4-due@test.com"
        h = _signup(client, "w4-due", email)
        uid = _uid(db_session, email)
        subject = _subject(db_session, "W4 Due Subject")
        topic = _topic(db_session, uid, subject.id, "Due topic")
        overdue = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=1)
        db_session.add(RevisionSchedule(
            user_id=uid,
            topic_id=topic.id,
            interval_days=3,
            ease=2.5,
            repetitions=1,
            due_date=overdue,
            desired_retention=0.95,
            strategy_preset="exam-cramming",
            interval_scale=1.0,
        ))
        db_session.commit()

        resp = client.get("/api/reviews/due", headers=h)
        assert resp.status_code == 200, resp.text
        item = next(i for i in resp.json()["items"] if i["topic_id"] == topic.id)
        assert item["desired_retention"] == pytest.approx(0.95)
        assert item["strategy_preset"] == "exam-cramming"


class TestBindings:
    def test_repeat_put_updates_one_binding_row(self, client, db_session):
        from app.models.kb.review_strategy_binding import ReviewStrategyBinding

        email = "w4-bind@test.com"
        h = _signup(client, "w4-bind", email)
        uid = _uid(db_session, email)
        subject = _subject(db_session, "W4 Bind Subject")

        body = {"scope": "subject", "subject_id": subject.id}
        assert client.put("/api/kb/review/strategy", json={**body, "preset": "exam-cramming"}, headers=h).status_code == 200
        assert client.put("/api/kb/review/strategy", json={**body, "preset": "science"}, headers=h).status_code == 200

        rows = (
            db_session.query(ReviewStrategyBinding)
            .filter_by(user_id=uid, scope="subject", scope_id=subject.id)
            .all()
        )
        assert len(rows) == 1
        assert rows[0].preset == "science"

    def test_scope_resolution_is_topic_then_subject_then_global(self, client, db_session):
        email = "w4-scope@test.com"
        h = _signup(client, "w4-scope", email)
        uid = _uid(db_session, email)
        subject = _subject(db_session, "W4 Scope Subject")
        other_subject = _subject(db_session, "W4 Other Subject")
        t_bound = _topic(db_session, uid, subject.id, "Bound topic")
        t_inherits = _topic(db_session, uid, subject.id, "Inheriting topic")
        t_elsewhere = _topic(db_session, uid, other_subject.id, "Elsewhere topic")

        assert client.put(
            "/api/kb/review/strategy",
            json={"scope": "subject", "subject_id": subject.id, "preset": "exam-cramming"},
            headers=h,
        ).status_code == 200
        assert client.put(
            "/api/kb/review/strategy",
            json={"scope": "topic", "topic_id": t_bound.id, "preset": "science"},
            headers=h,
        ).status_code == 200

        def effective(params: dict) -> dict:
            resp = client.get("/api/kb/review/strategy", params=params, headers=h)
            assert resp.status_code == 200, resp.text
            return resp.json()["effective"]

        assert effective({"topic_id": t_bound.id})["preset"] == "science"
        assert effective({"topic_id": t_bound.id})["source"] == "binding"
        assert effective({"topic_id": t_inherits.id})["preset"] == "exam-cramming"
        assert effective({"subject_id": subject.id})["preset"] == "exam-cramming"
        fallback = effective({"topic_id": t_elsewhere.id})
        assert fallback["source"] == "global"
        assert fallback["desired_retention"] == pytest.approx(DEFAULT_RETENTION)

    @pytest.mark.parametrize(
        "payload",
        [
            {"scope": "subject", "preset": "exam-cramming", "desired_retention": 0.69},
            {"scope": "subject", "preset": "exam-cramming", "desired_retention": 1.0},
            {"scope": "subject", "preset": "no-such-preset"},
            {"scope": "course", "preset": "science"},
        ],
    )
    def test_put_rejects_invalid_bodies(self, client, db_session, payload):
        email = "w4-invalid@test.com"
        h = _signup(client, "w4-invalid", email)
        subject = _subject(db_session, "W4 Invalid Subject")
        resp = client.put(
            "/api/kb/review/strategy",
            json={**payload, "subject_id": subject.id},
            headers=h,
        )
        assert resp.status_code == 422, resp.text

    @pytest.mark.parametrize("retention", [0.70, 0.99])
    def test_retention_bounds_are_inclusive(self, client, db_session, retention):
        email = "w4-bounds@test.com"
        h = _signup(client, "w4-bounds", email)
        subject = _subject(db_session, "W4 Bounds Subject")
        resp = client.put(
            "/api/kb/review/strategy",
            json={"scope": "subject", "subject_id": subject.id,
                  "preset": "science", "desired_retention": retention},
            headers=h,
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["effective"]["desired_retention"] == pytest.approx(retention)


class TestOwnership:
    def test_other_user_cannot_bind_or_read_my_topic(self, client, db_session):
        owner_email = "w4-owner@test.com"
        owner_h = _signup(client, "w4-owner", owner_email)
        intruder_h = _signup(client, "w4-intruder", "w4-intruder@test.com")
        subject = _subject(db_session, "W4 Owned Subject")
        topic = _topic(db_session, _uid(db_session, owner_email), subject.id, "Mine")

        put = client.put(
            "/api/kb/review/strategy",
            json={"scope": "topic", "topic_id": topic.id, "preset": "science"},
            headers=intruder_h,
        )
        assert put.status_code == 404, put.text
        get = client.get("/api/kb/review/strategy", params={"topic_id": topic.id}, headers=intruder_h)
        assert get.status_code == 404, get.text
        # The owner still sees their own topic.
        assert client.get("/api/kb/review/strategy", params={"topic_id": topic.id}, headers=owner_h).status_code == 200

    def test_my_binding_does_not_leak_to_another_user(self, client, db_session):
        owner_h = _signup(client, "w4-leak-owner", "w4-leak-owner@test.com")
        other_h = _signup(client, "w4-leak-other", "w4-leak-other@test.com")
        subject = _subject(db_session, "W4 Leak Subject")
        assert client.put(
            "/api/kb/review/strategy",
            json={"scope": "subject", "subject_id": subject.id, "preset": "exam-cramming"},
            headers=owner_h,
        ).status_code == 200

        resp = client.get("/api/kb/review/strategy", params={"subject_id": subject.id}, headers=other_h)
        assert resp.status_code == 200, resp.text
        assert resp.json()["binding"] is None
        assert resp.json()["effective"]["source"] == "global"
