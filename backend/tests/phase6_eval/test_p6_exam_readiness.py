"""P6-27: transparent exam readiness (D20). Buckets, never a grade.

Behaviour under test: ``exam_readiness.readiness_for_subject``. It runs over the Wave 0 synthetic histories
(``histories.py``) through the Wave 2 replay, and each topic's bucket is compared with ``expected.json``.
The expected bucket is derived here from the expected state and recommendation, with a literal mapping written in
this file rather than imported from the product code. Existing coverage: ``test_p6_w2_engine.py`` checks the states;
no test covered readiness buckets before this file (``test_kb_forecast.py`` covers the deprecated forecast score).
"""
from __future__ import annotations

import copy

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import histories as H
import runner as R
from app.models import Course
from app.models.grade import CourseWeight
from app.services.kb import exam_readiness
from app.services.kb.exam_readiness import WHAT_IF_SCENARIOS, what_if
from test_p6_w2_engine import replay

# Expected bucket per expected state label (default applied by the orchestrator, owner not yet decided).
EXPECTED_BUCKET_OF_STATE = {
    "Not assessed": "insufficient_evidence",
    "Insufficient evidence": "insufficient_evidence",
    "Learning": "weak",
    "Developing": "weak",
    "Proficient": "strong",
    "Strong": "strong",
}
BUCKETS = ("strong", "weak", "insufficient_evidence", "prerequisite_gaps")

# Bucket mismatches with their cause. A new or vanished one fails the test so it is noticed and written up.
KNOWN_BUCKET_MISMATCHES: set = set()


def _scenario(scenario_id: str):
    return next(s for s in H.SCENARIOS if s.id == scenario_id)


def _run(scenario_id: str, setup=None, subject_id: int = 1):
    """Load one synthetic history into a temp DB, replay it, and return the readiness for ``subject_id``."""
    with R.temp_sqlite() as path:
        R.load(H.build_history(_scenario(scenario_id)), path)
        engine = create_engine(f"sqlite:///{path}")
        session = sessionmaker(bind=engine)()
        try:
            replay(session)
            if setup:
                setup(session)
            return exam_readiness.readiness_for_subject(session, 1, subject_id)
        finally:
            session.close()
            engine.dispose()


def _keys(scenario_id: str, readiness: dict, bucket: str) -> list[str]:
    """Topic keys (A, DEP, ...) in one bucket, mapped from the topic names in the response."""
    key_of_name = {spec.name: spec.key for spec in _scenario(scenario_id).topics}
    return [key_of_name[item["name"]] for item in readiness["buckets"][bucket]]


def _all_keys(obj):
    if isinstance(obj, dict):
        for key, value in obj.items():
            yield str(key)
            yield from _all_keys(value)
    elif isinstance(obj, list):
        for value in obj:
            yield from _all_keys(value)


def test_p6_readiness_sparse_all_insufficient():
    # S02: one lucky success plus self-ratings. Self-ratings are not evidence (D3), so the topic stays insufficient.
    readiness = _run("S02_sparse_evidence")
    assert readiness["buckets"]["strong"] == []
    assert readiness["buckets"]["weak"] == []
    assert _keys("S02_sparse_evidence", readiness, "insufficient_evidence") == ["A"]
    assert readiness["confidence"] == "low"


def test_p6_readiness_strong_performance():
    # S04: consistent improvement, quiz and practice mixed. Expected state Proficient maps to the strong bucket.
    readiness = _run("S04_consistent_improvement")
    assert _keys("S04_consistent_improvement", readiness, "strong") == ["A"]
    assert readiness["buckets"]["weak"] == []


def test_p6_readiness_weak_coverage():
    # S05: performance deteriorates. The topic is Learning, so it falls in the weak bucket.
    readiness = _run("S05_performance_deterioration")
    assert _keys("S05_performance_deterioration", readiness, "weak") == ["A"]
    assert readiness["buckets"]["strong"] == []


def test_p6_readiness_missing_weighting_flagged():
    readiness = _run("S04_consistent_improvement")
    assert readiness["weighting"] == "unknown"
    assert any("weighting" in note for note in readiness["data_limitations"])


def test_p6_readiness_weighting_known_when_course_weights_exist():
    def add_weights(session):
        course = Course(title="Synthetic course", user_id=1, curriculum_subject_id=1)
        session.add(course)
        session.flush()
        session.add(CourseWeight(course_id=course.id, name="Exam", weight=60.0))
        session.commit()

    readiness = _run("S04_consistent_improvement", setup=add_weights)
    assert readiness["weighting"] == "known"
    assert not any("weighting" in note for note in readiness["data_limitations"])


def test_p6_readiness_insufficient_history_no_output():
    # A subject with no topics gives an empty answer: no bucket entries, no confidence, a stated limitation.
    readiness = _run("S01_cold_start", subject_id=999)
    assert readiness["topic_count"] == 0
    assert all(readiness["buckets"][b] == [] for b in BUCKETS)
    assert readiness["confidence"] == "none"
    assert readiness["data_limitations"]


def test_p6_readiness_response_has_no_grade_field():
    readiness = _run("S04_consistent_improvement")
    forbidden = ("percent", "grade", "score", "pct", "probability")
    assert not [k for k in _all_keys(readiness) if any(word in k.lower() for word in forbidden)]


def test_p6_readiness_prerequisite_gap_is_its_own_bucket():
    # S07: DEP is Strong on its own evidence, but its prerequisite PRE is still open (D18), so it is not strong.
    readiness = _run("S07_topic_dependencies")
    assert _keys("S07_topic_dependencies", readiness, "prerequisite_gaps") == ["DEP"]
    assert "DEP" not in _keys("S07_topic_dependencies", readiness, "strong")


def test_p6_readiness_bucket_matches_expected_table():
    expected = R.load_expected()
    mismatches, matches = [], 0
    for sc in expected["scenarios"]:
        readiness = _run(sc["id"])
        actual = {}
        for bucket in BUCKETS:
            for key in _keys(sc["id"], readiness, bucket):
                actual[key] = bucket
        for key, exp in sc["topics"].items():
            want = "prerequisite_gaps" if exp["recommendation"] == "blocked" else EXPECTED_BUCKET_OF_STATE[exp["state"]]
            got = actual.get(key)
            if got == want:
                matches += 1
            else:
                mismatches.append(f"{sc['id']}/{key}: bucket expected {want!r} got {got!r}")
    total = sum(len(sc["topics"]) for sc in expected["scenarios"])
    assert matches + len(mismatches) == total
    assert set(mismatches) == KNOWN_BUCKET_MISMATCHES, mismatches


# --- P6-28: what-if estimates (spec 8.3, optional) ---


def test_p6_what_if_labelled_estimate():
    readiness = _run("S03_conflicting_results")
    for scenario in WHAT_IF_SCENARIOS:
        out = what_if(readiness, scenario)
        assert out["estimate"] is True
        assert out["persisted"] is False
        assert out["scenario"] == scenario
        assert out["method"] == readiness["method"]
    assert set(WHAT_IF_SCENARIOS) == {"complete_due_revision", "less_study_time"}
    with pytest.raises(ValueError):
        what_if(readiness, "guess_the_grade")


def test_p6_what_if_persists_nothing():
    with R.temp_sqlite() as path:
        R.load(H.build_history(_scenario("S05_performance_deterioration")), path)
        engine = create_engine(f"sqlite:///{path}")
        session = sessionmaker(bind=engine)()
        try:
            replay(session)
            before = R.db_digest(path)
            readiness = exam_readiness.readiness_for_subject(session, 1, 1)
            snapshot = copy.deepcopy(readiness)
            for scenario in WHAT_IF_SCENARIOS:
                what_if(readiness, scenario)
            assert readiness == snapshot  # the input is not changed
            assert not session.new and not session.dirty and not session.deleted
            assert R.db_digest(path) == before
        finally:
            session.close()
            engine.dispose()


def test_p6_what_if_less_study_time_reaches_at_most_half():
    readiness = _run("S03_conflicting_results")
    out = what_if(readiness, "less_study_time")
    assert out["reachable"] <= out["topics_needing_work"] * 0.5
    assert out["reachable"] + out["out_of_reach"] == out["topics_needing_work"]
