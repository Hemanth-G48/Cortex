"""GAP-01 — pure mastery-gate policy (``services/kb/mastery_policy.py``).

Gate thresholds per knowledge type, the evidence minimum (3 observed results on
2 distinct days, Phase 6 decision D2), the qualitative rule (accuracy cannot
clear concept or design), master/defer overrides, and the observed-only filter.
No database: the policy is pure. HTTP behaviour is covered by test_w4_mastery_gates.py.
"""
from __future__ import annotations

from datetime import date

import pytest

from app.services.kb import mastery_policy as mp

D1 = date(2026, 12, 1)
D2 = date(2026, 12, 2)
TODAY = date(2026, 12, 16)


def _obs(*pairs):
    """``(value, day)`` pairs -> the ``(day, value)`` observations the policy takes."""
    return [(day, value) for value, day in pairs]


def test_thresholds_are_quantitative_for_memory_and_procedure_only():
    assert mp.gate_threshold("memory") == 0.9
    assert mp.gate_threshold("procedure") == 0.9
    assert mp.gate_threshold("concept") is None
    assert mp.gate_threshold("design") is None


def test_unknown_knowledge_type_is_rejected():
    with pytest.raises(ValueError):
        mp.evaluate_gate("trivia", [])


def test_no_observations_is_not_started_and_not_cleared():
    gate = mp.evaluate_gate("memory", [])
    assert gate["stage"] == "not_started"
    assert gate["next_action"] == "probe"
    assert gate["cleared"] is False
    assert gate["missing"]


def test_one_correct_answer_never_clears_a_gate():
    gate = mp.evaluate_gate("memory", _obs((1.0, D1)))
    assert gate["cleared"] is False
    assert gate["stage"] == "explain"


def test_three_correct_on_one_day_is_not_enough():
    gate = mp.evaluate_gate("memory", _obs((1.0, D1), (1.0, D1), (1.0, D1)))
    assert gate["n_raw"] == 3
    assert gate["n_days"] == 1
    assert gate["cleared"] is False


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


def test_qualitative_gate_is_not_cleared_by_accuracy():
    # Twelve perfect answers over two days still leave a concept open: explanation or override is needed.
    gate = mp.evaluate_gate("concept", _obs(*[(1.0, D1)] * 6, *[(1.0, D2)] * 6))
    assert gate["cleared"] is False
    assert gate["stage"] == "practice"
    assert gate["threshold"] is None


def test_master_override_clears_without_evidence():
    gate = mp.evaluate_gate("memory", [], override="master")
    assert gate["cleared"] is True
    assert gate["cleared_by"] == "override"
    assert gate["stage"] == "completed"
    assert gate["missing"] == []


def test_defer_is_active_until_its_date_then_lapses():
    before = mp.evaluate_gate("memory", [], override="defer", defer_until=date(2027, 1, 10), today=TODAY)
    after = mp.evaluate_gate("memory", [], override="defer", defer_until=date(2027, 1, 10), today=date(2027, 1, 11))
    open_ended = mp.evaluate_gate("memory", [], override="defer", today=TODAY)
    assert before["deferred"] is True
    assert after["deferred"] is False
    assert open_ended["deferred"] is True
    assert before["cleared"] is False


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
    # P6-07: observed results now carry (day, value, weight, item_key). Keyless rows get item None,
    # and a grade counts at weight 0.6 (D16). Only the output shape and the grade weight changed.
    assert mp.observed_outcomes(rows) == [(D1, 1.0, 1.0, None), (D2, 0.5, 1.0, None), (D2, 1.0, 0.6, None)]


def test_observed_score_is_capped_when_evidence_is_thin():
    assert mp.observed_score([1.0]) == 0.5
    assert mp.observed_score([1.0, 1.0]) == 0.8
    assert mp.observed_score([]) == 0.0
