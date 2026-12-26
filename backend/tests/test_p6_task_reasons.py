"""P6-22: every scheduled task carries a ``reason`` built from fixed templates.

The reason names the priority factors (learner-state label, topics it blocks, prerequisites it waits on, exam
proximity, review due) or says why the task sits where it does (no linked topic, edited by the learner, missed and
placed again). The AI call is mocked. Synthetic data only.
"""
from __future__ import annotations

import json
from datetime import date, datetime, timedelta

import pytest

from app.models import CurriculumSubject, LearningEvent, LearningPlan, LearningTask, Topic, TopicDependency, User
from app.services.kb import learning_planner as planner
from app.services.kb import roadmap_schedule as rs
from app.services.kb import study_priority as sp
from app.services.kb.mastery import log_event


@pytest.fixture(autouse=True)
def _no_ai(monkeypatch):
    monkeypatch.setattr(rs, "ai_available", lambda: False)


def _world(db):
    """Weak prerequisite ``Prereq`` -> ``Dependent``; tasks: one per topic, one with no linked topic."""
    user = User(name="rs", username="rs", email="rs@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    subject = db.query(CurriculumSubject).first()
    topics = {}
    for n in ("Prereq", "Dependent"):
        t = Topic(user_id=user.id, subject_id=subject.id, name=n, normalized_name=n.lower(), status="confirmed")
        db.add(t)
        db.flush()
        topics[n] = t
    db.add(TopicDependency(user_id=user.id, subject_id=subject.id, prereq_topic_id=topics["Prereq"].id,
                           postreq_topic_id=topics["Dependent"].id, provenance="manual"))
    db.commit()
    for t in topics.values():
        for i, day in enumerate((14, 15, 16), start=1):
            e = log_event(db, user.id, event_type="quiz", topic_id=t.id, value=0.0, evidence_kind="observed",
                          source_type="mock_attempt", source_id=i, event_key=f"mock_item:{t.id}{i}:{800 + i}")
            db.query(LearningEvent).filter(LearningEvent.id == e.id).update(
                {LearningEvent.created_at: datetime(2026, 12, day, 12, 0, 0)})
    plan = LearningPlan(user_id=user.id, goal="Synthetic goal", status="generated")
    db.add(plan)
    db.flush()
    for i, (title, names) in enumerate([("Study Dependent", ["Dependent"]), ("Study Prereq", ["Prereq"]), ("Read around", [])]):
        db.add(LearningTask(plan_id=plan.id, user_id=user.id, phase=1, phase_title="P1", sort_order=i, title=title,
                            est_time="30m", topics_json=json.dumps(names)))
    db.commit()
    return plan


def _reasons(schedule: dict) -> dict[str, str]:
    return {t["title"]: t.get("reason") for d in schedule["days"] for t in d["tasks"]}


def test_p6_every_task_has_reason(db_session):
    db = db_session
    plan = _world(db)
    got = _reasons(rs.build_schedule(db, plan, daily_hours=2))
    assert len(got) == 3 and all(isinstance(r, str) and r.strip() for r in got.values())
    assert "state learning" in got["Study Prereq"] and "blocks 1 later topic" in got["Study Prereq"]
    assert "waiting on 1 prerequisite" in got["Study Dependent"]
    assert got["Read around"] == sp.NO_LINK_REASON
    # The stored schedule carries the same reasons when read back (no model call, no recompute).
    assert _reasons(rs.schedule_dict(db, plan)) == got


def test_p6_reason_names_edit_and_missed(db_session):
    db = db_session
    plan = _world(db)
    rs.build_schedule(db, plan, daily_hours=1)  # two 30 minute tasks a day: days 0 and 1
    db.commit()
    stored = json.loads(plan.schedule_json)
    first_day = [t["title"] for t in stored["days"][0]["tasks"]]
    later = stored["days"][-1]["tasks"][0]
    planner.update_task(db, plan.user_id, later["task_id"], {"est_time": "20m"})
    for d in stored["days"]:  # the first day has passed; its tasks are still undone
        d["date"] = (date.fromisoformat(d["date"]) - timedelta(days=1)).isoformat()
    plan.schedule_json = json.dumps(stored)
    db.commit()

    out = rs.build_schedule(db, plan, daily_hours=2)
    got = _reasons(out["proposed"])
    assert all(r and r.strip() for r in got.values()) and len(got) == 3
    for title in first_day:
        assert "missed" in got[title] and "placed again" in got[title]
    assert "you edited it" in got[later["title"]]
    accepted = rs.accept_proposal(db, plan)
    assert all(r and r.strip() for r in _reasons(accepted).values())


def test_p6_ai_path_tasks_have_reasons(db_session, monkeypatch):
    db = db_session
    plan = _world(db)
    ids = [t.id for t in db.query(LearningTask).filter_by(plan_id=plan.id).order_by(LearningTask.sort_order)]
    monkeypatch.setattr(rs, "ai_available", lambda: True)
    monkeypatch.setattr(rs, "generate_json", lambda *a, **k: {"days": [{"day": 1, "task_ids": ids}]})  # mocked model
    out = rs.build_schedule(db, plan, mode="ai_instruction", instruction="one hour every evening")
    assert out["engine"] == "ai"
    assert len(_reasons(out)) == 3 and all(r and r.strip() for r in _reasons(out).values())
