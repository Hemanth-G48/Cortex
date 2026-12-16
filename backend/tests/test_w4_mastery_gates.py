"""Wave 4 mastery gates (roadmap W4-1 / GAP-01; architecture §5.4).

Behaviour under test, through the HTTP contract:

- quantitative gate (0.9) for memory and procedure topics; qualitative gate for
  concept and design topics, which accuracy alone cannot clear;
- too little evidence never clears a gate; study time is not evidence;
- a manual override (master / defer / reopen) is validated, visible and reversible;
- prerequisites are gate-aware: a prerequisite with a passing score but an open
  gate still blocks its dependent topic;
- every route is user-scoped (404 across users).

Seeded evidence is ``LearningEvent`` rows (``quiz`` = observed correctness,
``study``/``session`` = activity). Assertions avoid exact mastery scores.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from app.models import CurriculumSubject, LearningEvent, Topic, TopicDependency, User

AUTH = "Authorization"
GATE_THRESHOLD = 0.9  # DeepTutor QUANTITATIVE_GATE for memory/procedure.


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


def _topic(db, uid: int, subject_id: int, name: str, knowledge_type: str | None = None) -> Topic:
    topic = Topic(
        user_id=uid,
        subject_id=subject_id,
        name=name,
        normalized_name=name.lower(),
        status="confirmed",
    )
    db.add(topic)
    db.commit()
    if knowledge_type is not None:
        assert hasattr(Topic, "knowledge_type"), "Topic.knowledge_type is missing (Wave 4 column not implemented)"
        topic.knowledge_type = knowledge_type
        db.commit()
    return topic


def _events(db, uid: int, topic_id: int, values: list[float], kind: str = "quiz", spread_days: int = 4) -> None:
    """Append events, spread across ``spread_days`` so evidence covers several days."""
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    for i, value in enumerate(values):
        db.add(LearningEvent(
            user_id=uid,
            topic_id=topic_id,
            event_type=kind,
            value=value,
            created_at=now - timedelta(days=i % spread_days),
        ))
    db.commit()


def _overview(client, h: dict, **params) -> dict:
    resp = client.get("/api/kb/mastery/overview", params=params, headers=h)
    assert resp.status_code == 200, resp.text
    return {item["topic_id"]: item for item in resp.json()["items"]}


def _next_action_ids(client, h: dict, subject_id: int) -> set[int]:
    resp = client.get(
        "/api/subjects-ai/next-action",
        params={"subject_id": subject_id, "limit": 10},
        headers=h,
    )
    assert resp.status_code == 200, resp.text
    return {item["topic_id"] for item in resp.json()["items"]}


class TestGateThresholds:
    def test_memory_and_procedure_gates_use_0_9_threshold(self, client, db_session):
        email = "w4-gate-thr@test.com"
        h = _signup(client, "w4-gate-thr", email)
        uid = _uid(db_session, email)
        subject = _subject(db_session, "W4 Thr Subject")
        memory = _topic(db_session, uid, subject.id, "Memory topic", "memory")
        procedure = _topic(db_session, uid, subject.id, "Procedure topic", "procedure")

        items = _overview(client, h, subject_id=subject.id)
        assert items[memory.id]["gate"]["threshold"] == pytest.approx(GATE_THRESHOLD)
        assert items[procedure.id]["gate"]["threshold"] == pytest.approx(GATE_THRESHOLD)

    def test_concept_gate_is_qualitative_and_not_cleared_by_accuracy(self, client, db_session):
        email = "w4-gate-qual@test.com"
        h = _signup(client, "w4-gate-qual", email)
        uid = _uid(db_session, email)
        subject = _subject(db_session, "W4 Qual Subject")
        concept = _topic(db_session, uid, subject.id, "Concept topic", "concept")
        _events(db_session, uid, concept.id, [1.0] * 12)

        items = _overview(client, h, subject_id=subject.id)
        assert items[concept.id]["gate"]["cleared"] is False

    def test_memory_gate_stays_closed_below_threshold(self, client, db_session):
        email = "w4-gate-low@test.com"
        h = _signup(client, "w4-gate-low", email)
        uid = _uid(db_session, email)
        subject = _subject(db_session, "W4 Low Subject")
        memory = _topic(db_session, uid, subject.id, "Low memory", "memory")
        _events(db_session, uid, memory.id, [0.5] * 12)

        items = _overview(client, h, subject_id=subject.id)
        assert items[memory.id]["gate"]["cleared"] is False

    def test_memory_gate_clears_with_sustained_correct_evidence(self, client, db_session):
        email = "w4-gate-ok@test.com"
        h = _signup(client, "w4-gate-ok", email)
        uid = _uid(db_session, email)
        subject = _subject(db_session, "W4 Ok Subject")
        memory = _topic(db_session, uid, subject.id, "Sustained memory", "memory")
        _events(db_session, uid, memory.id, [1.0] * 12, spread_days=4)

        item = _overview(client, h, subject_id=subject.id)[memory.id]
        assert item["gate"]["cleared"] is True
        assert item["stage"] == "completed"

    def test_untyped_topic_defaults_to_concept(self, client, db_session):
        email = "w4-gate-default@test.com"
        h = _signup(client, "w4-gate-default", email)
        uid = _uid(db_session, email)
        subject = _subject(db_session, "W4 Default Type Subject")
        topic = _topic(db_session, uid, subject.id, "Untyped topic")

        assert _overview(client, h, subject_id=subject.id)[topic.id]["knowledge_type"] == "concept"


class TestEvidencePolicy:
    def test_one_correct_answer_is_not_mastery(self, client, db_session):
        email = "w4-one@test.com"
        h = _signup(client, "w4-one", email)
        uid = _uid(db_session, email)
        subject = _subject(db_session, "W4 One Subject")
        memory = _topic(db_session, uid, subject.id, "One answer", "memory")
        _events(db_session, uid, memory.id, [1.0])

        item = _overview(client, h, subject_id=subject.id)[memory.id]
        assert item["gate"]["cleared"] is False
        assert item["gate"]["missing"], "an open gate must say what evidence is missing"

    def test_no_evidence_is_not_mastered(self, client, db_session):
        email = "w4-none@test.com"
        h = _signup(client, "w4-none", email)
        uid = _uid(db_session, email)
        subject = _subject(db_session, "W4 None Subject")
        memory = _topic(db_session, uid, subject.id, "Untouched", "memory")

        item = _overview(client, h, subject_id=subject.id)[memory.id]
        assert item["evidence_count"] == 0
        assert item["gate"]["cleared"] is False

    def test_study_time_is_not_evidence(self, client, db_session):
        email = "w4-activity@test.com"
        h = _signup(client, "w4-activity", email)
        uid = _uid(db_session, email)
        subject = _subject(db_session, "W4 Activity Subject")
        memory = _topic(db_session, uid, subject.id, "Studied a lot", "memory")
        _events(db_session, uid, memory.id, [60.0] * 40, kind="study")
        _events(db_session, uid, memory.id, [30.0] * 20, kind="session")

        item = _overview(client, h, subject_id=subject.id)[memory.id]
        assert item["gate"]["cleared"] is False


class TestOverride:
    def test_master_override_closes_gate_until_removed(self, client, db_session):
        email = "w4-override@test.com"
        h = _signup(client, "w4-override", email)
        uid = _uid(db_session, email)
        subject = _subject(db_session, "W4 Override Subject")
        memory = _topic(db_session, uid, subject.id, "Override me", "memory")

        resp = client.post(
            f"/api/kb/mastery/topics/{memory.id}/override",
            json={"action": "master", "reason": "Covered in class"},
            headers=h,
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["ok"] is True
        assert resp.json()["stage"] == "completed"

        item = _overview(client, h, subject_id=subject.id)[memory.id]
        assert item["gate"]["cleared"] is True
        assert item["override"]["action"] == "master"

        resp = client.delete(f"/api/kb/mastery/topics/{memory.id}/override", headers=h)
        assert resp.status_code == 200, resp.text

        item = _overview(client, h, subject_id=subject.id)[memory.id]
        assert item["override"] is None
        assert item["gate"]["cleared"] is False

    @pytest.mark.parametrize(
        "body",
        [
            {"action": "delete", "reason": "nope"},
            {"reason": "missing action"},
            {"action": "master", "reason": ""},
            {"action": "master", "reason": "x" * 501},
            {"action": "defer", "reason": "later", "defer_until": "10/01/2027"},
        ],
    )
    def test_override_rejects_invalid_bodies(self, client, db_session, body):
        email = "w4-override-bad@test.com"
        h = _signup(client, "w4-override-bad", email)
        uid = _uid(db_session, email)
        subject = _subject(db_session, "W4 Bad Override Subject")
        memory = _topic(db_session, uid, subject.id, "Bad body", "memory")

        resp = client.post(f"/api/kb/mastery/topics/{memory.id}/override", json=body, headers=h)
        assert resp.status_code == 422, resp.text

    def test_defer_removes_topic_from_next_action_until_date(self, client, db_session):
        email = "w4-defer@test.com"
        h = _signup(client, "w4-defer", email)
        uid = _uid(db_session, email)
        subject = _subject(db_session, "W4 Defer Subject")
        deferred = _topic(db_session, uid, subject.id, "Deferred", "memory")
        active = _topic(db_session, uid, subject.id, "Active", "memory")

        resp = client.post(
            f"/api/kb/mastery/topics/{deferred.id}/override",
            json={"action": "defer", "reason": "Exam is in January", "defer_until": "2027-01-10"},
            headers=h,
        )
        assert resp.status_code == 200, resp.text

        override = _overview(client, h, subject_id=subject.id)[deferred.id]["override"]
        assert override["action"] == "defer"
        assert override["defer_until"] == "2027-01-10"

        ids = _next_action_ids(client, h, subject.id)
        assert deferred.id not in ids
        assert active.id in ids


class TestPrerequisiteGate:
    def test_passing_score_with_open_gate_still_blocks_dependent(self, client, db_session):
        email = "w4-prereq@test.com"
        h = _signup(client, "w4-prereq", email)
        uid = _uid(db_session, email)
        subject = _subject(db_session, "W4 Prereq Subject")
        prereq = _topic(db_session, uid, subject.id, "Prerequisite", "memory")
        dependent = _topic(db_session, uid, subject.id, "Dependent", "memory")
        db_session.add(TopicDependency(
            user_id=uid,
            subject_id=subject.id,
            prereq_topic_id=prereq.id,
            postreq_topic_id=dependent.id,
            provenance="manual",
        ))
        db_session.commit()
        # Two correct answers: the score clears the old 0.4 readiness bar, but the gate is open.
        _events(db_session, uid, prereq.id, [1.0, 1.0])

        items = _overview(client, h, subject_id=subject.id)
        assert items[prereq.id]["mastery_score"] >= 0.4
        assert items[prereq.id]["gate"]["cleared"] is False

        assert dependent.id not in _next_action_ids(client, h, subject.id)

    def test_dependent_unlocks_once_prerequisite_gate_clears(self, client, db_session):
        email = "w4-unlock@test.com"
        h = _signup(client, "w4-unlock", email)
        uid = _uid(db_session, email)
        subject = _subject(db_session, "W4 Unlock Subject")
        prereq = _topic(db_session, uid, subject.id, "Prerequisite", "memory")
        dependent = _topic(db_session, uid, subject.id, "Dependent", "memory")
        db_session.add(TopicDependency(
            user_id=uid,
            subject_id=subject.id,
            prereq_topic_id=prereq.id,
            postreq_topic_id=dependent.id,
            provenance="manual",
        ))
        db_session.commit()
        _events(db_session, uid, prereq.id, [1.0] * 12, spread_days=4)

        assert _overview(client, h, subject_id=subject.id)[prereq.id]["gate"]["cleared"] is True
        assert dependent.id in _next_action_ids(client, h, subject.id)


class TestOwnership:
    def test_override_on_another_users_topic_is_404(self, client, db_session):
        owner_email = "w4-own-owner@test.com"
        _signup(client, "w4-own-owner", owner_email)
        intruder_h = _signup(client, "w4-own-intruder", "w4-own-intruder@test.com")
        subject = _subject(db_session, "W4 Own Subject")
        topic = _topic(db_session, _uid(db_session, owner_email), subject.id, "Owned", "memory")

        post = client.post(
            f"/api/kb/mastery/topics/{topic.id}/override",
            json={"action": "master", "reason": "not mine"},
            headers=intruder_h,
        )
        assert post.status_code == 404, post.text
        delete = client.delete(f"/api/kb/mastery/topics/{topic.id}/override", headers=intruder_h)
        assert delete.status_code == 404, delete.text

    def test_overview_lists_only_the_callers_topics(self, client, db_session):
        a_h = _signup(client, "w4-ov-a", "w4-ov-a@test.com")
        b_h = _signup(client, "w4-ov-b", "w4-ov-b@test.com")
        subject = _subject(db_session, "W4 Overview Subject")
        a_topic = _topic(db_session, _uid(db_session, "w4-ov-a@test.com"), subject.id, "A only", "memory")
        b_topic = _topic(db_session, _uid(db_session, "w4-ov-b@test.com"), subject.id, "B only", "memory")

        assert set(_overview(client, a_h, subject_id=subject.id)) == {a_topic.id}
        assert set(_overview(client, b_h, subject_id=subject.id)) == {b_topic.id}
