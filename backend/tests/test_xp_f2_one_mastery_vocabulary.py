"""XP-F2: the user-facing mastery label is the gate state (``mastery_policy.state_for``), never the legacy
``mastery.classify`` label (weak / medium / strong / unknown).

Synthetic user, topics and observed results only. A topic with insufficient evidence is labelled
``insufficient_evidence`` (not ``weak``, not ``unknown``), and the weak lists carry the same label as
the gate state they were built from.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from app.models import CurriculumSubject, LearningEvent, Topic, User
from app.services.kb import weekly_review
from app.services.kb.mastery import gates_for_topics, mastery_by_topic, mastery_payload, observation_rows, progress_payload
from app.services.kb.mastery_policy import STATES


def _user(db, tag: str) -> int:
    user = User(name=tag, username=tag, email=f"{tag}@example.test", password_hash="x", role="student")
    db.add(user)
    db.commit()
    return user.id


def _topic(db, uid: int, name: str, subject_id: int) -> Topic:
    topic = Topic(user_id=uid, subject_id=subject_id, name=name, normalized_name=name.lower(), status="confirmed")
    db.add(topic)
    db.commit()
    return topic


def _observe(db, uid: int, topic_id: int, values_days_ago: list[tuple[float, int]], tag: str) -> None:
    """Observed quiz results at the given (value, days ago), each a distinct item."""
    now = datetime.now(UTC).replace(tzinfo=None)
    for n, (value, days_ago) in enumerate(values_days_ago, start=1):
        db.add(LearningEvent(
            user_id=uid, topic_id=topic_id, event_type="quiz", value=float(value), evidence_kind="observed",
            event_key=f"xp-f2-{tag}-{n}", source_type="quiz", source_id=n,
            created_at=now - timedelta(days=days_ago, hours=1),
        ))
    db.commit()


def _world(db):
    """One user, one subject: ``fresh`` has one observed result, ``learning`` has three low results over two days."""
    uid = _user(db, "xp-f2")
    subject = db.query(CurriculumSubject).first()
    fresh = _topic(db, uid, "Fresh", subject.id)
    learning = _topic(db, uid, "Learning", subject.id)
    _observe(db, uid, fresh.id, [(0.2, 0)], "fresh")
    _observe(db, uid, learning.id, [(0.0, 0), (0.0, 1), (0.0, 2)], "learning")
    return uid, subject, fresh, learning


def _gate_state(db, uid: int, topic: Topic) -> str:
    return gates_for_topics(db, uid, [topic])[topic.id]["state"]


def test_xp_f2_legacy_label_is_not_emitted_for_insufficient_evidence(db_session):
    """One observed result: the gate says insufficient_evidence; the legacy label said unknown."""
    uid, _subject, fresh, _learning = _world(db_session)
    assert _gate_state(db_session, uid, fresh) == "insufficient_evidence"
    row = mastery_by_topic(db_session, uid, [fresh.id])[fresh.id]
    assert row["classification"] == "insufficient_evidence"
    assert row["state"] == "insufficient_evidence"


def test_xp_f2_weak_list_labels_match_the_gate_and_never_say_weak(db_session):
    """Today's and the weekly review's weak list: a learning topic is labelled learning, not weak."""
    uid, _subject, fresh, learning = _world(db_session)
    assert _gate_state(db_session, uid, learning) == "learning"
    entries = {e["topic_id"]: e for e in weekly_review._weak_topics(db_session, uid)}
    assert entries[learning.id]["classification"] == "learning"
    assert entries[learning.id]["state"] == "learning"
    # One result: still listed (as before), but labelled with the gate state, not unknown.
    assert entries[fresh.id]["classification"] == "insufficient_evidence"
    assert entries[fresh.id]["state"] == "insufficient_evidence"


def test_xp_f2_progress_counts_follow_gate_states(db_session):
    """Subject progress counts: topics_weak counts the learning band, topics_unknown the insufficient ones."""
    uid, _subject, fresh, learning = _world(db_session)
    payload = progress_payload(db_session, uid, [fresh.id, learning.id])
    assert payload["topics_weak"] == 1
    assert payload["topics_unknown"] == 1
    assert payload["mastery"][learning.id]["classification"] == "learning"
    assert payload["mastery"][fresh.id]["classification"] == "insufficient_evidence"


def test_xp_f2_subject_mastery_payload_uses_only_gate_states(db_session):
    """GET /api/kb/mastery: every topic label and the subject label come from the gate vocabulary."""
    uid, subject, fresh, learning = _world(db_session)
    payload = mastery_payload(db_session, uid, subject=subject.id)
    labels = {t["topic_id"]: t["classification"] for t in payload["topics"]}
    assert labels == {fresh.id: "insufficient_evidence", learning.id: "learning"}
    assert payload["topics_weak"] == 1
    assert payload["topics_unknown"] == 1
    assert payload["classification"] in STATES
    # Numeric scores stay as they were.
    assert payload["topics"][0]["score"] == mastery_by_topic(db_session, uid, [fresh.id])[fresh.id]["score"]


def test_xp_f2_observation_rows_are_loaded_once_for_the_weak_list_and_gate(db_session):
    """The score and the gate are computed from one set of observed rows, so they cannot disagree."""
    uid, _subject, fresh, learning = _world(db_session)
    rows = observation_rows(db_session, uid, [fresh.id, learning.id])
    per_topic = mastery_by_topic(db_session, uid, [fresh.id, learning.id], rows=rows)
    assert per_topic[learning.id]["state"] == gates_for_topics(
        db_session, uid, [learning], rows=rows)[learning.id]["state"]


def test_xp_f2_practice_candidates_use_the_gate_weak_band(db_session):
    """A learning-state topic with an approved practice set is a practice candidate, labelled with its gate state."""
    from app.models import PracticeQuestion
    from app.services.kb import recommendations

    uid, _subject, fresh, learning = _world(db_session)
    db_session.add(PracticeQuestion(
        user_id=uid, topic_id=learning.id, question="Q?", answer="A", status="approved", question_hash="xp-f2-q1",
    ))
    db_session.commit()
    candidates = [c for c in recommendations._practice_candidates(db_session, uid) if c["target"] == learning.id]
    assert len(candidates) == 1
    assert candidates[0]["facts"] == {"classification": "learning"}
