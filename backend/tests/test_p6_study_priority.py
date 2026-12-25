"""P6-18: one priority order for study tasks (``services/kb/study_priority.py``).

``rank_topics`` is pure. ``roadmap_schedule._ordered_tasks`` and ``plans._topic_weight`` read it through the
learner state. Study minutes and self-ratings are never an input. Synthetic users, topics and events only.
"""
from __future__ import annotations

import inspect
import json
from datetime import date, datetime, timedelta

from app.models import (
    Course,
    CurriculumSubject,
    Exam,
    LearningEvent,
    LearningPlan,
    LearningTask,
    Topic,
    TopicDependency,
    User,
)
from app.services.kb import roadmap_schedule as rs
from app.services.kb import study_priority as sp
from app.services.kb.mastery import log_event

D1, D2, D3 = date(2026, 12, 14), date(2026, 12, 15), date(2026, 12, 16)
LEARNING = [(D1, 0.0), (D2, 0.0), (D3, 0.0)]  # 3 wrong observed results on 3 days: state learning


def _item(key, state="learning", confidence=0.5, blocks=0, unmet=0, exam_days=None, review_priority=0.0) -> dict:
    return {"key": key, "state": state, "confidence": confidence, "blocks": blocks, "unmet": unmet,
            "exam_days": exam_days, "review_priority": review_priority}


def _keys(items) -> list:
    return [r["key"] for r in sp.rank_topics(items)]


def test_p6_priority_prefers_prereq_gap():
    # Same weak state: the topic that blocks later topics goes before the topic that is waiting on a prerequisite.
    items = [_item("dependent", unmet=1), _item("plain"), _item("prereq", blocks=2)]
    assert _keys(items) == ["prereq", "plain", "dependent"]
    ranked = {r["key"]: r for r in sp.rank_topics(items)}
    assert "blocks 2 later topics" in ranked["prereq"]["reason"]
    assert "waiting on 1 prerequisite" in ranked["dependent"]["reason"]


def test_p6_priority_prefers_upcoming_exam():
    assert _keys([_item("far", exam_days=40), _item("near", exam_days=3)]) == ["near", "far"]
    assert _keys([_item("later", exam_days=20), _item("sooner", exam_days=5)]) == ["sooner", "later"]
    ranked = {r["key"]: r for r in sp.rank_topics([_item("near", exam_days=3), _item("none")])}
    assert "exam in 3 days" in ranked["near"]["reason"]
    assert "exam" not in ranked["none"]["reason"]


def test_p6_priority_state_and_review_order():
    items = [_item("strong", state="strong"), _item("learning", state="learning"), _item("prof", state="proficient")]
    assert _keys(items) == ["learning", "prof", "strong"]
    # A due review lifts a topic when everything else is equal; ties keep the input (roadmap) order.
    assert _keys([_item("a"), _item("b", review_priority=0.5)]) == ["b", "a"]
    assert _keys([_item("a"), _item("b")]) == ["a", "b"]


def test_p6_priority_time_insensitive(db_session):
    """Study minutes and self-ratings move nothing: the pure inputs have no time term and the DB read ignores activity."""
    assert not [p for p in inspect.signature(sp.rank_topics).parameters if "minute" in p or "time" in p]
    db = db_session
    uid, topics = _world(db)
    before = sp.topic_priorities(db, uid, list(topics.values()))
    for topic in topics.values():
        for _ in range(12):
            log_event(db, uid, event_type="study", topic_id=topic.id, value=60.0)
            log_event(db, uid, event_type="session", topic_id=topic.id, value=25.0)
            log_event(db, uid, event_type="revision", topic_id=topic.id, value=1.0)
    db.commit()
    assert sp.topic_priorities(db, uid, list(topics.values())) == before


# --- DB-level -------------------------------------------------------------------------------------


def _user(db, tag="sp") -> int:
    user = User(name=tag, username=tag, email=f"{tag}@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    return user.id


def _topic(db, uid, subject_id, name) -> Topic:
    topic = Topic(user_id=uid, subject_id=subject_id, name=name, normalized_name=name.lower(), status="confirmed")
    db.add(topic)
    db.commit()
    return topic


def _observed(db, uid, topic, results):
    for i, (day, value) in enumerate(results, start=1):
        event = log_event(
            db, uid, event_type="quiz", topic_id=topic.id, value=value, evidence_kind="observed",
            source_type="mock_attempt", source_id=i, event_key=f"mock_item:{topic.id}{i}:{700 + i}",
        )
        db.query(LearningEvent).filter(LearningEvent.id == event.id).update(
            {LearningEvent.created_at: datetime(day.year, day.month, day.day, 12, 0, 0)}
        )
    db.commit()


def _world(db):
    """User with a weak prerequisite ``Prereq`` that blocks ``Dependent`` (also weak), and an unrelated ``Other``."""
    uid = _user(db)
    subject = db.query(CurriculumSubject).first()
    topics = {n: _topic(db, uid, subject.id, n) for n in ("Dependent", "Prereq", "Other")}
    db.add(TopicDependency(user_id=uid, subject_id=subject.id, prereq_topic_id=topics["Prereq"].id,
                           postreq_topic_id=topics["Dependent"].id, provenance="manual"))
    db.commit()
    for topic in topics.values():
        _observed(db, uid, topic, LEARNING)
    return uid, topics


def _plan(db, uid, titles_topics) -> LearningPlan:
    plan = LearningPlan(user_id=uid, goal="Synthetic goal", status="generated")
    db.add(plan)
    db.flush()
    for order, (title, topic_names) in enumerate(titles_topics):
        db.add(LearningTask(plan_id=plan.id, user_id=uid, phase=1, phase_title="P1", sort_order=order,
                            title=title, est_time="30m", topics_json=json.dumps(topic_names)))
    db.commit()
    return plan


def test_p6_priority_db_prefers_prereq_gap_and_orders_tasks(db_session):
    db = db_session
    uid, _topics = _world(db)
    # Roadmap order puts the dependent first; learner state puts the prerequisite it waits on first.
    plan = _plan(db, uid, [("Study Dependent", ["Dependent"]), ("Study Prereq", ["Prereq"]), ("Study Other", ["Other"])])
    titles = [t.title for t in rs._ordered_tasks(db, plan, ranked=True)]
    assert titles.index("Study Prereq") < titles.index("Study Dependent")


def test_p6_priority_db_exam_lifts_topics_of_that_subject(db_session):
    db = db_session
    uid = _user(db, "spx")
    s1 = db.query(CurriculumSubject).first()
    s2 = CurriculumSubject(program_id=s1.program_id, name="Second subject", code="SEC-2")
    db.add(s2)
    db.commit()
    a, b = _topic(db, uid, s1.id, "NoExamTopic"), _topic(db, uid, s2.id, "ExamTopic")
    course = Course(title="Course", user_id=uid, curriculum_subject_id=s2.id)
    db.add(course)
    db.flush()
    db.add(Exam(title="Final", course_id=course.id, date=date.today() + timedelta(days=4)))
    db.commit()
    got = sp.topic_priorities(db, uid, [a, b])
    assert got[b.id]["score"] > got[a.id]["score"]
    assert "exam in 4 days" in got[b.id]["reason"]


def test_p6_priority_unmatched_task_keeps_roadmap_position(db_session):
    db = db_session
    uid = _user(db, "spu")
    plan = _plan(db, uid, [("First", ["no such topic"]), ("Second", []), ("Third", ["also none"])])
    assert [t.title for t in rs._ordered_tasks(db, plan, ranked=True)] == ["First", "Second", "Third"]


def test_p6_exam_prep_weight_reads_learner_state(db_session):
    from app.services.kb import learner_state
    from app.services.kb import plans

    db = db_session
    uid = _user(db, "spw")
    subject = db.query(CurriculumSubject).first()
    weak, strong, quiet = (_topic(db, uid, subject.id, n) for n in ("Weak", "Strong", "Quiet"))
    _observed(db, uid, weak, LEARNING)
    _observed(db, uid, strong, [(D1, 1.0), (D2, 1.0), (D3, 1.0), (D3, 1.0), (D3, 1.0)])
    for _ in range(10):  # study time on the quiet topic is not evidence
        log_event(db, uid, event_type="study", topic_id=quiet.id, value=60.0)
    db.commit()

    def weights():
        states = {s["topic_id"]: s for s in learner_state.subject_states(db, uid, subject.id)}
        return {t.name: plans._topic_weight(t, states) for t in (weak, strong, quiet)}

    w = weights()
    assert w["Weak"] > w["Quiet"] > w["Strong"]  # quiet = unassessed: uncertain, between weak and strong
    assert w["Quiet"] == plans._topic_weight(quiet, {})  # same as a topic with no history at all
