# Copyright 2025 Data Intelligence Lab, The University of Hong Kong
#
# Adapted for Cortex from DeepTutor (Apache License 2.0):
#   deeptutor/learning/review_strategy.py (four frozen preset names, purposes and
#   their desired-retention values; topic/subject resolution idea)
# Changes: presets map onto Cortex's FSRS RevisionSchedule as a desired-retention
# target plus a max-interval scale (not DeepTutor's per-knowledge-type interval
# tables); retention is bounded to 0.70-0.99; the binding lives in
# review_strategy_bindings. See backend/app/services/deeptutor/NOTICE and LICENSE.
"""Objective-level review strategies (GAP-02) on top of the existing FSRS scheduler.

A preset sets ``desired_retention`` (how much recall FSRS aims for) and
``interval_scale`` (multiplier on the configured max interval). The default
preset reproduces the behaviour from before GAP-02 exactly (0.9 and 1.0), so
topics without a binding do not change timing.
"""

from __future__ import annotations

from sqlalchemy.orm import Session

from app.models import ReviewStrategyBinding, Topic

DEFAULT_PRESET = "daily-long-term"
PRESETS: dict[str, dict] = {
    "daily-long-term": {
        "name": "Daily long-term",
        "description": "Steady long-term learning on the standard schedule.",
        "desired_retention": 0.90,
        "interval_scale": 1.0,
    },
    "exam-cramming": {
        "name": "Exam cramming",
        "description": "Exam sprint: high recall target and short maximum intervals.",
        "desired_retention": 0.95,
        "interval_scale": 0.25,
    },
    "language": {
        "name": "Language",
        "description": "Vocabulary-style repetition with a moderately tight maximum interval.",
        "desired_retention": 0.90,
        "interval_scale": 0.5,
    },
    "science": {
        "name": "Science",
        "description": "Reasoning-friendly, longer intervals once an objective is understood.",
        "desired_retention": 0.85,
        "interval_scale": 1.5,
    },
}
RETENTION_MIN = 0.70
RETENTION_MAX = 0.99
INTERVAL_SCALE_MIN = 0.1
INTERVAL_SCALE_MAX = 3.0
SCOPES: tuple[str, ...] = ("subject", "topic")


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
    return [
        {"id": pid, "desired_retention": p["desired_retention"], "interval_scale": p["interval_scale"],
         "name": p["name"], "description": p["description"]}
        for pid, p in PRESETS.items()
    ]


def _effective(preset: str, desired_retention: float, interval_scale: float, source: str) -> dict:
    return {
        "preset": preset,
        "desired_retention": desired_retention,
        "interval_scale": interval_scale,
        "source": source,
    }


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


def _default() -> dict:
    p = PRESETS[DEFAULT_PRESET]
    return _effective(DEFAULT_PRESET, p["desired_retention"], p["interval_scale"], "default")


def resolve_strategy(db: Session, user_id: int, topic: Topic) -> dict:
    """Effective strategy for ``topic``: its own binding, else its subject's, else the default."""
    for scope, scope_id in (("topic", topic.id), ("subject", topic.subject_id)):
        row = _binding(db, user_id, scope, scope_id)
        if row is not None:
            return _effective(row.preset, row.desired_retention, row.interval_scale, scope)
    return _default()


def owned_scope(db: Session, user_id: int, scope: str, scope_id: int) -> bool:
    """True when the scope exists for this user (a topic, or a subject with the user's topics)."""
    if scope == "topic":
        return db.query(Topic.id).filter(Topic.id == scope_id, Topic.user_id == user_id).first() is not None
    return (
        db.query(Topic.id)
        .filter(Topic.subject_id == scope_id, Topic.user_id == user_id)
        .first()
        is not None
    )


def set_binding(
    db: Session,
    user_id: int,
    scope: str,
    scope_id: int,
    *,
    preset: str,
    desired_retention: float | None = None,
    interval_scale: float | None = None,
) -> ReviewStrategyBinding:
    """Create or update the binding for one scope. Missing values come from the preset."""
    if scope not in SCOPES:
        raise ValueError(f"unknown scope: {scope!r}")
    if preset not in PRESETS:
        raise ValueError(f"unknown preset: {preset!r}")
    base = PRESETS[preset]
    retention = validate_retention(base["desired_retention"] if desired_retention is None else desired_retention)
    scale = validate_scale(base["interval_scale"] if interval_scale is None else interval_scale)

    row = _binding(db, user_id, scope, scope_id)
    if row is None:
        row = ReviewStrategyBinding(user_id=user_id, scope=scope, scope_id=scope_id)
        db.add(row)
    row.preset = preset
    row.desired_retention = retention
    row.interval_scale = scale
    db.flush()
    return row


def scope_view(db: Session, user_id: int, scope: str, scope_id: int) -> dict:
    """The binding stored for a scope (if any) and the strategy that applies to it."""
    row = _binding(db, user_id, scope, scope_id)
    binding = None
    if row is not None:
        binding = {
            "preset": row.preset,
            "desired_retention": row.desired_retention,
            "interval_scale": row.interval_scale,
        }
    if scope == "topic":
        topic = db.get(Topic, scope_id)
        effective = resolve_strategy(db, user_id, topic)
    elif row is not None:
        effective = _effective(row.preset, row.desired_retention, row.interval_scale, "subject")
    else:
        effective = _default()
    return {"scope": scope, "scope_id": scope_id, "binding": binding, "effective": effective}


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
    "owned_scope",
    "set_binding",
    "scope_view",
]
