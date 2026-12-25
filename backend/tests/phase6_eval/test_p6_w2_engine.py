"""P6 Wave 2: run the mastery engine over the Wave 0 synthetic histories and compare with ``expected.json``.

Behaviour under test: ``learner_state.topic_state`` (the six-state label from the gate score) against the expected
table. The harness stores mock attempts and answered practice as their own rows, so ``replay`` writes the
observed events the real writers (``mocks.submit_attempt``, ``assessment.grade_interaction``) would have written.
``expected.json`` is not edited to match output. Differences are pinned below with their cause.

Default applied by the orchestrator, owner not yet decided: D11 (one estimator, the gate score) and D35.
"""
from __future__ import annotations

import json

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import histories as H
import runner as R
from app.models import LearningEvent, MockTest, MockTestAttempt, PracticeInteraction, Topic
from app.services.kb import learner_state

LABEL = {
    "not_assessed": "Not assessed",
    "insufficient_evidence": "Insufficient evidence",
    "learning": "Learning",
    "developing": "Developing",
    "proficient": "Proficient",
    "strong": "Strong",
}

# Mismatches that remain after Wave 2, each with its cause. A new mismatch, or one of these disappearing,
# fails the test so the change is noticed and written up.
KNOWN_MISMATCHES = {
    # The table's p_hat (0.709) is the section 5 Beta estimate over all eight items, with practice at 0.7.
    # The D11 gate score looks at the last five results only; they are all correct, so it reads 1.0.
    "S04_consistent_improvement/A: state expected 'Proficient' got 'Strong'",
}
# Pending owner decision D35: the gate score has no elapsed-time term, so S08 reads Strong (the rule 3 answer).
EXPECTED_PENDING = {"S08_missed_study_sessions/A: state expected 'Proficient' got 'Strong'"}


def replay(session) -> None:
    tests = {t.id: json.loads(t.structure_json) for t in session.query(MockTest)}
    for attempt in session.query(MockTestAttempt).order_by(MockTestAttempt.id):
        topic_of = {q["id"]: q["topic_id"] for q in tests[attempt.mock_test_id]["questions"]}
        for question_id, answer in json.loads(attempt.answers).items():
            session.add(LearningEvent(
                user_id=1, topic_id=topic_of[int(question_id)], event_type="quiz",
                value=1.0 if answer == "opt-A" else 0.0,  # unanswered (null) counts wrong, H1
                created_at=attempt.finished_at, evidence_kind="observed", source_type="mock_attempt",
                source_id=attempt.id, event_key=f"mock_item:{attempt.id}:{question_id}",
            ))
    for row in session.query(PracticeInteraction).filter(PracticeInteraction.status == "answered"):
        session.add(LearningEvent(
            user_id=1, topic_id=row.topic_id, event_type="practice", value=1.0 if row.is_correct else 0.0,
            created_at=row.answered_at, evidence_kind="observed", source_type="practice_interaction",
            source_id=row.id, event_key=f"practice:{row.id}",
        ))
    session.commit()


def engine_output() -> dict:
    actual: dict = {}
    for scenario in H.SCENARIOS:
        with R.temp_sqlite() as path:
            R.load(H.build_history(scenario), path)
            engine = create_engine(f"sqlite:///{path}")
            session = sessionmaker(bind=engine)()
            try:
                replay(session)
                ids = {t.name: t.id for t in session.query(Topic)}
                actual[scenario.id] = {}
                for spec in scenario.topics:
                    state = learner_state.topic_state(session, 1, ids[spec.name])
                    actual[scenario.id][spec.key] = {
                        "state": LABEL[state["state"]], "n_raw": state["n_raw"], "n_days": state["n_days"],
                    }
            finally:
                session.close()
                engine.dispose()
    return actual


@pytest.fixture(scope="module")
def comparison():
    expected = R.load_expected()
    failures, pending = R.compare_states(expected, engine_output())
    total = sum(len(sc["topics"]) for sc in expected["scenarios"])
    return total, failures, pending


def test_p6_w2_engine_vs_expected_table(comparison):
    total, failures, pending = comparison
    assert total == 15
    assert set(failures) == KNOWN_MISMATCHES
    assert set(pending) == EXPECTED_PENDING
    # 15 topics: 13 match, 1 mismatch (S04), 1 pending owner decision (S08).
    assert total - len(failures) - len(pending) == 13


def test_p6_w2_counts_match_for_every_topic(comparison):
    """n_raw and n_days agree with the expected table everywhere (only state labels differ)."""
    _, failures, pending = comparison
    assert not [f for f in failures + pending if "n_raw" in f or "n_days" in f]
