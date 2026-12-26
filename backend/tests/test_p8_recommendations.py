"""Phase 8 W-C: recommendation engine (P8-02) tests.

Payload completeness on every item, an empty list when there is no evidence,
dismiss / restore / reappearance on a fingerprint change and on expiry, the cap,
explainable reasons, the no-evidence rule, explicit preferences beating the
default, one source for the Phase 6 next-action route, and the rule that opening
a recommendation never creates mastery evidence. Fixed dates, no network, no
model calls.
"""
from __future__ import annotations

from datetime import date, timedelta

import pytest

from app.models import Assignment, Course, IntelState, LearningEvent, Project, ProjectTask
from app.schemas.intel import RecommendationItem
from app.services.kb import recommendations as rec_service
from app.services.kb import utcnow
from app.services.security import decode_bearer_token

SYLLABUS = """\
# Data Structures

## Unit 1: Foundations
- Arrays
- Linked lists
"""


@pytest.fixture(autouse=True)
def _disable_ai(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)


def _uid(token) -> int:
    return decode_bearer_token(token)["user_id"]


def _signup(client, uname="rec8-user", email="rec8@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Rec8", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _course(db, uid, subject_id=None) -> Course:
    course = Course(user_id=uid, title="Data Structures", curriculum_subject_id=subject_id)
    db.add(course)
    db.flush()
    return course


def _list(client, token, limit=5):
    r = client.get(f"/api/kb/recommendations?limit={limit}", headers=_auth(token))
    assert r.status_code == 200, r.text
    return r.json()["items"]


def _ids(items) -> set[str]:
    return {i["id"] for i in items}


# --------------------------------------------------------------------------- #
# Payload, evidence and explainability
# --------------------------------------------------------------------------- #


class TestPayload:
    def _busy_user(self, client, db_session):
        token = _signup(client)
        uid = _uid(token)
        course = _course(db_session, uid)
        today = date.today()
        db_session.add(Assignment(course_id=course.id, title="Essay", due_date=today + timedelta(days=1)))
        db_session.add(Assignment(course_id=course.id, title="Lab", due_date=today - timedelta(days=2)))
        project = Project(user_id=uid, name="Thesis", status="In progress")
        db_session.add(project)
        db_session.flush()
        db_session.add(ProjectTask(project_id=project.id, title="Outline", completed=False))
        db_session.commit()
        return token, uid

    def test_every_item_validates_against_the_contract(self, client, db_session):
        token, _ = self._busy_user(client, db_session)
        items = _list(client, token)
        assert items, "expected recommendations for a user with deadlines"
        for item in items:
            RecommendationItem.model_validate(item)  # raises on any missing or malformed field

    def test_no_filler_every_item_has_evidence_and_reason(self, client, db_session):
        token, _ = self._busy_user(client, db_session)
        for item in _list(client, token):
            assert item["evidence"], item["id"]
            assert all(e["source"] and e["label"] for e in item["evidence"]), item["id"]
            assert item["reason"].startswith("because"), item["id"]
            assert item["reason_text"], item["id"]
            # Ids keep their namespace (P8 W-A2): a project is study:project:<id>, a workload is deadline:workload:<date>.
        id_namespace = {"project": "study", "workload": "deadline"}.get(item["domain"], item["domain"])
        assert item["id"].startswith(id_namespace + ":"), item["id"]

    def test_expiry_is_seven_days_or_the_deadline_when_sooner(self, client, db_session):
        token, _ = self._busy_user(client, db_session)
        now = utcnow()
        for item in _list(client, token):
            model = RecommendationItem.model_validate(item)
            assert model.expires_at > now - timedelta(seconds=5)
            assert model.expires_at <= now + timedelta(days=7, seconds=5)
            if model.deadline is not None and model.deadline > now:
                assert model.expires_at <= model.deadline

    def test_deadline_item_states_its_deadline_and_reevaluation(self, client, db_session):
        token, _ = self._busy_user(client, db_session)
        essay = next(i for i in _list(client, token) if i["title"] == "Essay")
        assert essay["domain"] == "deadline"
        assert essay["deadline"] is not None
        assert essay["reevaluate_when"] == "deadline_passed"
        assert essay["expected_benefit"]["estimate"] is True
        assert essay["evidence"][0]["source"].startswith("assignments:")
        # The source has no timestamp, so its freshness is unknown, never fresh.
        assert essay["evidence"][0]["freshness"] == "unknown"

    def test_overdue_assignment_is_shown_with_its_lateness(self, client, db_session):
        token, _ = self._busy_user(client, db_session)
        lab = next(i for i in _list(client, token) if i["title"] == "Lab")
        assert "2 day(s) ago" in lab["reason"]
        assert lab["priority"] == 1.0

    def test_unfinished_project_is_listed_as_study_work(self, client, db_session):
        token, _ = self._busy_user(client, db_session)
        project = next(i for i in _list(client, token) if i["title"] == "Thesis")
        assert project["domain"] == "project"
        assert project["id"].startswith("study:project:")  # the id namespace is unchanged
        assert "1 open task" in project["reason"]


class TestEmptyAndCap:
    def test_no_data_returns_an_empty_list(self, client, db_session):
        token = _signup(client)
        assert _list(client, token) == []

    def test_cap_is_five_even_when_more_are_asked_for(self, client, db_session):
        token = _signup(client)
        uid = _uid(token)
        course = _course(db_session, uid)
        today = date.today()
        for n in range(8):
            db_session.add(Assignment(course_id=course.id, title=f"Task {n}", due_date=today + timedelta(days=1)))
        db_session.commit()
        items = _list(client, token, limit=30)
        assert len(items) == 5
        assert [i["rank"] for i in items] == list(range(1, 6))

    def test_no_evidence_means_no_item(self):
        """A candidate whose evidence list is empty is never built into a payload."""
        item = {
            "id": "study:999", "domain": "study", "action": "Study x", "title": "x", "reason": "because x",
            "reason_text": "because x", "evidence_sources": [], "priority": 0.5, "confidence": 0.5,
            "expected_text": "x", "expected_minutes": 0, "deadline": None, "facts": {}, "fingerprint": "f",
        }
        assert rec_service._payload(item, utcnow(), 30, 7) is None


# --------------------------------------------------------------------------- #
# Dismiss, restore, reappearance
# --------------------------------------------------------------------------- #


class TestDismissRestore:
    def _two_deadlines(self, db_session, uid):
        course = _course(db_session, uid)
        today = date.today()
        db_session.add(Assignment(course_id=course.id, title="Essay", due_date=today + timedelta(days=1)))
        db_session.add(Assignment(course_id=course.id, title="Quiz", due_date=today + timedelta(days=2)))
        db_session.commit()

    @staticmethod
    def _key(db_session, title) -> str:
        return "deadline:assignments:%d" % db_session.query(Assignment).filter(Assignment.title == title).one().id

    def test_dismissed_item_stays_hidden_across_reads(self, client, db_session):
        token = _signup(client)
        self._two_deadlines(db_session, _uid(token))
        target = self._key(db_session, "Essay")
        assert target in _ids(_list(client, token))
        r = client.post(f"/api/kb/recommendations/{target}/dismiss", headers=_auth(token))
        assert r.status_code == 200, r.text
        assert r.json()["status"] == "dismissed"
        for _ in range(3):
            assert target not in _ids(_list(client, token))

    def test_restore_brings_the_item_back(self, client, db_session):
        token = _signup(client)
        self._two_deadlines(db_session, _uid(token))
        target = self._key(db_session, "Essay")
        client.post(f"/api/kb/recommendations/{target}/dismiss", headers=_auth(token))
        r = client.post(f"/api/kb/recommendations/{target}/restore", headers=_auth(token))
        assert r.status_code == 200, r.text
        assert r.json()["status"] == "active"
        assert target in _ids(_list(client, token))
        assert db_session.query(IntelState).filter(IntelState.item_key == target).count() == 0

    def test_reappears_when_the_evidence_fingerprint_changes(self, client, db_session):
        token = _signup(client)
        self._two_deadlines(db_session, _uid(token))
        essay = db_session.query(Assignment).filter(Assignment.title == "Essay").one()
        target = f"deadline:assignments:{essay.id}"
        client.post(f"/api/kb/recommendations/{target}/dismiss", headers=_auth(token))
        assert target not in _ids(_list(client, token))
        essay.due_date = date.today() + timedelta(days=3)  # a new due date is new evidence
        db_session.commit()
        assert target in _ids(_list(client, token))

    def test_reappears_when_the_reevaluation_time_has_passed(self, client, db_session):
        token = _signup(client)
        self._two_deadlines(db_session, _uid(token))
        target = self._key(db_session, "Essay")
        client.post(f"/api/kb/recommendations/{target}/dismiss", headers=_auth(token))
        row = db_session.query(IntelState).filter(IntelState.item_key == target).one()
        assert row.reevaluate_after is not None and row.reevaluate_after > utcnow()
        row.reevaluate_after = utcnow() - timedelta(minutes=1)
        db_session.commit()
        assert target in _ids(_list(client, token))

    def test_dismissing_a_non_current_item_is_404(self, client, db_session):
        token = _signup(client)
        r = client.post("/api/kb/recommendations/study:12345/dismiss", headers=_auth(token))
        assert r.status_code == 404

    def test_skip_feedback_also_dismisses(self, client, db_session):
        token = _signup(client)
        self._two_deadlines(db_session, _uid(token))
        target = self._key(db_session, "Quiz")
        client.post(f"/api/kb/recommendations/{target}/feedback", json={"action": "skip"}, headers=_auth(token))
        assert target not in _ids(_list(client, token))

    def test_dismissal_of_a_study_topic_hides_it_from_the_next_route(self, client, db_session):
        """R5: the Phase 6 next-action route and the list read the same suppression."""
        token = _signup(client)
        r = client.post("/api/subjects/import", json={"text": SYLLABUS}, headers=_auth(token))
        profile = r.json()["profile"]
        client.post(f"/api/subjects/{profile['id']}/confirm", json={}, headers=_auth(token))
        client.post(f"/api/subjects/{profile['id']}/topics/generate", headers=_auth(token))
        first = client.get("/api/kb/recommend/next?limit=1", headers=_auth(token)).json()["items"][0]
        key = f"study:{first['topic_id']}"
        client.post(f"/api/kb/recommendations/{key}/dismiss", headers=_auth(token))
        after = client.get("/api/kb/recommend/next?limit=5", headers=_auth(token)).json()["items"]
        assert all(i["topic_id"] != first["topic_id"] for i in after)
        assert key not in _ids(_list(client, token))


# --------------------------------------------------------------------------- #
# Acceptance, completion, conflicts, workload, preferences
# --------------------------------------------------------------------------- #


class TestAcceptanceAndCompletion:
    def test_accept_then_completion_is_counted(self, client, db_session):
        token = _signup(client)
        uid = _uid(token)
        course = _course(db_session, uid)
        essay = Assignment(course_id=course.id, title="Essay", due_date=date.today() + timedelta(days=1))
        db_session.add(essay)
        db_session.commit()
        target = f"deadline:assignments:{essay.id}"
        client.post(f"/api/kb/recommendations/{target}/feedback", json={"action": "accept"}, headers=_auth(token))
        # No list was served here, so nothing is shown and the shown-based rates have no denominator.
        assert rec_service.outcome_counts(db_session, uid) == {
            "shown": 0, "accepted": 1, "completed": 0, "dismissed": 0,
            "acceptance_rate": None, "dismissal_rate": None, "completion_rate": 0.0,
        }
        essay.status = "Completed"
        db_session.commit()
        assert rec_service.outcome_counts(db_session, uid) == {
            "shown": 0, "accepted": 1, "completed": 1, "dismissed": 0,
            "acceptance_rate": None, "dismissal_rate": None, "completion_rate": 1.0,
        }
        assert target not in _ids(_list(client, token))


class TestConflictsAndWorkload:
    def test_conflicting_due_dates_are_flagged_not_picked(self, client, db_session):
        token = _signup(client)
        uid = _uid(token)
        course = _course(db_session, uid)
        today = date.today()
        db_session.add(Assignment(course_id=course.id, title="Essay", due_date=today + timedelta(days=1)))
        db_session.add(Assignment(course_id=course.id, title="essay", due_date=today + timedelta(days=2)))
        db_session.commit()
        items = [i for i in _list(client, token) if i["domain"] == "deadline"]
        assert len(items) == 2
        for item in items:
            assert item["confidence"] == 0.5
            assert "confirm it" in item["reason"]

    def test_workload_is_shown_when_known_estimates_exceed_the_budget(self, client, db_session):
        token = _signup(client)
        uid = _uid(token)
        course = _course(db_session, uid)
        today = date.today()
        for n in range(2):
            db_session.add(Assignment(course_id=course.id, title=f"Set {n}", due_date=today + timedelta(days=1),
                                      time_estimate=120))
        db_session.commit()
        client.put("/api/users/me/preferences", json={"max_daily_study_minutes": 30}, headers=_auth(token))
        workload = [i for i in _list(client, token) if i["id"].startswith("deadline:workload:")]
        assert len(workload) == 1
        assert "240 minutes" in workload[0]["reason"]
        assert workload[0]["expected_benefit"]["estimate"] is True

    def test_explicit_domain_off_is_honoured(self, client, db_session):
        token = _signup(client)
        uid = _uid(token)
        course = _course(db_session, uid)
        db_session.add(Assignment(course_id=course.id, title="Essay", due_date=date.today() + timedelta(days=1)))
        db_session.commit()
        assert any(i["domain"] == "deadline" for i in _list(client, token))
        client.put("/api/users/me/preferences", json={"recommendation_domains_off": ["deadline"]},
                   headers=_auth(token))
        assert not any(i["domain"] == "deadline" for i in _list(client, token))


# --------------------------------------------------------------------------- #
# Opening a recommendation is not evidence of mastery
# --------------------------------------------------------------------------- #


class TestNoMasteryFromViewing:
    def test_reading_and_dismissing_creates_no_learning_event(self, client, db_session):
        token = _signup(client)
        uid = _uid(token)
        course = _course(db_session, uid)
        db_session.add(Assignment(course_id=course.id, title="Essay", due_date=date.today() + timedelta(days=1)))
        db_session.commit()
        before = db_session.query(LearningEvent).filter(LearningEvent.user_id == uid).count()
        for _ in range(3):
            items = _list(client, token)
        client.post(f"/api/kb/recommendations/{items[0]['id']}/dismiss", headers=_auth(token))
        _list(client, token)
        after = db_session.query(LearningEvent).filter(LearningEvent.user_id == uid).count()
        assert after == before == 0
