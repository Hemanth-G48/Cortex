"""P6-31: a completed plan task closes the loop (``services/kb/study_loop.py`` ``complete_plan_session``).

Completing a task marks it done and logs a ``session`` activity event. It never changes learner state, and it
never counts as observed evidence. The next recommendation changes only after new observed results.
Synthetic users, topics and events only; no model calls.
"""
from __future__ import annotations

import json
from collections import Counter
from datetime import date, datetime, time, timedelta

from app.models import CurriculumSubject, LearningEvent, LearningPlan, LearningTask, Topic, User
from app.services.kb import learner_state
from app.services.kb.mastery import log_event
from app.services.kb.next_action import recommend
from app.services.kb.study_loop import complete_plan_session, start_plan_session


def _user(db, tag="loop") -> int:
    user = User(name=tag, username=tag, email=f"{tag}@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    return user.id


def _observed(db, uid, topic, results, tag) -> None:
    """Observed quiz results: ``results`` is a list of (days_ago, value); each lands at noon on that day."""
    for n, (days_ago, value) in enumerate(results):
        event = log_event(
            db, uid, event_type="quiz", topic_id=topic.id, value=value, evidence_kind="observed",
            source_type="mock_attempt", source_id=n, event_key=f"loop:{tag}:{topic.id}:{n}",
        )
        when = datetime.combine(date.today() - timedelta(days=days_ago), time(12, 0))
        db.query(LearningEvent).filter(LearningEvent.id == event.id).update({LearningEvent.created_at: when})
    db.commit()


def _world(db):
    """One weak topic (three wrong results on three past days, so state is ``learning``) with a roadmap task."""
    uid = _user(db)
    subject = db.query(CurriculumSubject).first()
    topic = Topic(user_id=uid, subject_id=subject.id, name="Alpha", normalized_name="alpha", status="confirmed")
    db.add(topic)
    db.commit()
    _observed(db, uid, topic, [(5, 0.0), (4, 0.0), (3, 0.0)], "seed")
    plan = LearningPlan(user_id=uid, goal="Synthetic goal", status="generated")
    db.add(plan)
    db.flush()
    db.add(LearningTask(plan_id=plan.id, user_id=uid, phase=1, phase_title="P1", sort_order=0,
                        title="Study Alpha", est_time="30m", topics_json=json.dumps(["Alpha"])))
    db.commit()
    return uid, subject, topic, plan


def _snapshot(db, uid, subject_id) -> tuple:
    """Everything the learner state and the next recommendation are built from."""
    states = learner_state.subject_states(db, uid, subject_id)
    return states, recommend(db, uid, limit=3)


def _event_counts(db, uid) -> Counter:
    return Counter(t for (t,) in db.query(LearningEvent.event_type).filter(LearningEvent.user_id == uid).all())


def test_p6_completing_task_no_state_change(db_session):
    db = db_session
    uid, subject, _topic, plan = _world(db)
    session = start_plan_session(db, uid, plan.id)
    db.commit()
    before_state = _snapshot(db, uid, subject.id)
    before_events = _event_counts(db, uid)

    done = complete_plan_session(db, uid, plan.id, session.id)
    db.commit()

    assert done["task_completed"] is True
    assert _snapshot(db, uid, subject.id) == before_state
    # Only the activity event is new. No observed-type event is written.
    assert _event_counts(db, uid) - before_events == Counter({"session": 1})


def test_p6_observed_result_changes_next_recommendation(db_session):
    db = db_session
    uid, subject, topic, plan = _world(db)
    before = _snapshot(db, uid, subject.id)
    session = start_plan_session(db, uid, plan.id)
    db.commit()

    complete_plan_session(db, uid, plan.id, session.id)
    db.commit()
    after_activity = _snapshot(db, uid, subject.id)
    assert after_activity == before  # completing the task alone changes nothing

    # New observed results (three correct answers on three days) are the only input that moves the state.
    _observed(db, uid, topic, [(2, 1.0), (1, 1.0), (0, 1.0)], "loop")
    after_results = _snapshot(db, uid, subject.id)
    assert after_results != after_activity
