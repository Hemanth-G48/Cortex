"""P8 W-M (G5): the weak-topic route and Today's weak list use the rank_topics study-priority order (P6-18).

Synthetic user, topics and events only. The world is the harness G5 fixture (followup_scenarios.json, "order"):
the mastery sort put the unassessed topics first, which is not the one study order.
"""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta

from app.models import Course, CurriculumSubject, Exam, Topic, TopicDependency, User
from app.models.kb.learning_event import LearningEvent
from app.routers import kb_study
from app.services.kb import study_priority as sp
from app.services.kb import weekly_review
from app.services.kb.mastery import mastery_by_topic

# (name, prerequisite, [(days ago, value), ...]) as in followup_scenarios.json, order
TOPICS = [
    ("Fractions", None, [(1, 0.2), (2, 0.3), (3, 0.25), (3, 0.3)]),
    ("Decimals", None, [(1, 0.4), (2, 0.35), (4, 0.3)]),
    ("Ratios", None, []),
    ("Percent", "Fractions", []),
    ("Algebra", None, [(1, 0.95), (2, 0.9), (3, 0.92), (4, 0.9)]),
]


def _world(db):
    user = User(name="w-m-order", username="w-m-order", email="w-m-order@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    uid = user.id
    subject = db.query(CurriculumSubject).first()
    now = datetime.now(UTC).replace(tzinfo=None)
    ids: dict[str, Topic] = {}
    for name, _prereq, _obs in TOPICS:
        topic = Topic(user_id=uid, subject_id=subject.id, name=name, normalized_name=name.lower(), status="confirmed")
        db.add(topic)
        db.commit()
        ids[name] = topic
    for name, prereq, obs in TOPICS:
        if prereq:
            db.add(TopicDependency(user_id=uid, subject_id=subject.id, prereq_topic_id=ids[prereq].id,
                                   postreq_topic_id=ids[name].id, provenance="manual"))
        for n, (days_ago, value) in enumerate(obs, start=1):
            db.add(LearningEvent(
                user_id=uid, topic_id=ids[name].id, event_type="quiz", value=float(value), evidence_kind="observed",
                event_key=f"w-m-{name}-{n}", source_type="quiz", source_id=n,
                created_at=now - timedelta(days=days_ago, hours=1),
            ))
    course = Course(title="Order course", user_id=uid, status="Not started", curriculum_subject_id=subject.id)
    db.add(course)
    db.flush()
    db.add(Exam(title="Order exam", course_id=course.id, date=date.today() + timedelta(days=5), status="Not started"))
    db.commit()
    return user, list(ids.values())


def _expected_weak_order(db, uid, topics, weak_ids):
    """rank_topics order restricted to the weak list: the study-priority score, descending, ties by topic id."""
    pri = sp.topic_priorities(db, uid, topics)
    return [t.id for t in sorted(topics, key=lambda t: -pri[t.id]["score"]) if t.id in weak_ids]


def test_weak_topic_route_follows_rank_topics(db_session):
    db = db_session
    user, topics = _world(db)
    mastery = mastery_by_topic(db, user.id, [t.id for t in topics])
    weak_ids = {t.id for t in topics if mastery[t.id]["classification"] in ("weak", "unknown")}
    mastery_order = sorted(weak_ids, key=lambda i: mastery[i]["score"])

    body = kb_study.weak_topics(subject_id=None, limit=50, current_user=user, db=db)
    route = [item["topic_id"] for item in body["items"]]

    assert route == _expected_weak_order(db, user.id, topics, weak_ids)
    assert route != mastery_order, "the fixture must separate the study order from the mastery sort"
    assert body["total"] == len(weak_ids)


def test_today_weak_areas_follow_rank_topics(db_session):
    db = db_session
    user, topics = _world(db)
    mastery = mastery_by_topic(db, user.id, [t.id for t in topics])
    weak_ids = {t.id for t in topics if mastery[t.id]["classification"] in ("weak", "unknown")}

    weak = [item["topic_id"] for item in weekly_review._weak_topics(db, user.id, limit=50)]

    assert weak == _expected_weak_order(db, user.id, topics, weak_ids)
