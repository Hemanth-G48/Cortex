"""F3 (FIX_E D11 option 2): the estimator reads the last ten observed results with a linear recency ramp.

Before F3 only the last five results counted, so five older results were ignored. ``observed_score`` is the
calibration estimator used by the X3 check and by the gate score.
"""
from __future__ import annotations

import pytest

from app.services.kb import mastery_policy as mp


def test_p6_recency_window_is_ten_with_linear_ramp():
    assert len(mp._RECENCY_WEIGHTS) == mp._RECENCY_WINDOW == 10
    assert mp._RECENCY_WEIGHTS[0] == pytest.approx(0.5)
    assert mp._RECENCY_WEIGHTS[-1] == pytest.approx(1.0)
    steps = [b - a for a, b in zip(mp._RECENCY_WEIGHTS, mp._RECENCY_WEIGHTS[1:])]
    assert all(s == pytest.approx(steps[0]) for s in steps)  # linear


def test_p6_observed_score_counts_results_older_than_five():
    """Five wrong results before five right ones: the older wrong results still pull the score down."""
    assert mp.observed_score([0.0] * 5 + [1.0] * 5) < 1.0
    assert mp.observed_score([1.0] * 10) == pytest.approx(1.0)
    assert mp.observed_score([0.0] * 10) == pytest.approx(0.0)


def test_p6_observed_score_ignores_results_older_than_ten():
    """An eleventh-oldest result is outside the window and changes nothing."""
    base = [1.0] * 10
    assert mp.observed_score([0.0] + base) == pytest.approx(mp.observed_score(base))
