# Copyright 2025 Data Intelligence Lab, The University of Hong Kong
#
# Adapted from DeepTutor deeptutor/services/practice/scheduler.py, licensed
# under the Apache License, Version 2.0 (see services/deeptutor/LICENSE and
# services/deeptutor/NOTICE). Modified for Cortex; changes are described in
# services/deeptutor/NOTICE.

"""Practice mistake queue and spaced review (GAP-05).

Adapted from DeepTutor (Apache-2.0, (c) 2025 Data Intelligence Lab, HKU):
``deeptutor/services/practice/scheduler.py``, the ``schedule`` policy. Modified:
the state is reduced to ease and interval, ``again`` is 10 minutes, ratings are
capped at 365 days, and the function returns ``(ease, interval_days)`` only.
See services/deeptutor/NOTICE.

This module only schedules. Grading stays in ``services/kb/assessment.py``.
"""

from __future__ import annotations

from typing import Literal

Rating = Literal["again", "hard", "good", "easy"]
RATINGS = ("again", "hard", "good", "easy")

START_EASE = 2.5
MIN_EASE = 1.3
MAX_EASE = 3.0
MAX_INTERVAL_DAYS = 365.0
AGAIN_DAYS = 10 / 1440  # ten minutes


def schedule_rating(ease: float, interval_days: float, rating: str, review_count: int) -> tuple[float, float]:
    """Return ``(ease, interval_days)`` after one rating. Deterministic; no model calls."""
    if rating == "again":
        return max(MIN_EASE, ease - 0.2), AGAIN_DAYS
    if rating == "hard":
        return max(MIN_EASE, ease - 0.15), min(MAX_INTERVAL_DAYS, round(max(1.0, interval_days * 1.2), 3))
    if rating not in ("good", "easy"):
        raise ValueError(f"Unknown review rating {rating!r}")
    interval = 3.0 if interval_days <= 1 or review_count == 0 else interval_days * ease
    if rating == "easy":
        interval *= 1.3
        ease = min(MAX_EASE, ease + 0.15)
    return ease, min(MAX_INTERVAL_DAYS, round(interval, 3))
