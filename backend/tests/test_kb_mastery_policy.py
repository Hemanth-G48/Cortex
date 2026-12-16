"""GAP-01 — pure mastery-gate policy (``services/kb/mastery_policy.py``).

Gate thresholds per knowledge type, the evidence minimum (3 observed results on
2 distinct days — Phase 6 decision D2), stage transitions, learner overrides and
deferrals, and next-objective ordering. No database: the policy is pure.
"""
from __future__ import annotations

from datetime import date

import pytest

from app.services.kb import mastery_policy as mp

D1 = date(2026, 12, 1)
D2 = date(2026, 12, 2)


def _obs(*pairs):
    """``(value, day)`` pairs -> the ``(day, value)`` observations the policy takes."""
    return [(day, value) for value, day in pairs]


def test_gate_thresholds_per_knowledge_type():
    assert mp.gate_threshold("memory") == 0.9
    assert mp.gate_threshold("procedure") == 0.9
    assert mp.gate_threshold("concept") == 0.75
    assert mp.gate_threshold("design") == 0.75


def test_unknown_knowledge_type_is_rejected():
    with pytest.raises(ValueError):
        mp.gate_threshold("trivia")
    with pytest.raises(ValueError):
        mp.evaluate_gate("trivia", [])


def test_no_observations_is_diagnostic_and_not_cleared():
    gate = mp.evaluate_gate("memory", [])
    assert gate["stage"] == "diagnostic"
    assert gate["next_action"] == "probe"
    assert gate["cleared"] is False
    assert gate["n_raw"] == 0


def test_one_correct_answer_never_clears_a_gate():
    gate = mp.evaluate_gate("concept", _obs((1.0, D1)))
    assert gate["cleared"] is False
    assert gate["stage"] == "explain"


def test_three_correct_on_one_day_is_not_enough():
    gate = mp.evaluate_gate("memory", _obs((1.0, D1), (1.0, D1), (1.0, D1)))
    assert gate["n_raw"] == 3
    assert gate["n_days"] == 1
    assert gate["cleared"] is False
    assert gate["stage"] == "explain"


def test_quantitative_gate_clears_with_evidence_on_two_days():
    gate = mp.evaluate_gate("memory", _obs((1.0, D1), (1.0, D1), (1.0, D2)))
    assert gate["cleared"] is True
    assert gate["cleared_by"] == "evidence"
    assert gate["stage"] == "completed"
    assert gate["next_action"] == "complete"


def test_quantitative_gate_stays_closed_below_threshold():
    gate = mp.evaluate_gate("procedure", _obs((1.0, D1), (0.0, D1), (1.0, D2), (0.0, D2)))
    assert gate["cleared"] is False
    assert gate["stage"] == "practice"
    assert gate["next_action"] == "practice"


def test_qualitative_gate_uses_its_own_bar():
    # Three 0.5 results score 0.5: below the concept bar.
    half = mp.evaluate_gate("concept", _obs((0.5, D1), (0.5, D1), (0.5, D2)))
    assert half["cleared"] is False
    solid = mp.evaluate_gate("design", _obs((1.0, D1), (1.0, D1), (1.0, D2)))
    assert solid["cleared"] is True


def test_cleared_but_last_result_weak_is_review_not_completed():
    # Recent window [1, 1, 1, 1, 0.25] scores 0.8125: still clears the 0.75 concept bar,
    # but the latest answer is a miss, so the learner goes back to review.
    obs = _obs(*[(1.0, D1)] * 4, (1.0, D2), (0.25, D2))
    gate = mp.evaluate_gate("concept", obs)
    assert gate["cleared"] is True
    assert gate["stage"] == "review"
    assert gate["next_action"] == "review"


def test_override_mastered_clears_without_evidence():
    gate = mp.evaluate_gate("memory", [], override="override")
    assert gate["cleared"] is True
    assert gate["cleared_by"] == "override"
    assert gate["stage"] == "completed"


def test_defer_keeps_computed_gate_but_marks_deferred():
    gate = mp.evaluate_gate("memory", _obs((1.0, D1)), override="defer")
    assert gate["deferred"] is True
    assert gate["cleared"] is False
    assert gate["stage"] == "explain"


def test_invalid_override_action_is_rejected():
    with pytest.raises(ValueError):
        mp.evaluate_gate("memory", [], override="skip")


def test_observed_outcomes_ignore_self_report_and_activity():
    rows = [
        ("practice", 1.0, D1),
        ("revision", 1.0, D1),   # self-rated recall: never gate evidence (D3)
        ("session", 45.0, D1),   # study time: activity only
        ("lab", 1.0, D1),
        ("quiz", 0.5, D2),
        ("grade", 1.7, D2),      # clamped to 1.0
    ]
    assert mp.observed_outcomes(rows) == [(D1, 1.0), (D2, 0.5), (D2, 1.0)]


def test_next_objective_skips_deferred_completed_and_blocked_topics():
    candidates = [
        {"topic_id": 1, "sort_key": (1, 1), "stage": "practice", "deferred": True, "prereqs_cleared": True},
        {"topic_id": 2, "sort_key": (1, 2), "stage": "completed", "deferred": False, "prereqs_cleared": True},
        {"topic_id": 3, "sort_key": (1, 3), "stage": "practice", "deferred": False, "prereqs_cleared": False},
        {"topic_id": 4, "sort_key": (1, 4), "stage": "explain", "deferred": False, "prereqs_cleared": True},
        {"topic_id": 5, "sort_key": (1, 5), "stage": "review", "deferred": False, "prereqs_cleared": True},
    ]
    chosen = mp.next_objective(candidates)
    assert chosen["topic_id"] == 4
    assert chosen["next_action"] == "teach"


def test_next_objective_follows_sort_order_and_returns_none_when_empty():
    candidates = [
        {"topic_id": 9, "sort_key": (2, 1), "stage": "review", "deferred": False, "prereqs_cleared": True},
        {"topic_id": 8, "sort_key": (1, 7), "stage": "practice", "deferred": False, "prereqs_cleared": True},
    ]
    assert mp.next_objective(candidates)["topic_id"] == 8
    assert mp.next_objective([]) is None


def test_map_summary_counts_stages_and_gates():
    gates = [
        mp.evaluate_gate("memory", []),
        mp.evaluate_gate("memory", [], override="override"),
        mp.evaluate_gate("concept", _obs((1.0, D1), (1.0, D1), (1.0, D2))),
    ]
    summary = mp.map_summary(gates)
    assert summary["total"] == 3
    assert summary["cleared"] == 2
    assert summary["by_stage"]["diagnostic"] == 1
    assert summary["by_stage"]["completed"] == 2
