"""Golden test for learning analytics (P6-29 performance work, branch phase6-w6-perf).

Records the exact ``analytics_for_user`` response, the ``learner_state.subject_states`` payloads and the readiness
buckets on a deterministic synthetic dataset, and checks them against ``tests/fixtures/p6_learning_analytics_golden.json``.
Any optimisation of the read path must leave that file byte-for-byte equal after normalisation.

To re-record (only when an output change is intended and reviewed): ``P6_RECORD_GOLDEN=1 pytest <this file>``.
Synthetic rows only; no model calls. ``evaluate_gate`` and ``revision_queue`` read ``date.today()``; the dataset only
uses defer dates in 2099, and the snapshot only includes fields that do not depend on the real date.
"""
from __future__ import annotations

import json
import os
import random
from datetime import date, datetime, timedelta
from pathlib import Path

from app.models import CurriculumSubject, LearningEvent, Topic, User
from app.models.kb.learning_plan import LearningPlan, LearningTask
from app.models.kb.mastery_override import MasteryOverride
from app.models.kb.practice_interaction import PracticeInteraction
from app.models.kb.revision_schedule import RevisionSchedule
from app.models.kb.topic_dependency import TopicDependency
from app.services.kb import exam_readiness, learner_state, learning_analytics

NOW = datetime(2026, 3, 2, 12, 0, 0)
GOLDEN = Path(__file__).parent / "fixtures" / "p6_learning_analytics_golden.json"
SEED = 20260302
SUBJECTS, TOPICS_PER_SUBJECT, EVENTS_PER_TOPIC = 3, 8, 60
EVENT_MIX = (
    ("practice", 25), ("quiz", 10), ("grade", 5), ("revision", 10),
    ("study", 25), ("session", 10), ("lab", 5),
)


def build_dataset(db, *, subjects: int, topics_per_subject: int, events_per_topic: int, seed: int = SEED):
    """Deterministic synthetic user: topics, prerequisites, overrides, revision schedule, practice, events, tasks.

    Returns ``(user_id, subject_ids, topic_ids)``. Rows are added in bulk, so it scales to the benchmark size.
    """
    rng = random.Random(seed)
    user = User(name="golden", username="golden", email="golden@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    uid = user.id
    subject_ids = [s.id for s in db.query(CurriculumSubject).order_by(CurriculumSubject.id).limit(subjects).all()]
    assert len(subject_ids) == subjects, "seeded catalogue has fewer curriculum subjects than the dataset needs"

    topic_ids: list[int] = []
    per_subject: dict[int, list[Topic]] = {}
    for si, sid in enumerate(subject_ids):
        rows = []
        for k in range(topics_per_subject):
            kt = "memory" if k % 3 == 0 else "concept"
            rows.append(Topic(user_id=uid, subject_id=sid, name=f"S{si} T{k}", normalized_name=f"s{si} t{k}",
                              status="confirmed", knowledge_type=kt))
        db.add_all(rows)
        db.flush()
        per_subject[sid] = rows
        topic_ids.extend(t.id for t in rows)
    db.commit()

    for sid, rows in per_subject.items():  # every k % 3 == 1 topic depends on the one before it
        for k in range(1, len(rows)):
            if k % 3 == 1:
                db.add(TopicDependency(user_id=uid, subject_id=sid, prereq_topic_id=rows[k - 1].id,
                                       postreq_topic_id=rows[k].id, provenance="manual"))
    first = per_subject[subject_ids[0]]
    db.add(MasteryOverride(user_id=uid, topic_id=first[0].id, action="master", reason="golden"))
    db.add(MasteryOverride(user_id=uid, topic_id=per_subject[subject_ids[-1]][5].id, action="defer",
                           reason="golden", defer_until=date(2099, 1, 1)))
    db.add(MasteryOverride(user_id=uid, topic_id=per_subject[subject_ids[-1]][7].id, action="defer", reason="golden"))

    for i, tid in enumerate(topic_ids):
        if i % 3 == 2:
            continue  # some topics never enter the revision schedule
        last = NOW - timedelta(days=rng.randint(1, 40)) if i % 2 == 0 else None
        db.add(RevisionSchedule(
            user_id=uid, topic_id=tid, interval_days=rng.randint(1, 30),
            due_date=NOW + timedelta(days=rng.randint(-40, 15)), last_reviewed_at=last,
            stability=rng.uniform(1.0, 30.0) if last else None, difficulty=rng.uniform(1.0, 9.0) if last else None,
            state=2 if last else None,
        ))
    db.commit()

    types = [t for t, _ in EVENT_MIX]
    weights = [w for _, w in EVENT_MIX]
    events: list[LearningEvent] = []
    answers: list[tuple[PracticeInteraction, LearningEvent]] = []
    for tid in topic_ids:
        for n in range(events_per_topic):
            etype = rng.choices(types, weights)[0]
            when = NOW - timedelta(days=rng.randint(0, 90), minutes=rng.randint(0, 1439))
            value = rng.choice([0.2, 0.4, 0.6, 0.8, 1.0]) if etype == "revision" else round(rng.random(), 3)
            if etype == "practice":
                pi = PracticeInteraction(
                    user_id=uid, question_id=rng.randint(1, 12), topic_id=tid, status="answered",
                    is_correct=rng.random() < 0.6, verdict_source=rng.choice(["deterministic", "deterministic", "judge"]),
                    answered_at=when, idempotency_key=f"golden:{tid}:{n}",
                )
                answers.append((pi, LearningEvent(user_id=uid, topic_id=tid, event_type=etype, value=value,
                                                  evidence_kind="observed", created_at=when)))
                continue
            key = f"mock_item:{tid}:{n}" if etype == "quiz" and n % 4 == 0 else None
            events.append(LearningEvent(user_id=uid, topic_id=tid, event_type=etype, value=value, event_key=key,
                                        evidence_kind="observed" if etype in ("quiz", "grade") else None,
                                        created_at=when))
    db.add_all([pi for pi, _ in answers])
    db.flush()
    for pi, ev in answers:
        ev.source_type, ev.source_id = "practice_interaction", pi.id
    events.extend(ev for _, ev in answers)
    db.add_all(events)

    plan = LearningPlan(user_id=uid, goal="Golden course")
    db.add(plan)
    db.flush()
    for i in range(20):
        db.add(LearningTask(plan_id=plan.id, user_id=uid, title=f"Task {i}", done=(i % 3 != 0),
                            created_at=NOW - timedelta(days=rng.randint(0, 60))))
    db.commit()
    return uid, subject_ids, topic_ids


def snapshot(db, uid: int, subject_ids: list[int], topic_ids: list[int]) -> dict:
    """Everything the analytics read path returns, normalised to plain JSON types."""
    out = {
        "analytics": learning_analytics.analytics_for_user(db, uid, now=NOW),
        "subject_states": {str(s): learner_state.subject_states(db, uid, s, now=NOW) for s in subject_ids},
        "topic_states": {str(t): learner_state.topic_state(db, uid, t, now=NOW) for t in topic_ids},
        "readiness_buckets": {str(s): exam_readiness.readiness_for_subject(db, uid, s)["buckets"] for s in subject_ids},
    }
    return json.loads(json.dumps(out, default=str, sort_keys=True))


def test_p6_analytics_golden_matches_recorded_output(db_session):
    uid, subject_ids, topic_ids = build_dataset(
        db_session, subjects=SUBJECTS, topics_per_subject=TOPICS_PER_SUBJECT, events_per_topic=EVENTS_PER_TOPIC,
    )
    actual = snapshot(db_session, uid, subject_ids, topic_ids)

    # The dataset must exercise the metrics, or the golden proves nothing.
    metrics = actual["analytics"]["metrics"]
    assert metrics["practice_accuracy"]["value"] is not None
    assert metrics["revision_completion"]["value"] is not None
    assert metrics["mastery_trend"]["value"]
    assert any(s["state"] == "strong" or s["state"] == "proficient" for states in actual["subject_states"].values()
               for s in states)
    assert any(b for buckets in actual["readiness_buckets"].values() for b in buckets["prerequisite_gaps"])

    if os.environ.get("P6_RECORD_GOLDEN") == "1":
        GOLDEN.parent.mkdir(parents=True, exist_ok=True)
        GOLDEN.write_text(json.dumps(actual, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    expected = json.loads(GOLDEN.read_text(encoding="utf-8"))
    assert actual == expected
