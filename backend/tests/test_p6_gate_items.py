"""P6-07: gate observations carry item identity and weight (W4 D-1, D-5; D15, D16).

Behaviour under test: ``services/kb/mastery_policy.py`` (``observed_outcomes``, ``observed_score``,
``evaluate_gate``) and ``services/kb/mastery.py`` (``gate_observations``, via ``topic_gate``).
The older policy tests keep their 2-tuple observations and pass unchanged; the one assertion that pins
the old ``observed_outcomes`` output shape is updated in ``test_kb_mastery_policy.py`` with a reason.
"""
from __future__ import annotations

from datetime import date, timedelta

from app.models import CurriculumSubject, LearningEvent, Topic, User
from app.services.kb import mastery as mastery_service
from app.services.kb import mastery_policy as mp
from app.services.kb.mastery import log_event

D1 = date(2026, 12, 1)
D2 = date(2026, 12, 2)
TODAY = date(2026, 12, 16)


def test_p6_grade_weight_is_0_6():
    rows = [("grade", 0.8, D1, "g1"), ("quiz", 0.8, D1, "q1")]
    assert mp.observed_outcomes(rows) == [(D1, 0.8, 0.6, "g1"), (D1, 0.8, 1.0, "q1")]


def test_p6_grade_weight_lowers_the_score():
    unweighted = mp.observed_score([1.0, 0.0, 1.0])
    weighted = mp.observed_score([1.0, 0.0, 1.0], [0.6, 1.0, 0.6])
    assert weighted < unweighted


def test_p6_three_results_one_item_insufficient():
    """Three results on two days but one item: the distinct-item rule (D15) keeps it open."""
    same = [(D1, 1.0, 1.0, "item-a"), (D1, 1.0, 1.0, "item-a"), (D2, 1.0, 1.0, "item-a")]
    gate = mp.evaluate_gate("memory", same, today=TODAY)
    assert gate["n_raw"] == 3 and gate["n_days"] == 2
    assert gate["cleared"] is False
    assert gate["evidence_ok"] is False
    assert any("distinct" in m for m in gate["missing"])


def test_p6_three_distinct_items_on_two_days_clears():
    distinct = [(D1, 1.0, 1.0, "a"), (D1, 1.0, 1.0, "b"), (D2, 1.0, 1.0, "c")]
    gate = mp.evaluate_gate("memory", distinct, today=TODAY)
    assert gate["cleared"] is True
    assert gate["n_items"] == 3


def test_p6_legacy_observations_without_keys_still_count_each_result():
    """2-tuples (day, value) have no item key: each result is its own item, as before P6-07."""
    legacy = [(D1, 1.0), (D1, 1.0), (D2, 1.0)]
    assert mp.evaluate_gate("memory", legacy, today=TODAY)["cleared"] is True


def _topic(db, uid: int, knowledge_type: str) -> Topic:
    subject = db.query(CurriculumSubject).first()
    topic = Topic(
        user_id=uid, subject_id=subject.id, name="Ordering", normalized_name="ordering",
        status="confirmed", knowledge_type=knowledge_type,
    )
    db.add(topic)
    db.commit()
    return topic


def test_p6_one_question_mocks_do_not_clear_memory_gate(db_session):
    """W4 D-1 regression: three one-question mocks on the same question over two days stay open."""
    user = User(name="gate_user", username="gate_user", email="gate_user@example.test",
                password_hash="x", role="student")
    db_session.add(user)
    db_session.commit()
    uid = user.id
    topic = _topic(db_session, uid, "memory")
    for attempt_id, days_ago in ((1, 0), (2, 0), (3, 1)):
        event = log_event(
            db_session, uid, event_type="quiz", topic_id=topic.id, value=1.0,
            source_type="mock_attempt", source_id=attempt_id, evidence_kind="observed",
            event_key=f"mock_item:{attempt_id}:901",
        )
        db_session.query(LearningEvent).filter(LearningEvent.id == event.id).update(
            {LearningEvent.created_at: _at(days_ago)}
        )
    db_session.commit()
    gate = mastery_service.topic_gate(db_session, uid, db_session.get(Topic, topic.id))
    assert gate["n_raw"] == 3
    assert gate["n_days"] == 2
    assert gate["n_items"] == 1
    assert gate["cleared"] is False


def _at(days_ago: int):
    from datetime import datetime

    now = datetime(2026, 12, 16, 12, 0, 0)
    return now - timedelta(days=days_ago)
