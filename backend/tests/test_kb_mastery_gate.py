"""GAP-01 — gate persistence in the mastery write path, overrides and the overview API.

Covers the single ``log_event`` write path (score and gate recomputed together),
the observed-only evidence rule, ownership and validation on the override and
knowledge-type endpoints, and the additive ``stage``/``gate`` fields on the
next-action recommender.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

from app.models import CurriculumSubject, LearningEvent, MasteryOverride, Topic, User
from app.services.kb import mastery as mastery_service
from app.services.kb.mastery import log_event, recompute_mastery, topic_events

AUTH = "Authorization"


def _now():
    return datetime.now(timezone.utc).replace(tzinfo=None)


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


def _user(db, tag, email):
    user = User(name=tag, username=tag, email=email, password_hash="x", role="student")
    db.add(user)
    db.commit()
    return user.id


def _subject(db, name="Compilers"):
    base = db.query(CurriculumSubject).first()
    subject = CurriculumSubject(
        program_id=base.program_id, name=name, code=name[:4].upper(), semester=1,
    )
    db.add(subject)
    db.commit()
    return subject


def _topic(db, uid, subject_id, name="Parsing"):
    topic = Topic(
        user_id=uid, subject_id=subject_id, name=name,
        normalized_name=name.lower(), status="confirmed",
    )
    db.add(topic)
    db.commit()
    return topic


def _event(db, uid, topic_id, kind, value, days_ago=0):
    db.add(LearningEvent(
        user_id=uid, topic_id=topic_id, event_type=kind, value=value,
        created_at=_now() - timedelta(days=days_ago),
    ))
    db.commit()


# ---------------------------------------------------------------------------
# Write path: score and gate move together
# ---------------------------------------------------------------------------


class TestWritePath:
    def test_log_event_counts_the_new_event_in_the_score(self, db_session):
        uid = _user(db_session, "w", "w@t.com")
        topic = _topic(db_session, uid, _subject(db_session).id)

        event = log_event(db_session, uid, event_type="practice", topic_id=topic.id, value=1.0)

        # Session autoflush is off: before the fix the recompute ignored the new row.
        expected = round(mastery_service._mastery_from_events([event]), 4)
        assert expected > 0
        assert topic.mastery_score == expected

    def test_recompute_persists_stage_gate_and_timestamp(self, db_session):
        uid = _user(db_session, "g", "g@t.com")
        topic = _topic(db_session, uid, _subject(db_session).id)
        topic.knowledge_type = "memory"  # quantitative: accuracy can clear it
        db_session.commit()
        _event(db_session, uid, topic.id, "practice", 1.0, days_ago=1)
        _event(db_session, uid, topic.id, "practice", 1.0, days_ago=1)
        _event(db_session, uid, topic.id, "practice", 1.0, days_ago=0)

        recompute_mastery(db_session, uid, topic.id)

        assert topic.mastery_stage == "completed"
        assert topic.knowledge_type == "memory"
        assert topic.mastery_updated_at is not None
        assert json.loads(topic.mastery_gate_json)["cleared"] is True

    def test_revision_self_ratings_never_open_a_gate(self, db_session):
        uid = _user(db_session, "r", "r@t.com")
        topic = _topic(db_session, uid, _subject(db_session).id)
        for days in (0, 1, 2, 3):
            _event(db_session, uid, topic.id, "revision", 1.0, days_ago=days)

        recompute_mastery(db_session, uid, topic.id)

        assert topic.mastery_stage == "not_started"
        gate = mastery_service.topic_gate(db_session, uid, topic)
        assert gate["n_raw"] == 0
        assert gate["cleared"] is False

    def test_full_history_is_read_past_the_old_200_row_cap(self, db_session):
        uid = _user(db_session, "c", "c@t.com")
        topic = _topic(db_session, uid, _subject(db_session).id)
        for _ in range(205):
            db_session.add(LearningEvent(user_id=uid, topic_id=topic.id, event_type="practice",
                                         value=1.0, created_at=_now()))
        db_session.commit()

        assert len(topic_events(db_session, uid, topic.id)) == 205
        assert len(mastery_service.gate_observations(db_session, uid, topic.id)) == 205


class TestOverrides:
    def test_override_and_defer_round_trip(self, db_session):
        uid = _user(db_session, "o", "o@t.com")
        topic = _topic(db_session, uid, _subject(db_session).id)

        mastery_service.set_override(db_session, uid, topic, "master", reason="Covered in class")
        gate = mastery_service.topic_gate(db_session, uid, topic)
        assert gate["cleared"] is True and gate["cleared_by"] == "override"
        assert topic.mastery_stage == "completed"

        mastery_service.set_override(db_session, uid, topic, "defer", reason="Later")
        assert mastery_service.topic_gate(db_session, uid, topic)["deferred"] is True
        assert db_session.query(MasteryOverride).filter_by(user_id=uid, topic_id=topic.id).count() == 1

        mastery_service.clear_override(db_session, uid, topic)
        assert mastery_service.topic_gate(db_session, uid, topic)["override"] is None
        assert db_session.query(MasteryOverride).filter_by(user_id=uid, topic_id=topic.id).count() == 0

    def test_set_override_rejects_unknown_action(self, db_session):
        uid = _user(db_session, "x", "x@t.com")
        topic = _topic(db_session, uid, _subject(db_session).id)
        try:
            mastery_service.set_override(db_session, uid, topic, "skip", reason="x")
        except ValueError:
            return
        raise AssertionError("expected ValueError")


# ---------------------------------------------------------------------------
# API: overview, overrides, knowledge type, ownership and validation
# ---------------------------------------------------------------------------


class TestMasteryOverviewApi:
    def test_overview_lists_only_own_topics_with_gate_fields(self, client, db_session):
        token = _signup(client, "ov-user", "ov@t.com")
        _signup(client, "ov-other", "ov-other@t.com")
        uid = _uid(db_session, "ov@t.com")
        other_uid = _uid(db_session, "ov-other@t.com")
        sub = _subject(db_session, "Networks")
        mine = _topic(db_session, uid, sub.id, name="TCP")
        _topic(db_session, other_uid, sub.id, name="UDP")
        _event(db_session, uid, mine.id, "quiz", 1.0, days_ago=1)

        body = client.get("/api/kb/mastery/overview", headers=_auth(token)).json()

        assert {t["topic_name"] for t in body["items"]} == {"TCP"}
        row = body["items"][0]
        for key in ("knowledge_type", "stage", "next_action", "mastery_score",
                    "evidence_count", "gate", "override"):
            assert key in row
        assert row["evidence_count"] == 1
        assert row["stage"] == "explain"
        assert row["gate"]["cleared"] is False and row["gate"]["missing"]

    def test_override_endpoint_marks_cleared_and_delete_removes_it(self, client, db_session):
        token = _signup(client, "ov2", "ov2@t.com")
        uid = _uid(db_session, "ov2@t.com")
        topic = _topic(db_session, uid, _subject(db_session, "Graphs").id, name="BFS")

        resp = client.post(f"/api/kb/mastery/topics/{topic.id}/override",
                           json={"action": "master", "reason": "Known"}, headers=_auth(token))
        assert resp.status_code == 200, resp.text
        assert resp.json()["stage"] == "completed"
        assert resp.json()["override"]["action"] == "master"

        resp = client.delete(f"/api/kb/mastery/topics/{topic.id}/override", headers=_auth(token))
        assert resp.status_code == 200, resp.text
        assert resp.json()["ok"] is True
        assert resp.json()["stage"] == "not_started"

    def test_override_on_another_users_topic_is_404(self, client, db_session):
        token = _signup(client, "own1", "own1@t.com")
        _signup(client, "own2", "own2@t.com")
        other_uid = _uid(db_session, "own2@t.com")
        topic = _topic(db_session, other_uid, _subject(db_session, "Logic").id, name="Proofs")

        resp = client.post(f"/api/kb/mastery/topics/{topic.id}/override",
                           json={"action": "master", "reason": "Mine now"}, headers=_auth(token))
        assert resp.status_code == 404

    def test_override_rejects_invalid_action(self, client, db_session):
        token = _signup(client, "val1", "val1@t.com")
        uid = _uid(db_session, "val1@t.com")
        topic = _topic(db_session, uid, _subject(db_session, "Algebra").id, name="Groups")

        resp = client.post(f"/api/kb/mastery/topics/{topic.id}/override",
                           json={"action": "skip"}, headers=_auth(token))
        assert resp.status_code == 422

    def test_knowledge_type_is_set_and_validated(self, client, db_session):
        token = _signup(client, "kt1", "kt1@t.com")
        uid = _uid(db_session, "kt1@t.com")
        topic = _topic(db_session, uid, _subject(db_session, "Chemistry").id, name="Moles")

        ok = client.put(f"/api/kb/mastery/topics/{topic.id}/knowledge-type",
                        json={"knowledge_type": "memory"}, headers=_auth(token))
        assert ok.status_code == 200, ok.text
        assert ok.json()["knowledge_type"] == "memory"

        bad = client.put(f"/api/kb/mastery/topics/{topic.id}/knowledge-type",
                         json={"knowledge_type": "trivia"}, headers=_auth(token))
        assert bad.status_code == 422

    def test_next_action_carries_stage_and_gate(self, client, db_session):
        token = _signup(client, "na1", "na1@t.com")
        uid = _uid(db_session, "na1@t.com")
        topic = _topic(db_session, uid, _subject(db_session, "Biology").id, name="Cells")
        _event(db_session, uid, topic.id, "practice", 1.0, days_ago=0)

        resp = client.get("/api/subjects-ai/next-action", headers=_auth(token))
        assert resp.status_code == 200, resp.text
        body = resp.json()
        items = body["items"] if isinstance(body, dict) else body
        row = next(i for i in items if i["topic_id"] == topic.id)
        assert row["stage"] == "explain"
        assert row["gate"]["n_raw"] == 1
        assert row["gate"]["cleared"] is False

    def test_overview_shows_only_the_gate_for_self_rated_or_study_topics(self, client, db_session):
        # Self-ratings and study time must not show as mastery anywhere in the overview (W4 verification B1).
        token = _signup(client, "b1-user", "b1@t.com")
        uid = _uid(db_session, "b1@t.com")
        topic = _topic(db_session, uid, _subject(db_session, "Ethics").id, name="Duty")
        for _ in range(2):
            _event(db_session, uid, topic.id, "revision", 1.0, days_ago=0)
        for _ in range(10):
            _event(db_session, uid, topic.id, "session", 45.0, days_ago=0)

        item = client.get("/api/kb/mastery/overview", headers=_auth(token)).json()["items"][0]

        assert item["mastery_score"] == 0.0
        assert "classification" not in item
        assert item["gate"]["cleared"] is False
        assert item["stage"] == "not_started"
