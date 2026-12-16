# Copyright 2025 Data Intelligence Lab, The University of Hong Kong
#
# Adapted for Cortex from DeepTutor (Apache License 2.0):
#   deeptutor/learning/review_strategy.py (four preset names, desired-retention
#   values and per-knowledge-type interval tables; topic/subject resolution idea)
#   deeptutor/learning/scheduler.py (default interval sequences)
# Changes: retention drives Cortex's FSRS RevisionSchedule (the interval tables
# are reference rounds shown to the learner, not a second scheduler); retention
# is bounded to 0.70-0.99; the binding lives in review_strategy_bindings. See
# backend/app/services/deeptutor/NOTICE and LICENSE.
"""Objective-level review strategies (GAP-02) on top of the existing FSRS scheduler.

A preset sets ``desired_retention``, the recall target FSRS schedules toward.
``interval_scale`` multiplies the configured max interval; every preset uses 1.0,
so the preset's retention is the only thing that changes timing. The default
preset reproduces the pre-GAP-02 schedule exactly, so unbound topics do not move.
"""

from __future__ import annotations

from sqlalchemy.orm import Session

from app.models import CurriculumSubject, ReviewStrategyBinding, Topic

DEFAULT_PRESET = "daily-long-term"
PRESETS: dict[str, dict] = {
    "daily-long-term": {
        "name": "Daily Long-term",
        "description": "Steady long-term learning on the standard schedule.",
        "desired_retention": 0.90,
        "interval_scale": 1.0,
        "intervals": {
            "memory": [0, 1, 3, 7, 14, 30, 60],
            "concept": [3, 7, 14, 30],
            "procedure": [3, 7, 14],
            "design": [14, 28],
        },
    },
    "exam-cramming": {
        "name": "Exam Cramming",
        "description": "Exam sprint: high recall target and dense early rounds.",
        "desired_retention": 0.95,
        "interval_scale": 1.0,
        "intervals": {
            "memory": [0, 1, 1, 2, 3, 4, 7],
            "concept": [1, 2, 3, 5, 7],
            "procedure": [1, 2, 3, 5],
            "design": [3, 7, 14],
        },
    },
    "language": {
        "name": "Language",
        "description": "Vocabulary-style repetition with moderately tight concept rounds.",
        "desired_retention": 0.90,
        "interval_scale": 1.0,
        "intervals": {
            "memory": [0, 1, 2, 4, 7, 15, 30],
            "concept": [2, 4, 8, 15],
            "procedure": [2, 4, 8],
            "design": [10, 21],
        },
    },
    "science": {
        "name": "Science",
        "description": "Reasoning-friendly, longer intervals once an objective is understood.",
        "desired_retention": 0.85,
        "interval_scale": 1.0,
        "intervals": {
            "memory": [1, 3, 7, 14, 30, 60, 120],
            "concept": [5, 12, 25, 50],
            "procedure": [5, 12, 25],
            "design": [21, 45],
        },
    },
}
RETENTION_MIN = 0.70
RETENTION_MAX = 0.99
INTERVAL_SCALE_MIN = 0.1
INTERVAL_SCALE_MAX = 3.0


def validate_retention(value: float) -> float:
    v = float(value)
    if not RETENTION_MIN <= v <= RETENTION_MAX:
        raise ValueError(f"desired_retention must be between {RETENTION_MIN} and {RETENTION_MAX}")
    return v


def validate_scale(value: float) -> float:
    v = float(value)
    if not INTERVAL_SCALE_MIN <= v <= INTERVAL_SCALE_MAX:
        raise ValueError(f"interval_scale must be between {INTERVAL_SCALE_MIN} and {INTERVAL_SCALE_MAX}")
    return v


def max_interval_days(base_days: int, scale: float) -> int:
    """The configured maximum interval scaled by the strategy, never below one day."""
    return max(1, round(base_days * scale))


def list_presets() -> list[dict]:
    return [{"id": pid, **p} for pid, p in PRESETS.items()]


def _effective(preset: str, desired_retention: float, interval_scale: float, source: str) -> dict:
    return {
        "preset": preset,
        "desired_retention": desired_retention,
        "interval_scale": interval_scale,
        "source": source,
    }


def _default() -> dict:
    p = PRESETS[DEFAULT_PRESET]
    return _effective(DEFAULT_PRESET, p["desired_retention"], p["interval_scale"], "global")


def _binding(db: Session, user_id: int, scope: str, scope_id: int) -> ReviewStrategyBinding | None:
    return (
        db.query(ReviewStrategyBinding)
        .filter(
            ReviewStrategyBinding.user_id == user_id,
            ReviewStrategyBinding.scope == scope,
            ReviewStrategyBinding.scope_id == scope_id,
        )
        .first()
    )


def _from_row(row: ReviewStrategyBinding) -> dict:
    return _effective(row.preset, row.desired_retention, row.interval_scale, "binding")


def owned_topic(db: Session, user_id: int, topic_id: int) -> Topic | None:
    return db.query(Topic).filter(Topic.id == topic_id, Topic.user_id == user_id).first()


def subject_exists(db: Session, subject_id: int) -> bool:
    return db.get(CurriculumSubject, subject_id) is not None


def resolve_strategy(db: Session, user_id: int, topic: Topic) -> dict:
    """Effective strategy for ``topic``: its own binding, else its subject's, else the default."""
    for scope, scope_id in (("topic", topic.id), ("subject", topic.subject_id)):
        row = _binding(db, user_id, scope, scope_id)
        if row is not None:
            return _from_row(row)
    return _default()


def set_binding(
    db: Session,
    user_id: int,
    scope: str,
    scope_id: int,
    *,
    preset: str,
    desired_retention: float | None = None,
) -> ReviewStrategyBinding:
    """Create or update the binding for one scope. A missing retention comes from the preset."""
    if scope not in ("subject", "topic"):
        raise ValueError(f"unknown scope: {scope!r}")
    if preset not in PRESETS:
        raise ValueError(f"unknown preset: {preset!r}")
    base = PRESETS[preset]
    retention = validate_retention(base["desired_retention"] if desired_retention is None else desired_retention)

    row = _binding(db, user_id, scope, scope_id)
    if row is None:
        row = ReviewStrategyBinding(user_id=user_id, scope=scope, scope_id=scope_id)
        db.add(row)
    row.preset = preset
    row.desired_retention = retention
    row.interval_scale = validate_scale(base["interval_scale"])
    db.flush()
    return row


def view(db: Session, user_id: int, *, subject_id: int | None = None, topic_id: int | None = None) -> dict:
    """The binding stored for a topic or subject, and the strategy that applies.

    A topic wins over a subject when both are given. Raises ``LookupError`` when
    the topic is not the caller's.
    """
    row = None
    if topic_id is not None:
        topic = owned_topic(db, user_id, topic_id)
        if topic is None:
            raise LookupError("topic not found")
        row = _binding(db, user_id, "topic", topic_id)
        effective = resolve_strategy(db, user_id, topic)
    elif subject_id is not None:
        row = _binding(db, user_id, "subject", subject_id)
        effective = _from_row(row) if row is not None else _default()
    else:
        effective = _default()
    binding = None
    if row is not None:
        binding = {
            "scope": row.scope,
            "scope_id": row.scope_id,
            "preset": row.preset,
            "desired_retention": row.desired_retention,
            "interval_scale": row.interval_scale,
        }
    return {"binding": binding, "effective": effective}


__all__ = [
    "DEFAULT_PRESET",
    "PRESETS",
    "RETENTION_MIN",
    "RETENTION_MAX",
    "INTERVAL_SCALE_MIN",
    "INTERVAL_SCALE_MAX",
    "validate_retention",
    "validate_scale",
    "max_interval_days",
    "list_presets",
    "resolve_strategy",
    "owned_topic",
    "subject_exists",
    "set_binding",
    "view",
]
