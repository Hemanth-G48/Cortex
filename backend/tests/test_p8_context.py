"""Phase 8 W-B: unified context engine (P8-01) tests.

Each source group reports ok / empty / unavailable, freshness is judged against
KB_INTEL_STALE_DAYS (fixed clock, 14-day edge), conflicting due dates are
flagged without picking a value, the legacy bundle keys are unchanged, inferred
values are never labelled confirmed, and Second Brain keyword retrieval keeps
its precision on a labelled fixture. No network and no model calls.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta

import pytest
from sqlalchemy import text

from app.models import (
    Assignment,
    Course,
    DailyScheduleItem,
    DayReview,
    Exam,
    Grade,
    KbChunk,
    KbConcept,
    KbDocument,
    Project,
    StudyPlan,
    Task,
    UserMemory,
    UserPreference,
)
from app.services.kb import context as context_service
from app.services.kb import fts
from app.services.kb import search as kb_search
from app.services.kb.mastery_policy import MASTERY_METHOD
from app.services.security import decode_bearer_token

SYLLABUS = """\
# Data Structures

## Unit 1: Foundations
- Arrays
- Linked lists
"""

FIXED_NOW = datetime(2026, 12, 20, 12, 0, 0)

SOURCE_KEYS = (
    "assignments", "courses", "academic", "tasks", "mastery", "activity",
    "history", "notes", "preferences", "memory", "plan",
)
LEGACY_KEYS = (
    "active_subject", "upcoming_exams", "recent_topics", "question_history",
    "session_length_mins", "memory", "override", "study_plan", "active_course",
)


@pytest.fixture(autouse=True)
def _disable_ai(monkeypatch):
    monkeypatch.setattr("app.config.settings.AI_ENABLED", False)


def _uid(token) -> int:
    return decode_bearer_token(token)["user_id"]


def _signup(client, uname="ctx8-user", email="ctx8@test.com"):
    resp = client.post(
        "/api/auth/signup",
        json={"name": "Ctx8", "username": uname, "email": email,
              "password": "pass123", "role": "student"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["token"]


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _confirmed_topics(client, token):
    r = client.post("/api/subjects/import", json={"text": SYLLABUS}, headers=_auth(token))
    profile = r.json()["profile"]
    c = client.post(f"/api/subjects/{profile['id']}/confirm", json={}, headers=_auth(token))
    profile = c.json()["profile"]
    client.post(f"/api/subjects/{profile['id']}/topics/generate", headers=_auth(token))
    return profile


def _course(db, uid, title="Data Structures", subject_id=None) -> Course:
    course = Course(user_id=uid, title=title, curriculum_subject_id=subject_id)
    db.add(course)
    db.flush()
    return course


def _by_source(section: dict) -> dict:
    return {item["source"]: item for item in section["items"]}


# --------------------------------------------------------------------------- #
# Source status: empty, ok, unavailable
# --------------------------------------------------------------------------- #


class TestSourceStatus:
    def test_every_source_group_is_present(self, client, db_session):
        uid = _uid(_signup(client))
        sources = context_service.build_bundle(db_session, uid)["sources"]
        assert tuple(sorted(sources)) == tuple(sorted(SOURCE_KEYS))

    def test_new_user_every_source_is_empty(self, client, db_session):
        """Looked and found nothing: empty, not unavailable."""
        uid = _uid(_signup(client))
        sources = context_service.build_bundle(db_session, uid)["sources"]
        for name in SOURCE_KEYS:
            assert sources[name]["status"] == "empty", name
            assert sources[name]["items"] == []
            assert sources[name]["source_refs"] == []

    def test_each_source_ok_with_provenance(self, client, db_session):
        token = _signup(client)
        uid = _uid(token)
        profile = _confirmed_topics(client, token)
        course = _course(db_session, uid, subject_id=profile["curriculum_subject_id"])
        db_session.add(Assignment(course_id=course.id, title="Essay", due_date=date.today() + timedelta(days=4)))
        db_session.add(Exam(course_id=course.id, title="Midterm", date=date.today() + timedelta(days=9)))
        db_session.add(Grade(course_id=course.id, title="Quiz 1", points_earned=8, points_possible=10,
                             date=date.today() - timedelta(days=3)))
        db_session.add(Task(user_id=uid, title="Email tutor", due_date=date.today() + timedelta(days=1)))
        db_session.add(Project(user_id=uid, name="Thesis", deadline=date.today() + timedelta(days=30)))
        db_session.add(DailyScheduleItem(user_id=uid, date=date.today(), time_range="09:00-10:00",
                                         activity="Read chapter 2", done=True))
        db_session.add(DayReview(user_id=uid, date=date.today(), summary="private text"))
        db_session.add(KbDocument(user_id=uid, title="Linked lists", content_hash="h-note-1"))
        db_session.add(UserPreference(user_id=uid, style="detailed"))
        db_session.add(StudyPlan(user_id=uid, subject="Data Structures", exam_date="2027-01-20"))
        concept = KbConcept(user_id=uid, canonical_name="pointer")
        db_session.add(concept)
        db_session.flush()
        db_session.add(UserMemory(user_id=uid, concept_id=concept.id, strength=0.9))
        db_session.commit()

        sources = context_service.build_bundle(db_session, uid)["sources"]
        for name in SOURCE_KEYS:
            assert sources[name]["status"] == "ok", name
            for item in sources[name]["items"]:
                assert ":" in item["source"], item  # table:id provenance
        assert any(r.startswith("assignments:") for r in sources["assignments"]["source_refs"])
        assert any(r.startswith("exams:") for r in sources["assignments"]["source_refs"])
        assert sources["academic"]["items"][0]["label"].startswith("Grade: Quiz 1 8/10")
        assert sources["tasks"]["items"][0]["label"].startswith("Task: Email tutor")
        assert any("Thesis" in i["label"] for i in sources["tasks"]["items"])
        assert sources["activity"]["items"][-1]["label"] == "Last 14 days: 1 of 1 scheduled items done"
        assert sources["notes"]["items"][0]["source"].startswith("kb_documents:")
        assert sources["plan"]["items"][0]["label"] == "Study plan: Data Structures, exam 2027-01-20"

    def test_one_failing_source_is_unavailable_and_others_still_load(self, client, db_session, monkeypatch):
        token = _signup(client)
        uid = _uid(token)
        course = _course(db_session, uid)
        db_session.add(Assignment(course_id=course.id, title="Essay", due_date=date.today() + timedelta(days=2)))
        db_session.commit()

        def _broken(db, user_id):
            raise RuntimeError("grades table unreadable")

        broken_builders = tuple(
            (name, _broken if name == "academic" else builder)
            for name, builder in context_service.SOURCE_BUILDERS
        )
        monkeypatch.setattr(context_service, "SOURCE_BUILDERS", broken_builders)
        sources = context_service.build_bundle(db_session, uid)["sources"]
        assert sources["academic"] == {
            "status": "unavailable", "items": [], "as_of": None, "freshness": "unknown", "source_refs": [],
        }
        assert sources["assignments"]["status"] == "ok"

    def test_unavailable_retrieval_is_not_reported_as_empty(self, client, db_session, monkeypatch):
        uid = _uid(_signup(client))

        def _boom(self, *_a, **_k):
            raise RuntimeError("index down")

        monkeypatch.setattr(kb_search.KbSearcher, "search", _boom)
        assert context_service.retrieve_notes(db_session, uid, "anything")["status"] == "unavailable"


# --------------------------------------------------------------------------- #
# Freshness: KB_INTEL_STALE_DAYS, exact 14-day edge on a fixed clock
# --------------------------------------------------------------------------- #


class TestFreshness:
    def test_stale_threshold_is_fourteen_days(self):
        from app.config import settings

        assert settings.KB_INTEL_STALE_DAYS == 14

    def test_fourteen_day_edge_is_fresh_and_one_second_past_is_stale(self, client, db_session, monkeypatch):
        uid = _uid(_signup(client))
        monkeypatch.setattr(context_service, "utcnow", lambda: FIXED_NOW)
        today = date.today()
        edge = DayReview(user_id=uid, date=today, created_at=FIXED_NOW - timedelta(days=14))
        past = DayReview(user_id=uid, date=today - timedelta(days=1),
                         created_at=FIXED_NOW - timedelta(days=14, seconds=1))
        recent = DayReview(user_id=uid, date=today - timedelta(days=2), created_at=FIXED_NOW - timedelta(days=1))
        db_session.add_all([edge, past, recent])
        db_session.commit()

        history = context_service.build_bundle(db_session, uid)["sources"]["history"]
        by_id = _by_source(history)
        assert by_id[f"day_reviews:{edge.id}"]["freshness"] == "fresh"
        assert by_id[f"day_reviews:{past.id}"]["freshness"] == "stale"
        assert by_id[f"day_reviews:{recent.id}"]["freshness"] == "fresh"
        assert history["freshness"] == "stale"  # one stale item makes the section stale

    def test_item_without_a_timestamp_is_unknown_not_fresh(self, client, db_session):
        """A row from before the updated_at column (NULL) has unknown freshness, never fresh (P8 W-A2)."""
        uid = _uid(_signup(client))
        course = _course(db_session, uid)
        row = Assignment(course_id=course.id, title="Essay", due_date=date.today() + timedelta(days=2))
        db_session.add(row)
        db_session.commit()
        # The ORM default would stamp a new row, so NULL is written directly, as an old row would have it.
        db_session.execute(text("UPDATE assignments SET updated_at = NULL WHERE id = :id"), {"id": row.id})
        db_session.commit()
        item = context_service.build_bundle(db_session, uid)["sources"]["assignments"]["items"][0]
        assert item["as_of"] is None
        assert item["freshness"] == "unknown"

    def test_new_write_gets_updated_at_and_is_fresh(self, client, db_session):
        """A row written through the ORM now carries its timestamp, so its freshness is known (P8 W-A2)."""
        uid = _uid(_signup(client))
        course = _course(db_session, uid)
        db_session.add(Assignment(course_id=course.id, title="Lab", due_date=date.today() + timedelta(days=2)))
        db_session.commit()
        item = context_service.build_bundle(db_session, uid)["sources"]["assignments"]["items"][0]
        assert item["as_of"] is not None
        assert item["freshness"] == "fresh"

    def test_stale_item_is_counted_in_the_prompt_block(self, client, db_session, monkeypatch):
        uid = _uid(_signup(client))
        monkeypatch.setattr(context_service, "utcnow", lambda: FIXED_NOW)
        db_session.add(DayReview(user_id=uid, date=date.today(), created_at=FIXED_NOW - timedelta(days=30)))
        db_session.commit()
        block = context_service.context_prompt_block(context_service.build_bundle(db_session, uid))
        assert "1 context item(s) stale (older than 14 days)" in block


# --------------------------------------------------------------------------- #
# Conflicts: flagged, never silently resolved
# --------------------------------------------------------------------------- #


class TestConflicts:
    def test_same_title_and_course_with_different_dates_is_flagged_on_both(self, client, db_session):
        uid = _uid(_signup(client))
        course = _course(db_session, uid)
        other = _course(db_session, uid, title="Other course")
        first = date.today() + timedelta(days=10)
        db_session.add_all([
            Assignment(course_id=course.id, title="Essay 1", due_date=first),
            Assignment(course_id=course.id, title="essay  1 ", due_date=first + timedelta(days=7)),
            Assignment(course_id=other.id, title="Essay 1", due_date=first + timedelta(days=14)),
        ])
        db_session.commit()
        items = context_service.build_bundle(db_session, uid)["sources"]["assignments"]["items"]
        flagged = [i for i in items if i["conflicts"]]
        clean = [i for i in items if not i["conflicts"]]
        assert len(flagged) == 2
        assert flagged[0]["conflicts"] == [flagged[1]["source"]]
        assert flagged[1]["conflicts"] == [flagged[0]["source"]]
        assert len(clean) == 1  # the other course's row is not in conflict
        assert clean[0]["label"].startswith("Assignment: Essay 1 due")

    def test_same_title_and_same_date_is_not_a_conflict(self, client, db_session):
        uid = _uid(_signup(client))
        course = _course(db_session, uid)
        due = date.today() + timedelta(days=5)
        db_session.add_all([
            Assignment(course_id=course.id, title="Lab", due_date=due),
            Assignment(course_id=course.id, title="Lab", due_date=due),
        ])
        db_session.commit()
        items = context_service.build_bundle(db_session, uid)["sources"]["assignments"]["items"]
        assert all(i["conflicts"] == [] for i in items)

    def test_conflict_reaches_the_prompt_block(self, client, db_session):
        uid = _uid(_signup(client))
        course = _course(db_session, uid)
        db_session.add_all([
            Assignment(course_id=course.id, title="Essay", due_date=date.today() + timedelta(days=3)),
            Assignment(course_id=course.id, title="Essay", due_date=date.today() + timedelta(days=6)),
        ])
        db_session.commit()
        block = context_service.context_prompt_block(context_service.build_bundle(db_session, uid))
        assert "2 item(s) with conflicting due dates" in block


# --------------------------------------------------------------------------- #
# Backward compatibility
# --------------------------------------------------------------------------- #


class TestOldKeys:
    def test_legacy_keys_keep_their_values(self, client, db_session):
        token = _signup(client)
        uid = _uid(token)
        bundle = context_service.build_bundle(db_session, uid)
        for key in LEGACY_KEYS:
            assert key in bundle, key
        assert bundle["upcoming_exams"] == context_service._upcoming_exams(db_session, uid)
        assert bundle["question_history"] == context_service._question_history(db_session, uid)
        assert bundle["memory"] == context_service._memory_summary(db_session, uid)
        assert bundle["session_length_mins"] == 30

    def test_endpoint_returns_legacy_keys_and_sources(self, client):
        token = _signup(client)
        body = client.get("/api/kb/context", headers=_auth(token)).json()
        assert set(LEGACY_KEYS) <= set(body)
        assert set(SOURCE_KEYS) <= set(body["sources"])

    def test_prompt_block_is_unchanged_without_stale_or_conflicts(self, client, db_session):
        token = _signup(client)
        uid = _uid(token)
        course = _course(db_session, uid)
        db_session.add(Assignment(course_id=course.id, title="Essay", due_date=date.today() + timedelta(days=2)))
        db_session.commit()
        bundle = context_service.build_bundle(db_session, uid)
        legacy_only = {k: v for k, v in bundle.items() if k != "sources"}
        assert context_service.context_prompt_block(bundle) == context_service.context_prompt_block(legacy_only)


# --------------------------------------------------------------------------- #
# Inferred is never shown as confirmed
# --------------------------------------------------------------------------- #


class TestConfidenceLabels:
    def test_mastery_is_always_inferred_and_names_its_gate(self, client, db_session):
        token = _signup(client)
        uid = _uid(token)
        _confirmed_topics(client, token)
        mastery = context_service.build_bundle(db_session, uid)["sources"]["mastery"]
        assert mastery["status"] == "ok"
        assert all(i["confidence"] == "inferred" for i in mastery["items"])
        assert all(f"gate {MASTERY_METHOD}" in i["label"] for i in mastery["items"])

    def test_preferences_confirmed_only_when_the_user_set_them(self, client, db_session):
        token = _signup(client)
        uid = _uid(token)
        db_session.add(UserPreference(
            user_id=uid, style="detailed",
            provenance_json='{"style": {"source": "inferred", "updated_at": "2026-12-01T10:00:00"},'
                            ' "depth": {"source": "explicit", "updated_at": "2026-12-02T10:00:00"}}',
        ))
        db_session.commit()
        prefs = context_service.build_bundle(db_session, uid)["sources"]["preferences"]
        by_field = {i["label"].split(" = ")[0]: i for i in prefs["items"]}
        assert by_field["style"]["confidence"] == "inferred"
        assert "not confirmed by you" in by_field["style"]["label"]
        assert by_field["depth"]["confidence"] == "confirmed"
        # No provenance recorded: the value is not confirmed either.
        assert by_field["session_length_mins"]["confidence"] == "inferred"

    def test_generated_plan_is_inferred(self, client, db_session):
        uid = _uid(_signup(client))
        db_session.add(StudyPlan(user_id=uid, subject="Algebra"))
        db_session.commit()
        plan = context_service.build_bundle(db_session, uid)["sources"]["plan"]
        assert plan["items"][0]["confidence"] == "inferred"

    def test_memory_is_inferred(self, client, db_session):
        uid = _uid(_signup(client))
        concept = KbConcept(user_id=uid, canonical_name="graph")
        db_session.add(concept)
        db_session.flush()
        db_session.add(UserMemory(user_id=uid, concept_id=concept.id, strength=0.1))
        db_session.commit()
        memory = context_service.build_bundle(db_session, uid)["sources"]["memory"]
        assert memory["items"][0]["confidence"] == "inferred"


# --------------------------------------------------------------------------- #
# Second Brain retrieval: keyword only, precision on a labelled fixture
# --------------------------------------------------------------------------- #

CLUSTER_PLANTS = [
    "Photosynthesis converts light into chemical energy inside the chloroplast.",
    "Chlorophyll absorbs red and blue light during photosynthesis in leaves.",
    "The Calvin cycle fixes carbon dioxide produced by photosynthesis.",
    "Plants use photosynthesis to build sugars from water and light.",
    "Photosynthesis rates depend on light intensity and carbon dioxide supply.",
]
CLUSTER_NETWORK = [
    "A TCP handshake opens a connection with SYN and SYN-ACK packets.",
    "The TCP sliding window controls how many packets are in flight.",
    "TCP retransmits a segment when its acknowledgement does not arrive in time.",
    "DNS falls back to TCP when a UDP response is too large to fit.",
    "Congestion control in TCP reduces the sending rate after packet loss.",
]
DISTRACTORS = [
    "Grocery list: eggs, bread, milk and a bag of rice.",
    "Notes on the football match schedule for next weekend.",
]


def _seed_note(db, uid, title, text, n):
    doc = KbDocument(user_id=uid, title=title, content_hash=f"hash-{uid}-{n}", status="indexed")
    db.add(doc)
    db.flush()
    db.add(KbChunk(user_id=uid, document_id=doc.id, seq=0, content=text, token_estimate=len(text) // 4))
    return doc


class TestRetrieval:
    def test_precision_at_five_on_labelled_queries(self, client, db_session):
        uid = _uid(_signup(client))
        fts.ensure_fts_schema_for(db_session.get_bind())
        relevant: dict[str, set[int]] = {"photosynthesis": set(), "tcp": set()}
        n = 0
        for text in CLUSTER_PLANTS:
            n += 1
            relevant["photosynthesis"].add(_seed_note(db_session, uid, f"Plant {n}", text, n).id)
        for text in CLUSTER_NETWORK:
            n += 1
            relevant["tcp"].add(_seed_note(db_session, uid, f"Net {n}", text, n).id)
        for text in DISTRACTORS:
            n += 1
            _seed_note(db_session, uid, f"Other {n}", text, n)
        db_session.commit()

        precisions = []
        for query, labelled in relevant.items():
            section = context_service.retrieve_notes(db_session, uid, query, limit=5)
            assert section["status"] == "ok"
            top = [int(i["source"].split(":")[1]) for i in section["items"]][:5]
            precisions.append(sum(1 for d in top if d in labelled) / 5)
        mean_precision = sum(precisions) / len(precisions)
        # Five labelled relevant notes per query, so precision@5 can reach 1.0.
        assert mean_precision >= 0.9, precisions

    def test_retrieval_needs_no_embeddings(self, client, db_session, monkeypatch):
        uid = _uid(_signup(client))
        fts.ensure_fts_schema_for(db_session.get_bind())
        _seed_note(db_session, uid, "Plant 1", CLUSTER_PLANTS[0], 1)
        db_session.commit()

        def _no_embeddings():
            raise AssertionError("keyword retrieval must not load embeddings")

        monkeypatch.setattr(kb_search, "_get_embedding", _no_embeddings)
        section = context_service.retrieve_notes(db_session, uid, "photosynthesis", limit=5)
        assert section["status"] == "ok"
        assert section["items"][0]["label"] == "Note: Plant 1"
        assert section["items"][0]["confidence"] == "confirmed"

    def test_empty_query_and_no_match_are_empty_not_unavailable(self, client, db_session):
        uid = _uid(_signup(client))
        fts.ensure_fts_schema_for(db_session.get_bind())
        assert context_service.retrieve_notes(db_session, uid, "   ")["status"] == "empty"
        assert context_service.retrieve_notes(db_session, uid, "zzqxnotaword")["status"] == "empty"

    def test_other_users_notes_are_never_returned(self, client, db_session):
        uid_a = _uid(_signup(client, "ctx8-a", "ctx8a@test.com"))
        uid_b = _uid(_signup(client, "ctx8-b", "ctx8b@test.com"))
        fts.ensure_fts_schema_for(db_session.get_bind())
        _seed_note(db_session, uid_b, "Private", CLUSTER_PLANTS[0], 1)
        db_session.commit()
        assert context_service.retrieve_notes(db_session, uid_a, "photosynthesis")["status"] == "empty"
